import {removeBandStorageObject} from '@/lib/storage/band-storage-guard'
import type {
  BandInternalKit,
  BandInternalKitLink,
  BandPressKitPayload,
  BandPrivateAsset,
  BandPrivateAssetKind,
  PressKitSharePreset,
} from '@web-bands/bands-domain'
import {
  bandPressKitUpdateSchema,
  bandPrivateAssetFinalizeSchema,
  bandPrivateAssetShareSchema,
  bandPrivateAssetUploadStartSchema,
} from '@web-bands/bands-domain'

import {revalidatePath} from 'next/cache'

import {canEditBand} from '@/lib/auth/permissions'
import {isSupabaseAdminConfigured} from '@/lib/env'
import {writeAuditLog} from '@/lib/server/audit'
import {logServerError, logServerWarning} from '@/lib/server/log'
import {consumeRateLimit, getRateLimitHeaders, RATE_LIMIT_POLICIES} from '@/lib/server/rate-limit'
import {
  isBandStorageLocation,
  isBandStoragePath,
  sanitizeStorageBase,
  sanitizeStorageExtension,
} from '@/lib/storage/band-storage-paths'
import {createAdminClient} from '@/lib/supabase/admin'
import {createClient} from '@/lib/supabase/server'
import {getBandEditorPayload} from './editor-payload'
import {BandServiceError} from './service-error'

type RequestContext = {
  ip: string | null
  requestId: string | null
  userAgent: string | null
}

type PrivateAssetRow = {
  id: string
  band_id: string
  kind: BandPrivateAssetKind
  label: string
  storage_bucket: string
  storage_path: string
  original_file_name: string
  mime_type: string
  file_size_bytes: number
  uploaded_by: string
  created_at: string
  updated_at: string
}

const PRESS_KIT_BUCKET = 'band-press-assets'
const PRESS_KIT_PREVIEW_TTL_SECONDS = 60 * 10
const PRESS_KIT_SHARE_PRESET_SECONDS: Record<PressKitSharePreset, number> = {
  '1h': 60 * 60,
  '24h': 60 * 60 * 24,
  '7d': 60 * 60 * 24 * 7,
}
type PressKitRow = {
  band_id: string
  short_pitch: string | null
  bio_short: string | null
  bio_long: string | null
  share_notes: string | null
  contact_name: string | null
  contact_email: string | null
  contact_phone: string | null
  booking_notes: string | null
  key_links: BandInternalKitLink[] | null
  updated_at: string
}

const PRESS_KIT_TABLE = 'band_press_kits'
const PRESS_KIT_SELECT_FIELDS =
  'band_id, short_pitch, bio_short, bio_long, share_notes, contact_name, contact_email, contact_phone, booking_notes, key_links, updated_at' as const
const PRIVATE_ASSET_SELECT_FIELDS =
  'id, band_id, kind, label, storage_bucket, storage_path, original_file_name, mime_type, file_size_bytes, uploaded_by, created_at, updated_at' as const

function isMissingPressKitTableError(error: unknown) {
  if (!error || typeof error !== 'object') {
    return false
  }

  const candidate = error as {code?: string; details?: string; message?: string; hint?: string}
  const haystack = `${candidate.message || ''} ${candidate.details || ''} ${candidate.hint || ''}`.toLowerCase()

  return candidate.code === '42P01' || candidate.code === 'PGRST205' || haystack.includes('band_private_assets')
}

/** Solo "la tabla no existe" (migracion sin aplicar); nunca errores de permisos. */
function isMissingTableError(error: unknown) {
  const code = (error as {code?: string} | null)?.code
  return code === '42P01' || code === 'PGRST205'
}

function isPermissionDeniedError(error: unknown) {
  return (error as {code?: string} | null)?.code === '42501'
}

function isMissingPressKitStorageError(error: unknown) {
  if (!error || typeof error !== 'object') {
    return false
  }

  const candidate = error as {code?: string; details?: string; message?: string; error?: string}
  const haystack = `${candidate.message || ''} ${candidate.details || ''} ${candidate.error || ''}`.toLowerCase()

  return haystack.includes(PRESS_KIT_BUCKET) || haystack.includes('bucket not found')
}

function getMissingPressKitInfrastructureMessage() {
  return 'The press kit storage is not installed in this environment yet. Apply the Supabase migrations for band_press_assets and band_press_kits first.'
}

function requirePressKitAdminClient() {
  if (!isSupabaseAdminConfigured()) {
    throw new BandServiceError('Supabase admin config is required for the press kit.', 503)
  }

  return createAdminClient()
}

