import {beforeEach, describe, expect, it, vi} from 'vitest'

import {isBandStoragePath} from '@/lib/storage/band-storage-paths'

const TRACK_ID = '123e4567-e89b-12d3-a456-426614174099'
const OTHER_BAND_PATH = `band-2/${TRACK_ID}/demo-nueva.wav`
const OWN_PATH = `band-1/${TRACK_ID}/demo-nueva.wav`

const mockCreateClient = vi.fn()
const mockWriteAuditLog = vi.fn()
const mockConsumeRateLimit = vi.fn()
const mockGetBandDemosAccess = vi.fn()
const mockRequireDemosAdminClient = vi.fn()
const mockEnsureGeneralPlaylist = vi.fn()
const mockStorageFrom = vi.fn()
const mockAdminFrom = vi.fn()

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: mockCreateClient,
}))

vi.mock('@/lib/server/audit', () => ({
  writeAuditLog: mockWriteAuditLog,
}))

vi.mock('@/lib/server/rate-limit', () => ({
  consumeRateLimit: mockConsumeRateLimit,
  getRateLimitHeaders: vi.fn(() => ({})),
  RATE_LIMIT_POLICIES: {
    demosUpload: 'demos-upload',
    demosWrite: 'demos-write',
  },
}))

vi.mock('./shared', async () => {
  const actual = await vi.importActual<typeof import('./shared')>('./shared')

  return {
    ...actual,
    getBandDemosAccess: mockGetBandDemosAccess,
    requireDemosAdminClient: mockRequireDemosAdminClient,
    ensureGeneralPlaylist: mockEnsureGeneralPlaylist,
  }
})

const ACCESS = {
  band: {id: 'band-1', name: 'Demo Band', slug: 'demo-band', status: 'draft'},
  role: 'owner',
  canEdit: true,
  canManage: true,
}

function trackRow(storagePath: string, storageBucket = 'band-demos') {
  return {
    id: TRACK_ID,
    band_id: 'band-1',
    title: 'Demo nueva',
    description: null,
    related_song_title: null,
    storage_bucket: storageBucket,
    storage_path: storagePath,
    original_file_name: 'demo-nueva.wav',
    mime_type: 'audio/wav',
    file_size_bytes: 128,
    duration_seconds: 1,
    track_type: 'demo',
    track_status: 'nuevo',
    uploaded_by: 'user-1',
    is_downloadable: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

// Cliente del usuario (RLS). `row` es la fila que devuelven los deletes/selects.
function createUserSupabaseMock(options: {row: ReturnType<typeof trackRow>; insertPayloads?: unknown[]}) {
  return {
    from: vi.fn((table: string) => {
      if (table === 'band_audio_playlist_tracks') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() =>
              Object.assign(Promise.resolve({data: [], error: null}), {
                order: vi.fn(() => ({limit: vi.fn().mockResolvedValue({data: [], error: null})})),
              })
            ),
          })),
          insert: vi.fn(() => Promise.resolve({error: null})),
        }
      }

      if (table === 'band_audio_tracks') {
        return {
          insert: vi.fn((payload) => {
            options.insertPayloads?.push(payload)
            return {
              select: vi.fn(() => ({single: vi.fn().mockResolvedValue({data: options.row, error: null})})),
            }
          }),
          delete: vi.fn(() => ({
            eq: vi.fn(() => ({
              eq: vi.fn(() => ({
                select: vi.fn(() => ({maybeSingle: vi.fn().mockResolvedValue({data: options.row, error: null})})),
              })),
            })),
          })),
        }
      }

      throw new Error(`Unexpected table ${table}`)
    }),
  }
}

// Cliente admin (service role): consultas a la tabla y a Storage.
function createAdminMock(row: ReturnType<typeof trackRow> | null) {
  return {
    from: mockAdminFrom.mockImplementation(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn().mockResolvedValue({data: row, error: null}),
          })),
        })),
      })),
    })),
    storage: {from: mockStorageFrom},
  }
}

