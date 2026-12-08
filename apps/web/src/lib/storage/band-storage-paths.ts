// Validacion de rutas de Supabase Storage (SEC-1).
//
// Formatos canonicos (los construye SIEMPRE el servidor):
//   demo           band-demos        {bandId}/{trackId}/{nombre}.{ext}
//   playlist-cover band-demos        {bandId}/playlists/{playlistId}/{nombre}-{hash}.{ext}
//   press-asset    band-press-assets {bandId}/{assetId}/{nombre}.{ext}
//
// Ninguna funcion de aqui toca la red: solo decide si una ruta es valida para una banda.

export const BAND_STORAGE_PATH_MAX_LENGTH = 512

export type BandStorageKind = 'demo' | 'playlist-cover' | 'press-asset'

const BUCKET_BY_KIND: Record<BandStorageKind, string> = {
  demo: 'band-demos',
  'playlist-cover': 'band-demos',
  'press-asset': 'band-press-assets',
}

// Identificadores (bandId, trackId, assetId, playlistId): solo caracteres seguros, sin separadores.
const ID_SEGMENT_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
// Nombre de archivo generado por el servidor: minusculas, digitos, guion, guion bajo y punto simple.
const FILE_SEGMENT_PATTERN = /^[a-z0-9_][a-z0-9_.-]{0,254}$/
// ASCII imprimible sin espacios. Excluye caracteres de control, Unicode, `\` y `%` (codificacion).
const PRINTABLE_ASCII_PATTERN = /^[\x21-\x7e]+$/

export class StoragePathError extends Error {
  constructor(message = 'Invalid storage path.') {
    super(message)
    this.name = 'StoragePathError'
  }
}

export function getBandStorageBucket(kind: BandStorageKind) {
  return BUCKET_BY_KIND[kind]
}

// Chequeo generico de forma: no depende de la banda.
export function isSafeStoragePath(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }

  if (value.length === 0 || value.length > BAND_STORAGE_PATH_MAX_LENGTH) {
    return false
  }

  if (!PRINTABLE_ASCII_PATTERN.test(value)) {
    return false
  }

  if (value.includes('\\') || value.includes('%')) {
    return false
  }

  if (value.startsWith('/') || value.endsWith('/') || value.includes('//')) {
    return false
  }

  if (value.split('/').some((segment) => segment === '.' || segment === '..')) {
    return false
  }

  return !value.includes('..')
}

// True solo si la ruta tiene exactamente la forma canonica de `kind` y su primer segmento es `bandId`.
export function isBandStoragePath(value: unknown, bandId: string, kind: BandStorageKind): value is string {
  if (!isSafeStoragePath(value) || !ID_SEGMENT_PATTERN.test(bandId)) {
    return false
  }

  const segments = value.split('/')

  if (kind === 'playlist-cover') {
    return (
      segments.length === 4 &&
      segments[0] === bandId &&
      segments[1] === 'playlists' &&
      ID_SEGMENT_PATTERN.test(segments[2] || '') &&
      FILE_SEGMENT_PATTERN.test(segments[3] || '')
    )
  }

  return (
    segments.length === 3 &&
    segments[0] === bandId &&
    ID_SEGMENT_PATTERN.test(segments[1] || '') &&
    FILE_SEGMENT_PATTERN.test(segments[2] || '')
  )
}

export function isBandStorageLocation(
  bucket: unknown,
  path: unknown,
  bandId: string,
  kind: BandStorageKind
): path is string {
  return bucket === getBandStorageBucket(kind) && isBandStoragePath(path, bandId, kind)
}

export function assertBandStoragePath(value: unknown, bandId: string, kind: BandStorageKind): string {
  if (!isBandStoragePath(value, bandId, kind)) {
    throw new StoragePathError()
  }

  return value
}

// Extension segura para el nombre generado: solo [a-z0-9], 1-10 caracteres.
export function sanitizeStorageExtension(extension: string, fallback: string) {
  const normalized = extension.toLowerCase()
  return /^[a-z0-9]{1,10}$/.test(normalized) ? normalized : fallback
}

// Base segura: colapsa puntos repetidos y quita puntos/guiones de los bordes (evita `..`).
export function sanitizeStorageBase(base: string, fallback: string) {
  const normalized = base.replace(/\.{2,}/g, '.').replace(/^[.-]+|[.-]+$/g, '')
  return normalized || fallback
}
