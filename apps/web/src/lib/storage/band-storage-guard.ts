import {logServerWarning} from '@/lib/server/log'

import {isBandStorageLocation, type BandStorageKind} from './band-storage-paths'

// Cliente mínimo que necesita el guard: admin (service role) o cliente de usuario con permisos de Storage.
export type StorageRemovalClient = {
  storage: {
    from: (bucket: string) => {
      remove: (paths: string[]) => PromiseLike<unknown>
    }
  }
}

/**
 * Único punto de borrado de objetos de Storage de una banda (SEC-1 / playlists).
 * Borra solo si bucket y ruta tienen la forma canónica de `kind` y pertenecen a `bandId`.
 * Si no coincide, no toca Storage. Es best-effort: nunca lanza al llamador.
 * Devuelve true si se borró, false si se omitió o falló.
 */
export async function removeBandStorageObject(
  client: StorageRemovalClient,
  {
    action,
    bandId,
    bucket,
    kind,
    path,
  }: {
    action: string
    bandId: string
    bucket: string | null | undefined
    kind: BandStorageKind
    path: string | null | undefined
  }
): Promise<boolean> {
  if (!bucket || !path) {
    return false
  }

  if (!isBandStorageLocation(bucket, path, bandId, kind)) {
    logServerWarning('storage.path_rejected', {action, bandId, kind})
    return false
  }

  try {
    await client.storage.from(bucket).remove([path])
    return true
  } catch {
    return false
  }
}