function slugifySegment(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[^\w\s.-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

function getFileExtension(fileName: string) {
  const parts = fileName.split('.')
  return parts.length > 1 ? parts.pop()?.toLowerCase() || '' : ''
}

// Ruta canonica de un activo de prensa: la construye solo el servidor (SEC-1).
function buildPrivateAssetStoragePath(bandId: string, assetId: string, originalFileName: string) {
  const extension = sanitizeStorageExtension(getFileExtension(originalFileName), 'png')
  const safeBase = sanitizeStorageBase(slugifySegment(originalFileName.replace(/\.[^.]+$/, '')), 'logo')
  return `${bandId}/${assetId}/${safeBase}.${extension}`
}

function buildPrivateAssetDownloadName(bandSlug: string, label: string, originalFileName: string) {
  const extension = getFileExtension(originalFileName) || 'png'
  const safeBand = slugifySegment(bandSlug) || 'banda'
  const safeLabel = slugifySegment(label) || 'logo'
  return `${safeBand}_${safeLabel}.${extension}`
}

function toPrivateAsset(row: PrivateAssetRow, previewUrl?: string | null): BandPrivateAsset {
  return {
    id: row.id,
    bandId: row.band_id,
    kind: row.kind,
    label: row.label,
    storageBucket: row.storage_bucket,
    originalFileName: row.original_file_name,
    mimeType: row.mime_type,
    fileSizeBytes: row.file_size_bytes,
    uploadedBy: row.uploaded_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    previewUrl: previewUrl || undefined,
  }
}

// SEC-1: borrado por el guard compartido. El cliente de usuario respeta las políticas de Storage.
async function removePrivateAssetStorageObject(bandId: string, storagePath: string) {
  const supabase = await createClient()
  await removeBandStorageObject(supabase, {
    action: 'press_kit.remove',
    bandId,
    bucket: PRESS_KIT_BUCKET,
    kind: 'press-asset',
    path: storagePath,
  })
}

async function loadPrivateAssetRow(
  bandId: string,
  assetId: string
): Promise<PrivateAssetRow | null> {
  const supabase = await createClient()
  const {data, error} = await supabase
    .from('band_private_assets')
    .select(PRIVATE_ASSET_SELECT_FIELDS)
    .eq('band_id', bandId)
    .eq('id', assetId)
    .maybeSingle()

  if (error) {
    if (isMissingPressKitTableError(error)) {
      throw new BandServiceError(getMissingPressKitInfrastructureMessage(), 503)
    }

    throw new BandServiceError('Press kit asset could not be loaded.', 500)
  }

  return (data as PrivateAssetRow | null) || null
}

async function createPreviewUrl(bandId: string, storagePath: string) {
  if (!isBandStorageLocation(PRESS_KIT_BUCKET, storagePath, bandId, 'press-asset')) {
    logServerWarning('storage.path_rejected', {action: 'press_kit.preview', bandId})
    return null
  }

  try {
    const admin = requirePressKitAdminClient()
    const {data, error} = await admin.storage
      .from(PRESS_KIT_BUCKET)
      .createSignedUrl(storagePath, PRESS_KIT_PREVIEW_TTL_SECONDS)

    if (error || !data?.signedUrl) {
      return null
    }

    return data.signedUrl
  } catch {
    return null
  }
}

function normalizeOptionalValue(value: string | undefined) {
  const trimmed = value?.trim()
  return trimmed ? trimmed : ''
}

export async function listBandPrivateAssets(userId: string, bandId: string) {
  const payload = await getBandEditorPayload(userId, bandId)
  if (!payload) {
    throw new BandServiceError('Band not found.', 404)
  }

  if (!payload.canEdit) {
    throw new BandServiceError('You do not have permission to access the press kit.', 403)
  }

  const supabase = await createClient()
  const {data, error} = await supabase
    .from('band_private_assets')
    .select(PRIVATE_ASSET_SELECT_FIELDS)
    .eq('band_id', bandId)
    .order('created_at', {ascending: false})

  if (error) {
    if (isMissingPressKitTableError(error)) {
      logServerWarning('bands.press_kit.infrastructure_missing', {
        bandId,
        userId,
      })
      return []
    }

    throw new BandServiceError('Press kit assets could not be loaded.', 500)
  }

  const rows = ((data as PrivateAssetRow[]) || [])
  const previews = await Promise.all(rows.map((row) => createPreviewUrl(bandId, row.storage_path)))

  return rows.map((row, index) => toPrivateAsset(row, previews[index]))
}

function toNullableText(value: string | undefined) {
  return normalizeOptionalValue(value) || null
}

function toInternalKit(row: PressKitRow | null): BandInternalKit {
  if (!row) {
    return {keyLinks: []}
  }

  return {
    shortPitch: row.short_pitch || undefined,
    bioShort: row.bio_short || undefined,
    bioLong: row.bio_long || undefined,
    shareNotes: row.share_notes || undefined,
    contactName: row.contact_name || undefined,
    contactEmail: row.contact_email || undefined,
    contactPhone: row.contact_phone || undefined,
    bookingNotes: row.booking_notes || undefined,
    keyLinks: Array.isArray(row.key_links) ? row.key_links : [],
  }
}

/**
 * SEC-4: el press kit privado vive en Supabase (`band_press_kits`, con RLS por banda).
 * Nunca se lee ni se escribe en Sanity, cuyo dataset es publico.
 */
export async function loadBandInternalKit(bandId: string): Promise<BandInternalKit> {
  const supabase = await createClient()
  const {data, error} = await supabase
    .from(PRESS_KIT_TABLE)
    .select(PRESS_KIT_SELECT_FIELDS)
    .eq('band_id', bandId)
    .maybeSingle()

  if (error) {
    if (isMissingTableError(error)) {
      throw new BandServiceError(getMissingPressKitInfrastructureMessage(), 503)
    }

    if (isPermissionDeniedError(error)) {
      throw new BandServiceError('You do not have permission to access the press kit.', 403)
    }

    logServerError('bands.press_kit.load_failed', error, {bandId})
    throw new BandServiceError('Press kit could not be loaded.', 500)
  }

  return toInternalKit((data as PressKitRow | null) || null)
}

export async function getBandPressKitPayload(
  userId: string,
  bandId: string
): Promise<BandPressKitPayload | null> {
  const payload = await getBandEditorPayload(userId, bandId)
  if (!payload || !payload.canEdit) {
    return null
  }

  const [internalKit, assets] = await Promise.all([
    loadBandInternalKit(bandId),
    listBandPrivateAssets(userId, bandId),
  ])

  return {
    role: payload.role,
    band: {
      id: payload.band.id,
      name: payload.band.name,
      slug: payload.band.slug,
      status: payload.band.status,
    },
    canEdit: payload.canEdit,
    canManage: payload.canManage,
    publicBandHref: payload.publicBandHref,
    initialServerSavedAt: payload.initialServerSavedAt,
    internalKit,
    assets,
  }
}

export async function updateBandPressKit(
  userId: string,
  bandId: string,
  rawBody: unknown,
  requestContext: RequestContext
) {
  const supabase = await createClient()
  const {data: membership, error: membershipError} = await supabase
    .from('band_memberships')
    .select('role')
    .eq('band_id', bandId)
    .eq('user_id', userId)
    .maybeSingle()

  if (membershipError) {
    throw new BandServiceError('Press kit permissions could not be verified.', 500)
  }

  if (!membership) {
    throw new BandServiceError('Band not found.', 404)
  }

  if (!canEditBand(membership.role)) {
    throw new BandServiceError('You do not have permission to access the press kit.', 403)
  }

  const rateLimitResult = await consumeRateLimit(RATE_LIMIT_POLICIES.bandWrite, [userId, bandId, 'press-kit'])
  if (!rateLimitResult.allowed) {
    logServerWarning('rate_limit.blocked', {
      action: 'bands.press_kit.update',
      bandId,
      bucket: RATE_LIMIT_POLICIES.bandWrite.bucket,
      keyHash: rateLimitResult.keyHash,
      requestId: requestContext.requestId,
      retryAfterSeconds: rateLimitResult.retryAfterSeconds,
      userId,
    })

    throw new BandServiceError('Too many press kit updates right now. Try again in a few minutes.', 429, {
      retryAfterSeconds: rateLimitResult.retryAfterSeconds,
      headers: getRateLimitHeaders(rateLimitResult),
    })
  }

  const parsed = bandPressKitUpdateSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw new BandServiceError('Invalid press kit payload.', 400, {
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    })
  }

  const row = {
    band_id: bandId,
    short_pitch: toNullableText(parsed.data.shortPitch),
    bio_short: toNullableText(parsed.data.bioShort),
    bio_long: toNullableText(parsed.data.bioLong),
    share_notes: toNullableText(parsed.data.shareNotes),
    contact_name: toNullableText(parsed.data.contactName),
    contact_email: toNullableText(parsed.data.contactEmail),
    contact_phone: toNullableText(parsed.data.contactPhone),
    booking_notes: toNullableText(parsed.data.bookingNotes),
    key_links: parsed.data.keyLinks,
    updated_by: userId,
  }

  // Cliente con la sesion del usuario: la RLS de band_press_kits vuelve a exigir
  // owner/admin/editor de esta banda, aunque falle el chequeo de arriba.
  const {data, error} = await supabase
    .from(PRESS_KIT_TABLE)
    .upsert(row, {onConflict: 'band_id'})
    .select('band_id, updated_at')
    .single()

  if (error || !data) {
    if (isMissingTableError(error)) {
      throw new BandServiceError(getMissingPressKitInfrastructureMessage(), 503)
    }

    if (isPermissionDeniedError(error)) {
      throw new BandServiceError('You do not have permission to access the press kit.', 403)
    }

    logServerError('bands.press_kit.update_failed', error, {bandId, requestId: requestContext.requestId, userId})
    throw new BandServiceError('Press kit could not be saved.', 500)
  }

  revalidatePath(`/dashboard/bands/${bandId}/press-kit`)

  await writeAuditLog({
    action: 'band.press_kit_updated',
    actorUserId: userId,
    bandId,
    ip: requestContext.ip,
    metadata: {
      requestId: requestContext.requestId,
      // Solo nombres de campos con contenido: nunca valores privados en el log.
      filledFields: Object.entries(row)
        .filter(([key, value]) => !['band_id', 'updated_by'].includes(key) && (Array.isArray(value) ? value.length > 0 : Boolean(value)))
        .map(([key]) => key),
    },
    targetId: bandId,
    targetType: 'band',
    userAgent: requestContext.userAgent,
  })

  return {
    ok: true as const,
    pressKit: {
      bandId,
      savedAt: (data as {updated_at: string}).updated_at,
    },
  }
}

export async function createBandPrivateAssetUpload(
  userId: string,
  bandId: string,
  rawInput: unknown
) {
  const supabase = await createClient()
  const {data: membership, error: membershipError} = await supabase
    .from('band_memberships')
    .select('role')
    .eq('band_id', bandId)
    .eq('user_id', userId)
    .maybeSingle()

  if (membershipError) {
    throw new BandServiceError('Press kit permissions could not be verified.', 500)
  }

  if (!canEditBand(membership?.role)) {
    throw new BandServiceError('You do not have permission to manage the press kit.', 403)
  }

  const rateLimitResult = await consumeRateLimit(RATE_LIMIT_POLICIES.assetUpload, [userId, bandId, 'press-kit'])
  if (!rateLimitResult.allowed) {
    logServerWarning('rate_limit.blocked', {
      action: 'bands.press_kit.upload_prepare',
      bandId,
      bucket: RATE_LIMIT_POLICIES.assetUpload.bucket,
      keyHash: rateLimitResult.keyHash,
      retryAfterSeconds: rateLimitResult.retryAfterSeconds,
      userId,
    })

    throw new BandServiceError('Too many press kit uploads right now. Try again in a few minutes.', 429, {
      retryAfterSeconds: rateLimitResult.retryAfterSeconds,
      headers: getRateLimitHeaders(rateLimitResult),
    })
  }

  const parsed = bandPrivateAssetUploadStartSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new BandServiceError('Invalid press kit upload payload.', 400, {
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    })
  }

  const {data: bandRow, error: bandError} = await supabase
    .from('bands')
    .select('id')
    .eq('id', bandId)
    .maybeSingle()

  if (bandError || !bandRow) {
    throw new BandServiceError('Band not found.', 404)
  }

  const assetId = crypto.randomUUID()
  const storagePath = buildPrivateAssetStoragePath(bandId, assetId, parsed.data.fileName)
  const admin = requirePressKitAdminClient()
  const {data, error} = await admin.storage.from(PRESS_KIT_BUCKET).createSignedUploadUrl(storagePath)

  if (error || !data?.token) {
    if (isMissingPressKitStorageError(error)) {
      throw new BandServiceError(getMissingPressKitInfrastructureMessage(), 503)
    }

    throw new BandServiceError('Supabase Storage could not prepare the press kit upload.', 503)
  }

  return {
    ok: true,
    upload: {
      assetId,
      storagePath,
      token: data.token,
    },
  }
}

