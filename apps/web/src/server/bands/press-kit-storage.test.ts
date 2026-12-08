import {beforeEach, describe, expect, it, vi} from 'vitest'

const ASSET_ID = '123e4567-e89b-12d3-a456-426614174077'
const OWN_PATH = `band-1/${ASSET_ID}/logo.png`
const OTHER_BAND_PATH = `band-2/${ASSET_ID}/logo.png`

const mockCreateClient = vi.fn()
const mockAdminFrom = vi.fn()
const mockAdminCreateSignedUrl = vi.fn()
const mockAdminInfo = vi.fn()
const mockUserRemove = vi.fn()
const mockAdminRemove = vi.fn()
const mockGetBandEditorPayload = vi.fn()

vi.mock('next/cache', () => ({revalidatePath: vi.fn()}))
vi.mock('@/lib/supabase/server', () => ({createClient: mockCreateClient}))
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(() => ({
    storage: {
      from: mockAdminFrom,
    },
  })),
}))
vi.mock('@/lib/env', () => ({isSupabaseAdminConfigured: () => true}))
vi.mock('@/lib/server/audit', () => ({writeAuditLog: vi.fn().mockResolvedValue(true)}))
vi.mock('@/lib/server/log', () => ({logServerError: vi.fn(), logServerWarning: vi.fn()}))
vi.mock('@/lib/server/rate-limit', () => ({
  consumeRateLimit: vi.fn().mockResolvedValue({allowed: true}),
  getRateLimitHeaders: vi.fn(() => ({})),
  RATE_LIMIT_POLICIES: {bandWrite: {bucket: 'band-write'}, assetUpload: {bucket: 'asset-upload'}},
}))
vi.mock('./editor-payload', () => ({getBandEditorPayload: mockGetBandEditorPayload}))

const REQUEST_CONTEXT = {ip: null, requestId: 'req-1', userAgent: 'vitest'}