function storageBucket() {
  return {
    createSignedUploadUrl: vi.fn().mockResolvedValue({data: {token: 'token-1'}, error: null}),
    createSignedUrl: vi.fn().mockResolvedValue({data: {signedUrl: 'https://signed.example/object'}, error: null}),
    info: vi.fn().mockResolvedValue({data: {name: 'demo-nueva.wav'}, error: null}),
    remove: vi.fn().mockResolvedValue({error: null}),
    upload: vi.fn().mockResolvedValue({error: null}),
  }
}

const REQUEST_CONTEXT = {ip: null, requestId: 'req-1', userAgent: 'Vitest'}

describe('demos storage paths (SEC-1)', () => {
  let bucket: ReturnType<typeof storageBucket>

  beforeEach(() => {
    vi.clearAllMocks()
    mockWriteAuditLog.mockResolvedValue(true)
    mockConsumeRateLimit.mockResolvedValue({allowed: true})
    mockGetBandDemosAccess.mockResolvedValue(ACCESS)
    mockEnsureGeneralPlaylist.mockResolvedValue({id: '123e4567-e89b-12d3-a456-426614174001'})
    bucket = storageBucket()
    mockStorageFrom.mockReturnValue(bucket)
  })

  describe('createBandTrackUpload', () => {
    it('builds the path on the server under the band of the request', async () => {
      mockRequireDemosAdminClient.mockReturnValue(createAdminMock(null))
      const {createBandTrackUpload} = await import('./tracks')

      const result = await createBandTrackUpload('user-1', 'band-1', {
        fileName: 'demo-nueva.wav',
        mimeType: 'audio/wav',
        fileSizeBytes: 128,
      })

      expect(result.upload.storagePath).toMatch(/^band-1\/[0-9a-f-]{36}\/demo-nueva\.wav$/)
      expect(isBandStoragePath(result.upload.storagePath, 'band-1', 'demo')).toBe(true)
      expect(bucket.createSignedUploadUrl).toHaveBeenCalledWith(result.upload.storagePath)
    })

    it('never lets the file name escape the band folder', async () => {
      mockRequireDemosAdminClient.mockReturnValue(createAdminMock(null))
      const {createBandTrackUpload} = await import('./tracks')

      const hostileNames = ['../../band-2/evil.wav', 'x.mp3/../../y', '%2e%2e/%2e%2e/y.wav', 'a\\..\\b.wav']
      for (const fileName of hostileNames) {
        const result = await createBandTrackUpload('user-1', 'band-1', {
          fileName,
          mimeType: 'audio/wav',
          fileSizeBytes: 128,
        })

        expect(isBandStoragePath(result.upload.storagePath, 'band-1', 'demo')).toBe(true)
        expect(result.upload.storagePath.split('/')).toHaveLength(3)
      }
    })
  })

  describe('completeBandTrackUpload', () => {
    const baseBody = {
      title: 'Demo nueva',
      trackType: 'demo',
      trackStatus: 'nuevo',
      isDownloadable: true,
      durationSeconds: 1,
    }

    it('rejects a storagePath that does not match the server-computed path (other band)', async () => {
      const {completeBandTrackUpload} = await import('./tracks')

      await expect(
        completeBandTrackUpload(
          'user-1',
          'band-1',
          {
            ...baseBody,
            upload: {
              trackId: TRACK_ID,
              storagePath: OTHER_BAND_PATH,
              originalFileName: 'demo-nueva.wav',
              mimeType: 'audio/wav',
              fileSizeBytes: 128,
            },
          },
          REQUEST_CONTEXT
        )
      ).rejects.toMatchObject({status: 400, message: 'Invalid audio storage path.'})

      expect(mockCreateClient).not.toHaveBeenCalled()
    })

    it('rejects a traversal storagePath', async () => {
      const {completeBandTrackUpload} = await import('./tracks')

      await expect(
        completeBandTrackUpload(
          'user-1',
          'band-1',
          {
            ...baseBody,
            upload: {
              trackId: TRACK_ID,
              storagePath: `band-1/${TRACK_ID}/../../band-2/demo-nueva.wav`,
              originalFileName: 'demo-nueva.wav',
              mimeType: 'audio/wav',
              fileSizeBytes: 128,
            },
          },
          REQUEST_CONTEXT
        )
      ).rejects.toMatchObject({status: 400})
    })

    it('stores and verifies the server-computed path when the client omits storagePath', async () => {
      const insertPayloads: Array<Record<string, unknown>> = []
      mockCreateClient.mockResolvedValue(createUserSupabaseMock({row: trackRow(OWN_PATH), insertPayloads}))
      mockRequireDemosAdminClient.mockReturnValue(createAdminMock(null))
      const {completeBandTrackUpload} = await import('./tracks')

      await completeBandTrackUpload(
        'user-1',
        'band-1',
        {
          ...baseBody,
          upload: {
            trackId: TRACK_ID,
            originalFileName: 'demo-nueva.wav',
            mimeType: 'audio/wav',
            fileSizeBytes: 128,
          },
        },
        REQUEST_CONTEXT
      )

      expect(insertPayloads[0]?.storage_path).toBe(OWN_PATH)
      expect(bucket.info).toHaveBeenCalledWith(OWN_PATH)
    })
  })

  describe('getBandTrackAccess', () => {
    it('signs only a path of its own band and never reveals the stored path', async () => {
      mockRequireDemosAdminClient.mockReturnValue(createAdminMock(trackRow(OWN_PATH)))
      const {getBandTrackAccess} = await import('./tracks')

      const result = await getBandTrackAccess('user-1', 'band-1', TRACK_ID, {mode: 'stream'})

      expect(bucket.createSignedUrl).toHaveBeenCalledWith(OWN_PATH, expect.any(Number), expect.anything())
      expect(JSON.stringify(result)).not.toContain('storagePath')
      expect(JSON.stringify(result)).not.toContain(OWN_PATH)
    })

    it('refuses to sign a row that points at another band (404, no signing)', async () => {
      mockRequireDemosAdminClient.mockReturnValue(createAdminMock(trackRow(OTHER_BAND_PATH)))
      const {getBandTrackAccess} = await import('./tracks')

      await expect(getBandTrackAccess('user-1', 'band-1', TRACK_ID, {mode: 'stream'})).rejects.toMatchObject({
        status: 404,
        message: 'Track not found.',
      })
      expect(bucket.createSignedUrl).not.toHaveBeenCalled()
    })

    it('refuses a row with a foreign bucket', async () => {
      mockRequireDemosAdminClient.mockReturnValue(createAdminMock(trackRow(OWN_PATH, 'band-press-assets')))
      const {getBandTrackAccess} = await import('./tracks')

      await expect(getBandTrackAccess('user-1', 'band-1', TRACK_ID, {mode: 'download'})).rejects.toMatchObject({
        status: 404,
      })
      expect(bucket.createSignedUrl).not.toHaveBeenCalled()
    })
  })

  describe('deleteBandTrack', () => {
    beforeEach(() => {
      mockRequireDemosAdminClient.mockReturnValue(createAdminMock(null))
    })

    it('removes the object when the stored path belongs to the band', async () => {
      mockCreateClient.mockResolvedValue(createUserSupabaseMock({row: trackRow(OWN_PATH)}))
      const {deleteBandTrack} = await import('./tracks')

      await deleteBandTrack('user-1', 'band-1', TRACK_ID, REQUEST_CONTEXT)

      expect(mockRequireDemosAdminClient).toHaveBeenCalled()
      expect(bucket.remove).toHaveBeenCalledWith([OWN_PATH])
    })

    it('deletes the row but never removes a foreign object from Storage', async () => {
      mockCreateClient.mockResolvedValue(createUserSupabaseMock({row: trackRow(OTHER_BAND_PATH)}))
      const {deleteBandTrack} = await import('./tracks')

      await expect(deleteBandTrack('user-1', 'band-1', TRACK_ID, REQUEST_CONTEXT)).resolves.toEqual({ok: true})
      expect(bucket.remove).not.toHaveBeenCalled()
    })
  })
})