export async function completeBandPrivateAssetUpload(
  userId: string,
  bandId: string,
  rawInput: unknown,
  requestContext: RequestContext
) {
  const supabase = await createClient()
  const {data: membership, error: membershipError} = await supabase
    .from('band_memberships')
    .select('role')
    .eq('band_id', bandId)
    .eq('user_id', userId)
    .maybeSingle()

  if (membershipError) {
    throw new BandServiceError('Press kit permissions could not be verified.', 500)
  }

  if (!canEditBand(membership?.role)) {
    throw new BandServiceError('You do not have permission to manage the press kit.', 403)
  }

  const parsed = bandPrivateAssetFinalizeSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new BandServiceError('Invalid press kit asset payload.', 400, {
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    })
  }

  // Comparacion exacta con la ruta que el servidor habria generado para esta banda y este activo.
  // Un startsWith no basta: permitia `..` y rutas de otras bandas (SEC-1).
  const expectedStoragePath = buildPrivateAssetStoragePath(
    bandId,
    parsed.data.upload.assetId,
    parsed.data.upload.originalFileName
  )
  if (
    parsed.data.upload.storagePath !== expectedStoragePath ||
    !isBandStoragePath(expectedStoragePath, bandId, 'press-asset')
  ) {
    throw new BandServiceError('Invalid press kit storage path.', 400)
  }

  const admin = requirePressKitAdminClient()
  const {data: storedObject, error: storageError} = await admin.storage
    .from(PRESS_KIT_BUCKET)
    .info(parsed.data.upload.storagePath)

  if (storageError || !storedObject) {
    if (isMissingPressKitStorageError(storageError)) {
      throw new BandServiceError(getMissingPressKitInfrastructureMessage(), 503)
    }

    throw new BandServiceError('The uploaded press kit asset could not be verified.', 400)
  }

  const assetValues = {
    band_id: bandId,
    kind: parsed.data.kind,
    label: parsed.data.label,
    storage_bucket: PRESS_KIT_BUCKET,
    storage_path: parsed.data.upload.storagePath,
    original_file_name: parsed.data.upload.originalFileName,
    mime_type: parsed.data.upload.mimeType,
    file_size_bytes: parsed.data.upload.fileSizeBytes,
    uploaded_by: userId,
  }

  let previousRider: PrivateAssetRow | null = null
  let savedAsset: PrivateAssetRow | null = null
  let saveError: unknown = null

  if (parsed.data.kind === 'technical_rider') {
    const {data: existingRider, error: existingRiderError} = await supabase
      .from('band_private_assets')
      .select(PRIVATE_ASSET_SELECT_FIELDS)
      .eq('band_id', bandId)
      .eq('kind', 'technical_rider')
      .maybeSingle()

    if (existingRiderError) {
      await removePrivateAssetStorageObject(bandId, parsed.data.upload.storagePath)
      throw new BandServiceError('The current technical rider could not be verified.', 500)
    }

    previousRider = (existingRider as PrivateAssetRow | null) || null
  }

  if (previousRider) {
    const {data, error} = await supabase
      .from('band_private_assets')
      .update(assetValues)
      .eq('band_id', bandId)
      .eq('id', previousRider.id)
      .select(PRIVATE_ASSET_SELECT_FIELDS)
      .maybeSingle()

    savedAsset = (data as PrivateAssetRow | null) || null
    saveError = error
  } else {
    const {data, error} = await supabase
      .from('band_private_assets')
      .insert({
        id: parsed.data.upload.assetId,
        ...assetValues,
      })
      .select(PRIVATE_ASSET_SELECT_FIELDS)
      .maybeSingle()

    savedAsset = (data as PrivateAssetRow | null) || null
    saveError = error
  }

  if (saveError || !savedAsset) {
    await removePrivateAssetStorageObject(bandId, parsed.data.upload.storagePath)
    if (isMissingPressKitTableError(saveError)) {
      throw new BandServiceError(getMissingPressKitInfrastructureMessage(), 503)
    }

    throw new BandServiceError('Press kit asset metadata could not be saved.', 500)
  }

  if (previousRider && previousRider.storage_path !== parsed.data.upload.storagePath) {
    await removePrivateAssetStorageObject(bandId, previousRider.storage_path)
  }

  revalidatePath(`/dashboard/bands/${bandId}/press-kit`)

  await writeAuditLog({
    action: 'band.press_asset_uploaded',
    actorUserId: userId,
    bandId,
    ip: requestContext.ip,
    metadata: {
      assetId: savedAsset.id,
      fileName: parsed.data.upload.originalFileName,
      kind: parsed.data.kind,
      requestId: requestContext.requestId,
      size: parsed.data.upload.fileSizeBytes,
    },
    targetId: savedAsset.id,
    targetType: 'band_private_asset',
    userAgent: requestContext.userAgent,
  })

  const previewUrl = await createPreviewUrl(bandId, parsed.data.upload.storagePath)

  return {
    ok: true,
    asset: toPrivateAsset(savedAsset, previewUrl),
  }
}