type AssetRow = {
  id: string
  band_id: string
  kind: 'logo'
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

function assetRow(storagePath: string): AssetRow {
  return {
    id: ASSET_ID,
    band_id: 'band-1',
    kind: 'logo',
    label: 'Logo',
    storage_bucket: 'band-press-assets',
    storage_path: storagePath,
    original_file_name: 'logo.png',
    mime_type: 'image/png',
    file_size_bytes: 100,
    uploaded_by: 'user-1',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

// Cliente del usuario: membresia editor, filas de activos y borrado.
function buildUserSupabase(options: {row?: AssetRow | null; insertPayloads?: unknown[]}) {
  const membershipQuery = {
    select: vi.fn(() => membershipQuery),
    eq: vi.fn(() => membershipQuery),
    maybeSingle: vi.fn().mockResolvedValue({data: {role: 'editor'}, error: null}),
  }

  const assetQuery = {
    select: vi.fn(() => assetQuery),
    eq: vi.fn(() => assetQuery),
    maybeSingle: vi.fn().mockResolvedValue({data: options.row ?? null, error: null}),
  }

  const from = vi.fn((table: string) => {
    if (table === 'band_memberships') return membershipQuery
    if (table === 'bands') {
      return {select: vi.fn(() => ({eq: vi.fn(() => ({maybeSingle: vi.fn().mockResolvedValue({data: {id: 'band-1'}, error: null})}))}))}
    }
    if (table === 'band_private_assets') {
      return {
        ...assetQuery,
        insert: vi.fn((payload) => {
          options.insertPayloads?.push(payload)
          return {select: vi.fn(() => ({maybeSingle: vi.fn().mockResolvedValue({data: {...assetRow(payload.storage_path), id: payload.id ?? ASSET_ID}, error: null})}))}
        }),
        delete: vi.fn(() => ({
          eq: vi.fn(() => ({
            eq: vi.fn(() => ({
              select: vi.fn(() => ({maybeSingle: vi.fn().mockResolvedValue({data: options.row ?? null, error: null})})),
            })),
          })),
        })),
      }
    }
    throw new Error(`Unexpected table ${table}`)
  })

  return {from, storage: {from: vi.fn(() => ({remove: mockUserRemove}))}}
}

describe('press kit storage paths (SEC-1)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAdminFrom.mockReturnValue({
      createSignedUploadUrl: vi.fn().mockResolvedValue({data: {token: 'token-1'}, error: null}),
      createSignedUrl: mockAdminCreateSignedUrl.mockResolvedValue({
        data: {signedUrl: 'https://signed.example/object'},
        error: null,
      }),
      info: mockAdminInfo.mockResolvedValue({data: {name: 'logo.png'}, error: null}),
      remove: mockAdminRemove.mockResolvedValue({error: null}),
    })
    mockUserRemove.mockResolvedValue({error: null})
    mockGetBandEditorPayload.mockResolvedValue({
      canEdit: true,
      band: {id: 'band-1', name: 'Demo Band', slug: 'demo-band', status: 'draft'},
    })
  })

  describe('createBandPrivateAssetUpload', () => {
    it('returns a canonical path under the band of the request', async () => {
      mockCreateClient.mockResolvedValue(buildUserSupabase({}))
      const {createBandPrivateAssetUpload} = await import('./press-kit')

      const result = await createBandPrivateAssetUpload('user-1', 'band-1', {
        kind: 'logo',
        label: 'Logo',
        fileName: 'logo.png',
        mimeType: 'image/png',
        fileSizeBytes: 100,
      })

      expect(result.upload.storagePath).toMatch(/^band-1\/[0-9a-f-]{36}\/logo\.png$/)
    })
  })

  describe('completeBandPrivateAssetUpload', () => {
    const finalizeBody = (storagePath: string) => ({
      kind: 'logo',
      label: 'Logo',
      upload: {
        assetId: ASSET_ID,
        storagePath,
        originalFileName: 'logo.png',
        mimeType: 'image/png',
        fileSizeBytes: 100,
      },
    })

    it('rejects a path of another band', async () => {
      mockCreateClient.mockResolvedValue(buildUserSupabase({}))
      const {completeBandPrivateAssetUpload} = await import('./press-kit')

      await expect(
        completeBandPrivateAssetUpload('user-1', 'band-1', finalizeBody(OTHER_BAND_PATH), REQUEST_CONTEXT)
      ).rejects.toMatchObject({status: 400, message: 'Invalid press kit storage path.'})
      expect(mockAdminInfo).not.toHaveBeenCalled()
    })

    it('rejects traversal that the old startsWith check accepted', async () => {
      mockCreateClient.mockResolvedValue(buildUserSupabase({}))
      const {completeBandPrivateAssetUpload} = await import('./press-kit')

      await expect(
        completeBandPrivateAssetUpload(
          'user-1',
          'band-1',
          finalizeBody(`band-1/${ASSET_ID}/../../band-2/${ASSET_ID}/logo.png`),
          REQUEST_CONTEXT
        )
      ).rejects.toMatchObject({status: 400})
      expect(mockAdminInfo).not.toHaveBeenCalled()
    })

    it('stores and signs only the canonical path', async () => {
      const insertPayloads: Array<Record<string, unknown>> = []
      mockCreateClient.mockResolvedValue(buildUserSupabase({insertPayloads}))
      const {completeBandPrivateAssetUpload} = await import('./press-kit')

      const result = await completeBandPrivateAssetUpload(
        'user-1',
        'band-1',
        finalizeBody(OWN_PATH),
        REQUEST_CONTEXT
      )

      expect(insertPayloads[0]?.storage_path).toBe(OWN_PATH)
      expect(mockAdminCreateSignedUrl).toHaveBeenCalledWith(OWN_PATH, expect.any(Number))
      expect(result.asset).not.toHaveProperty('storagePath')
    })
  })

  describe('deleteBandPrivateAsset', () => {
    it('removes the object when the stored path belongs to the band', async () => {
      mockCreateClient.mockResolvedValue(buildUserSupabase({row: assetRow(OWN_PATH)}))
      const {deleteBandPrivateAsset} = await import('./press-kit')

      await deleteBandPrivateAsset('user-1', 'band-1', ASSET_ID, REQUEST_CONTEXT)

      expect(mockUserRemove).toHaveBeenCalledWith([OWN_PATH])
    })

    it('deletes the row but never removes a foreign object', async () => {
      mockCreateClient.mockResolvedValue(buildUserSupabase({row: assetRow(OTHER_BAND_PATH)}))
      const {deleteBandPrivateAsset} = await import('./press-kit')

      await expect(deleteBandPrivateAsset('user-1', 'band-1', ASSET_ID, REQUEST_CONTEXT)).resolves.toEqual({ok: true})
      expect(mockUserRemove).not.toHaveBeenCalled()
    })
  })

  describe('createBandPrivateAssetShareLink', () => {
    it('does not sign a row that points at another band', async () => {
      mockCreateClient.mockResolvedValue(buildUserSupabase({row: assetRow(OTHER_BAND_PATH)}))
      const {createBandPrivateAssetShareLink} = await import('./press-kit')

      await expect(
        createBandPrivateAssetShareLink('user-1', 'band-1', ASSET_ID, {preset: '24h'}, REQUEST_CONTEXT)
      ).rejects.toMatchObject({status: 404})
      expect(mockAdminCreateSignedUrl).not.toHaveBeenCalled()
    })

    it('signs a canonical path of its own band', async () => {
      mockCreateClient.mockResolvedValue(buildUserSupabase({row: assetRow(OWN_PATH)}))
      const {createBandPrivateAssetShareLink} = await import('./press-kit')

      const result = await createBandPrivateAssetShareLink('user-1', 'band-1', ASSET_ID, {preset: '24h'}, REQUEST_CONTEXT)

      expect(mockAdminCreateSignedUrl).toHaveBeenCalledWith(OWN_PATH, expect.any(Number), expect.anything())
      expect(JSON.stringify(result)).not.toContain(OWN_PATH)
    })
  })
})
