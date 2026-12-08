import type {BandUpdateInput} from '@web-bands/bands-domain'

import {revalidatePath} from 'next/cache'

import {canEditBand, getMembershipRole} from '@/lib/auth/permissions'
import {bandUpdateSchema, getValidationErrors} from '@/lib/bands/validation'
import {resolveBandDocumentId} from '@/lib/sanity/document-id'
import {upsertBandDocument} from '@/lib/sanity/mutations'
import {hasBandSlugConflict} from '@/lib/sanity/slug-conflict'
import {writeAuditLog} from '@/lib/server/audit'
import {logServerError, logServerWarning} from '@/lib/server/log'
import {consumeRateLimit, getRateLimitHeaders, RATE_LIMIT_POLICIES} from '@/lib/server/rate-limit'
import {createClient} from '@/lib/supabase/server'
import type {SupabaseBand} from '@/types/band'
import {markIdentitySynced} from './reconcile-band-sync'
import {BandServiceError} from './service-error'

type RequestContext = {
  ip: string | null
  requestId: string | null
  userAgent: string | null
}

const PENDING_PUBLICATION_MESSAGE =
  'Nombre, slug y estado se guardaron, pero la publicación en Sanity está pendiente. ' +
  'Los demás cambios no se guardaron: vuelve a guardar para publicarlos.'

export async function updateBand(
  userId: string,
  bandId: string,
  rawBody: unknown,
  requestContext: RequestContext
) {
  const supabase = await createClient()
  const role = await getMembershipRole(supabase, bandId, userId)

  if (!canEditBand(role)) {
    throw new BandServiceError('You do not have permission to edit this band.', 403)
  }

  const rateLimitResult = await consumeRateLimit(RATE_LIMIT_POLICIES.bandWrite, [userId, bandId])

  if (!rateLimitResult.allowed) {
    logServerWarning('rate_limit.blocked', {
      action: 'bands.patch',
      bandId,
      bucket: RATE_LIMIT_POLICIES.bandWrite.bucket,
      keyHash: rateLimitResult.keyHash,
      requestId: requestContext.requestId,
      retryAfterSeconds: rateLimitResult.retryAfterSeconds,
      userId,
    })

    throw new BandServiceError('Too many band updates right now. Try again in a few minutes.', 429, {
      retryAfterSeconds: rateLimitResult.retryAfterSeconds,
      headers: getRateLimitHeaders(rateLimitResult),
    })
  }

  const parsed = bandUpdateSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw new BandServiceError('Invalid band payload.', 400, {
      errors: getValidationErrors(parsed.error),
    })
  }

  const {data: bandRow, error: bandError} = await supabase
    .from('bands')
    .select('id, slug, name, sanity_document_id, status, created_by, created_at, updated_at')
    .eq('id', bandId)
    .maybeSingle()

  if (bandError || !bandRow) {
    if (bandError) {
      logServerError('bands.patch.band_lookup_failed', bandError, {
        bandId,
        userId,
      })
    }

    throw new BandServiceError('Band not found.', 404)
  }

  const typedBandRow = bandRow as SupabaseBand
  const oldSlug = typedBandRow.slug
  const documentId = resolveBandDocumentId(typedBandRow)
  const syncedAt = new Date().toISOString()

  // SEC-2: un slug ya usado por otro documento de Sanity se rechaza antes de escribir nada.
  if (parsed.data.slug !== oldSlug) {
    let conflict: boolean
    try {
      conflict = await hasBandSlugConflict(parsed.data.slug, typedBandRow.id, documentId)
    } catch (error) {
      logServerError('bands.patch.slug_check_failed', error, {bandId, userId})
      throw new BandServiceError('Sanity could not verify the band slug.', 503)
    }

    if (conflict) {
      throw new BandServiceError('That slug is already used by another band.', 409, {
        errors: [{path: 'slug', message: 'Ese slug ya lo usa otra banda.'}],
      })
    }
  }

  // SEC-2a (docs/audit/12): Supabase reserva el slug, incrementa la versión de identidad y la marca pendiente,
  // todo en una sola sentencia y con control de rol dentro de la base. El índice único rechaza slugs repetidos.
  const {data: reservedVersion, error: reserveError} = await supabase.rpc('band_begin_identity_sync', {
    target_band_id: typedBandRow.id,
    new_name: parsed.data.name,
    new_slug: parsed.data.slug,
    new_status: parsed.data.status,
    synced_at: syncedAt,
  })

  if (reserveError) {
    if (reserveError.code === '23505') {
      throw new BandServiceError('That slug is already used by another band.', 409, {
        errors: [{path: 'slug', message: 'Ese slug ya lo usa otra banda.'}],
      })
    }

    if (reserveError.code === '42501') {
      throw new BandServiceError('You do not have permission to edit this band.', 403)
    }

    if (reserveError.code === 'P0002') {
      throw new BandServiceError('Band not found.', 404)
    }

    logServerError('bands.patch.identity_reserve_failed', reserveError, {
      bandId,
      userId,
      documentId,
    })

    throw new BandServiceError('Supabase metadata could not be updated.', 500)
  }

  const syncVersion = Number(reservedVersion)
  if (!Number.isInteger(syncVersion) || syncVersion < 1) {
    logServerError('bands.patch.identity_reserve_invalid_version', new Error('Invalid sync version'), {
      bandId,
      userId,
      documentId,
    })

    throw new BandServiceError('Supabase metadata could not be updated.', 500)
  }

  try {
    await upsertBandDocument(documentId, typedBandRow.id, parsed.data as BandUpdateInput, userId, syncedAt, {
      syncVersion,
    })
  } catch (error) {
    logServerError('bands.patch.sanity_upsert_failed', error, {
      bandId,
      userId,
      documentId,
      syncVersion,
    })

    // SEC-2a: NO se revierte Supabase. La identidad queda guardada y pendiente de publicar;
    // la reconciliación al abrir el editor (reconcile-band-sync.ts) la publica sin pisar cambios posteriores.
    throw new BandServiceError(
      error instanceof Error && error.message.includes('SANITY_API_WRITE_TOKEN')
        ? 'Sanity write token is not configured server-side.'
        : PENDING_PUBLICATION_MESSAGE,
      503,
      {pendingPublication: true}
    )
  }

  // Si esta marca falla, la fila sigue pendiente (no es un error para el usuario: Sanity ya tiene la versión).
  await markIdentitySynced(typedBandRow.id, syncVersion)

  revalidatePath('/')
  revalidatePath(`/bandas/${parsed.data.slug}`)
  if (oldSlug !== parsed.data.slug) {
    revalidatePath(`/bandas/${oldSlug}`)
  }

  await writeAuditLog({
    action: 'band.updated',
    actorUserId: userId,
    bandId,
    ip: requestContext.ip,
    metadata: {
      documentId,
      requestId: requestContext.requestId,
      slug: parsed.data.slug,
      status: parsed.data.status,
      syncVersion,
    },
    targetId: typedBandRow.id,
    targetType: 'band',
    userAgent: requestContext.userAgent,
  })

  return {
    ok: true,
    band: {
      id: typedBandRow.id,
      slug: parsed.data.slug,
      sanityDocumentId: documentId,
      syncedAt,
    },
  }
}