export async function deleteBandPrivateAsset(
  userId: string,
  bandId: string,
  assetId: string,
  requestContext: RequestContext
) {
  const payload = await getBandEditorPayload(userId, bandId)
  if (!payload) {
    throw new BandServiceError('Band not found.', 404)
  }

  if (!payload.canEdit) {
    throw new BandServiceError('You do not have permission to manage the press kit.', 403)
  }

  const supabase = await createClient()
  const {data: deletedAsset, error} = await supabase
    .from('band_private_assets')
    .delete()
    .eq('band_id', bandId)
    .eq('id', assetId)
    .select(PRIVATE_ASSET_SELECT_FIELDS)
    .maybeSingle()

  if (error) {
    if (isMissingPressKitTableError(error)) {
      throw new BandServiceError(getMissingPressKitInfrastructureMessage(), 503)
    }

    throw new BandServiceError('Press kit asset could not be deleted.', 500)
  }

  if (!deletedAsset) {
    throw new BandServiceError('Press kit asset not found.', 404)
  }

  await removePrivateAssetStorageObject(bandId, (deletedAsset as PrivateAssetRow).storage_path)
  revalidatePath(`/dashboard/bands/${bandId}/press-kit`)

  await writeAuditLog({
    action: 'band.press_asset_deleted',
    actorUserId: userId,
    bandId,
    ip: requestContext.ip,
    metadata: {
      assetId,
      requestId: requestContext.requestId,
      storagePath: (deletedAsset as PrivateAssetRow).storage_path,
    },
    targetId: assetId,
    targetType: 'band_private_asset',
    userAgent: requestContext.userAgent,
  })

  return {
    ok: true,
  }
}

