import {getSanityWriteClient} from '@/lib/sanity/client'
import {BAND_DOCUMENT_SHAPE} from '@/lib/sanity/mutations'
import {logServerError} from '@/lib/server/log'
import {createAdminClient} from '@/lib/supabase/admin'

// SEC-2a (docs/audit/12, opción B). Supabase es la fuente de verdad de nombre, slug y estado.
// Si un guardado reservó una versión y Sanity no llegó a escribirse, la fila queda con
// sanity_sync_pending = true. Esta reconciliación publica SOLO esos campos de identidad.
//
// Reglas que evitan sobrescribir cambios posteriores:
// - Sanity guarda `syncVersion`. Si la versión remota es MAYOR, hubo un cambio posterior: no se escribe.
// - Si es IGUAL, la publicación ya ocurrió (solo faltó marcar la fila): no se escribe.
// - Si es MENOR o no existe, se escribe con `ifRevisionId`: si el documento cambió entre la lectura y la
//   escritura, Sanity rechaza el parche y la fila sigue pendiente para el próximo intento.
// - La fila solo se marca como sincronizada para la versión que se publicó (condición en SQL).
//
// Los campos editoriales nunca se reconstruyen desde Supabase: si fallaron, el usuario debe volver a guardar.

export type IdentitySyncRow = {
  id: string
  slug: string
  name: string
  status: string
  sanity_sync_version?: number | null
  sanity_sync_pending?: boolean | null
}

export type ReconcileOutcome = 'not-pending' | 'published' | 'already-published' | 'superseded' | 'failed'

type RemoteBandIdentity = {_rev: string; syncVersion: number | null} | null

function identityFields(row: IdentitySyncRow, syncVersion: number) {
  return {
    nombre: row.name,
    slug: {_type: 'slug' as const, current: row.slug},
    status: row.status,
    bandId: row.id,
    syncVersion,
  }
}

async function fetchRemoteIdentity(documentId: string): Promise<RemoteBandIdentity> {
  const client = getSanityWriteClient().withConfig({perspective: 'raw'})
  return client.fetch<RemoteBandIdentity>('*[_id == $id][0]{_rev, syncVersion}', {id: documentId})
}

async function publishIdentity(
  row: IdentitySyncRow,
  documentId: string,
  syncVersion: number,
  attempt = 0
): Promise<Exclude<ReconcileOutcome, 'not-pending' | 'failed'>> {
  const client = getSanityWriteClient().withConfig({perspective: 'raw'})
  const remote = await fetchRemoteIdentity(documentId)

  if (!remote) {
    if (attempt > 0) {
      throw new Error('Sanity band document is still missing after create.')
    }

    await client.createIfNotExists({
      _id: documentId,
      _type: 'banda',
      ...BAND_DOCUMENT_SHAPE,
      ...identityFields(row, syncVersion),
    })

    // Se vuelve a leer: otro proceso pudo crear el documento antes con una versión distinta.
    return publishIdentity(row, documentId, syncVersion, attempt + 1)
  }

  const remoteVersion = remote.syncVersion ?? 0

  if (remoteVersion > syncVersion) {
    return 'superseded'
  }

  if (remoteVersion === syncVersion) {
    return 'already-published'
  }

  await client.patch(documentId).ifRevisionId(remote._rev).set(identityFields(row, syncVersion)).commit()
  return 'published'
}

/**
 * Marca la identidad como publicada solo si la fila sigue en la versión indicada.
 * Devuelve false si no pudo hacerlo: la fila queda pendiente y la próxima reconciliación lo resuelve.
 */
export async function markIdentitySynced(bandId: string, syncVersion: number): Promise<boolean> {
  const admin = createAdminClient()
  const {error} = await admin
    .from('bands')
    .update({sanity_sync_pending: false})
    .eq('id', bandId)
    .eq('sanity_sync_version', syncVersion)

  if (error) {
    logServerError('bands.sync.mark_synced_failed', error, {bandId, syncVersion})
    return false
  }

  return true
}

/**
 * Publica la identidad pendiente. Nunca lanza: devuelve el resultado y si la fila sigue pendiente.
 */
export async function reconcileBandIdentity(
  row: IdentitySyncRow,
  documentId: string
): Promise<{outcome: ReconcileOutcome; pending: boolean}> {
  if (!row.sanity_sync_pending) {
    return {outcome: 'not-pending', pending: false}
  }

  const syncVersion = row.sanity_sync_version ?? 0

  try {
    const outcome = await publishIdentity(row, documentId, syncVersion)
    const marked = await markIdentitySynced(row.id, syncVersion)
    return {outcome, pending: !marked}
  } catch (error) {
    logServerError('bands.sync.reconcile_failed', error, {
      bandId: row.id,
      documentId,
      syncVersion,
    })
    return {outcome: 'failed', pending: true}
  }
}
