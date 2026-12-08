import {beforeEach, describe, expect, it, vi} from 'vitest'

const mockCreateClient = vi.fn()
const mockWriteAuditLog = vi.fn()
const mockConsumeRateLimit = vi.fn()
const mockSanityWrite = vi.fn()

vi.mock('next/cache', () => ({revalidatePath: vi.fn()}))
vi.mock('@/lib/supabase/server', () => ({createClient: mockCreateClient}))
vi.mock('@/lib/supabase/admin', () => ({createAdminClient: vi.fn()}))
vi.mock('@/lib/server/audit', () => ({writeAuditLog: mockWriteAuditLog}))
vi.mock('@/lib/server/log', () => ({logServerError: vi.fn(), logServerWarning: vi.fn()}))
vi.mock('@/lib/server/rate-limit', () => ({
  consumeRateLimit: mockConsumeRateLimit,
  getRateLimitHeaders: vi.fn(() => ({})),
  RATE_LIMIT_POLICIES: {bandWrite: {bucket: 'band-write'}, assetUpload: {bucket: 'asset-upload'}},
}))
vi.mock('./editor-payload', () => ({getBandEditorPayload: vi.fn()}))
// SEC-4: el servicio no debe tocar Sanity. Si lo hiciera, este mock lo detecta.
vi.mock('@/lib/sanity/mutations', () => ({upsertBandDocument: mockSanityWrite}))
vi.mock('./update-band', () => ({updateBand: mockSanityWrite}))

const requestContext = {ip: '203.0.113.1', requestId: 'req-1', userAgent: 'vitest'}

function buildSupabase({role, upsertResult}: {role: string | null; upsertResult?: unknown}) {
  const upsert = vi.fn(() => ({
    select: vi.fn(() => ({
      single: vi.fn().mockResolvedValue(
        upsertResult ?? {data: {band_id: 'band-1', updated_at: '2026-12-07T12:00:00.000Z'}, error: null}
      ),
    })),
  }))

  const membershipQuery = {
    select: vi.fn(() => membershipQuery),
    eq: vi.fn(() => membershipQuery),
    maybeSingle: vi.fn().mockResolvedValue({data: role ? {role} : null, error: null}),
  }

  const from = vi.fn((table: string) => {
    if (table === 'band_memberships') return membershipQuery
    if (table === 'band_press_kits') return {upsert}
    throw new Error(`Unexpected table ${table}`)
  })

  return {client: {from}, from, upsert}
}

const validBody = {
  shortPitch: '  Pitch privado  ',
  contactPhone: '+54 11 0000-0000',
  contactEmail: 'booking@example.test',
  bookingNotes: '',
  keyLinks: [{_key: 'l1', label: 'Prensa', url: 'https://example.test/prensa', kind: 'press'}],
}

describe('updateBandPressKit (SEC-4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockConsumeRateLimit.mockResolvedValue({allowed: true})
  })

  it('returns 404 when the user is not a member of the band', async () => {
    const {client, upsert} = buildSupabase({role: null})
    mockCreateClient.mockResolvedValue(client)

    const {updateBandPressKit} = await import('./press-kit')
    await expect(updateBandPressKit('user-1', 'band-1', validBody, requestContext)).rejects.toMatchObject({
      status: 404,
    })
    expect(upsert).not.toHaveBeenCalled()
  })

  it('returns 403 for viewers', async () => {
    const {client, upsert} = buildSupabase({role: 'viewer'})
    mockCreateClient.mockResolvedValue(client)

    const {updateBandPressKit} = await import('./press-kit')
    await expect(updateBandPressKit('user-1', 'band-1', validBody, requestContext)).rejects.toMatchObject({
      status: 403,
    })
    expect(upsert).not.toHaveBeenCalled()
  })

  it('rejects invalid payloads before writing', async () => {
    const {client, upsert} = buildSupabase({role: 'editor'})
    mockCreateClient.mockResolvedValue(client)

    const {updateBandPressKit} = await import('./press-kit')
    await expect(
      updateBandPressKit('user-1', 'band-1', {...validBody, contactEmail: 'no-es-un-email'}, requestContext)
    ).rejects.toMatchObject({status: 400})
    expect(upsert).not.toHaveBeenCalled()
  })

  it('stores the kit only in Supabase, scoped to the band and the acting user', async () => {
    const {client, upsert} = buildSupabase({role: 'editor'})
    mockCreateClient.mockResolvedValue(client)

    const {updateBandPressKit} = await import('./press-kit')
    const result = await updateBandPressKit('user-1', 'band-1', validBody, requestContext)

    expect(result).toEqual({ok: true, pressKit: {bandId: 'band-1', savedAt: '2026-12-07T12:00:00.000Z'}})
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        band_id: 'band-1',
        updated_by: 'user-1',
        short_pitch: 'Pitch privado',
        contact_phone: '+54 11 0000-0000',
        booking_notes: null,
      }),
      {onConflict: 'band_id'}
    )
    expect(mockSanityWrite).not.toHaveBeenCalled()
  })

  it('never puts private values in the audit log', async () => {
    const {client} = buildSupabase({role: 'owner'})
    mockCreateClient.mockResolvedValue(client)

    const {updateBandPressKit} = await import('./press-kit')
    await updateBandPressKit('user-1', 'band-1', validBody, requestContext)

    const serialized = JSON.stringify(mockWriteAuditLog.mock.calls)
    expect(serialized).toContain('contact_phone')
    expect(serialized).not.toContain('0000-0000')
    expect(serialized).not.toContain('booking@example.test')
    expect(serialized).not.toContain('Pitch privado')
  })

  it('maps real RLS denials to 403, not to "not installed"', async () => {
    const {client} = buildSupabase({
      role: 'editor',
      upsertResult: {
        data: null,
        error: {code: '42501', message: 'new row violates row-level security policy for table "band_press_kits"'},
      },
    })
    mockCreateClient.mockResolvedValue(client)

    const {updateBandPressKit} = await import('./press-kit')
    await expect(updateBandPressKit('user-1', 'band-1', validBody, requestContext)).rejects.toMatchObject({
      status: 403,
    })
  })

  it('reports 503 only when the table does not exist', async () => {
    const {client} = buildSupabase({
      role: 'editor',
      upsertResult: {data: null, error: {code: 'PGRST205', message: 'Could not find the table public.band_press_kits'}},
    })
    mockCreateClient.mockResolvedValue(client)

    const {updateBandPressKit} = await import('./press-kit')
    await expect(updateBandPressKit('user-1', 'band-1', validBody, requestContext)).rejects.toMatchObject({
      status: 503,
    })
  })

  it('maps other database errors to a generic 500 without details', async () => {
    const {client} = buildSupabase({
      role: 'editor',
      upsertResult: {data: null, error: {code: '23514', message: 'violates check constraint on band_press_kits'}},
    })
    mockCreateClient.mockResolvedValue(client)

    const {updateBandPressKit} = await import('./press-kit')
    await expect(updateBandPressKit('user-1', 'band-1', validBody, requestContext)).rejects.toMatchObject({
      status: 500,
      message: 'Press kit could not be saved.',
    })
  })
})