export async function createBandPrivateAssetShareLink(
  userId: string,
  bandId: string,
  assetId: string,
  rawInput: unknown,
  requestContext: RequestContext
) {
  const payload = await getBandEditorPayload(userId, bandId)
  if (!payload) {
    throw new BandServiceError('Band not found.', 404)
  }

  if (!payload.canEdit) {
    throw new BandServiceError('You do not have permission to access the press kit.', 403)
  }

  const parsed = bandPrivateAssetShareSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new BandServiceError('Invalid share link payload.', 400, {
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    })
  }

  const asset = await loadPrivateAssetRow(bandId, assetId)
  if (!asset) {
    throw new BandServiceError('Press kit asset not found.', 404)
  }

  if (!isBandStorageLocation(asset.storage_bucket, asset.storage_path, bandId, 'press-asset')) {
    logServerWarning('storage.path_rejected', {action: 'press_kit.share', bandId})
    throw new BandServiceError('Press kit asset not found.', 404)
  }

  const admin = requirePressKitAdminClient()
  const expiresInSeconds = PRESS_KIT_SHARE_PRESET_SECONDS[parsed.data.preset]
  const fileName = buildPrivateAssetDownloadName(payload.band.slug, asset.label, asset.original_file_name)
  const {data, error} = await admin.storage.from(PRESS_KIT_BUCKET).createSignedUrl(asset.storage_path, expiresInSeconds, {
    download: fileName,
  })

  if (error || !data?.signedUrl) {
    logServerError('bands.press_kit.share_url_failed', error, {
      assetId,
      bandId,
      userId,
    })

    throw new BandServiceError('A temporary download link could not be generated.', 503)
  }

  await writeAuditLog({
    action: 'band.press_asset_shared',
    actorUserId: userId,
    bandId,
    ip: requestContext.ip,
    metadata: {
      assetId,
      expiresInSeconds,
      preset: parsed.data.preset,
      requestId: requestContext.requestId,
    },
    targetId: assetId,
    targetType: 'band_private_asset',
    userAgent: requestContext.userAgent,
  })

  return {
    ok: true,
    share: {
      url: data.signedUrl,
      expiresInSeconds,
      preset: parsed.data.preset,
      fileName,
    },
  }
}
