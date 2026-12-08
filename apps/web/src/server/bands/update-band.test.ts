import {beforeEach, describe, expect, it, vi} from 'vitest'

const mockCreateClient = vi.fn()
const mockUpsertBandDocument = vi.fn()
const mockHasBandSlugConflict = vi.fn()
const mockGetMembershipRole = vi.fn()
const mockMarkIdentitySynced = vi.fn()

vi.mock('next/cache', () => ({revalidatePath: vi.fn()}))
vi.mock('@/lib/supabase/server', () => ({createClient: mockCreateClient}))
vi.mock('@/lib/server/audit', () => ({writeAuditLog: vi.fn()}))
vi.mock('@/lib/server/log', () => ({logServerError: vi.fn(), logServerWarning: vi.fn()}))
vi.mock('@/lib/server/rate-limit', () => ({
  consumeRateLimit: vi.fn().mockResolvedValue({allowed: true}),
  getRateLimitHeaders: vi.fn(() => ({})),
  RATE_LIMIT_POLICIES: {bandWrite: {bucket: 'band-write'}},
}))
vi.mock('@/lib/auth/permissions', () => ({
  canEditBand: (role: string | null) => role === 'owner' || role === 'admin' || role === 'editor',
  getMembershipRole: mockGetMembershipRole,
}))
vi.mock('@/lib/bands/validation', () => ({
  bandUpdateSchema: {safeParse: (data: unknown) => ({success: true, data})},
  getValidationErrors: vi.fn(),
}))
vi.mock('@/lib/sanity/mutations', () => ({upsertBandDocument: mockUpsertBandDocument}))
vi.mock('@/lib/sanity/slug-conflict', () => ({hasBandSlugConflict: mockHasBandSlugConflict}))
vi.mock('./reconcile-band-sync', () => ({markIdentitySynced: mockMarkIdentitySynced}))

const requestContext = {ip: null, requestId: 'req-1', userAgent: 'vitest'}

const bandRow = {
  id: 'band-1',
  slug: 'mi-banda',
  name: 'Mi Banda',
  // Valor manipulado por PostgREST (SEC-3c): nunca debe usarse como destino.
  sanity_document_id: 'banda-band-de-otra',
  status: 'draft',
  created_by: 'user-1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
}

/**
 * Cliente de Supabase falso. `rpcResults` son las respuestas sucesivas de band_begin_identity_sync.
 * `update` existe para comprobar que NUNCA se revierte la identidad (SEC-2a).
 */
function buildSupabase(rpcResults: Array<{data?: unknown; error?: unknown}>) {
  const rpc = vi.fn(async () => rpcResults.shift() ?? {data: 1, error: null})
  const update = vi.fn()
  const from = vi.fn(() => ({
    select: vi.fn(() => ({
      eq: vi.fn(() => ({maybeSingle: vi.fn().mockResolvedValue({data: bandRow, error: null})})),
    })),
    update,
  }))
  return {client: {from, rpc}, rpc, update}
}

const body = {name: 'Mi Banda', slug: 'slug-nuevo', status: 'published'}

describe('updateBand (SEC-2a: identidad reservada en Supabase, sin reversión)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetMembershipRole.mockResolvedValue('editor')
    mockHasBandSlugConflict.mockResolvedValue(false)
    mockUpsertBandDocument.mockResolvedValue({})
    mockMarkIdentitySynced.mockResolvedValue(true)
  })

  it('reserva la identidad en Supabase antes que escribir Sanity, con la versión, y marca la versión publicada', async () => {
    const order: string[] = []
    const {client} = buildSupabase([{data: 4, error: null}])
    client.rpc.mockImplementation(async () => {
      order.push('supabase')
      return {data: 4, error: null}
    })
    mockUpsertBandDocument.mockImplementation(async () => order.push('sanity'))
    mockMarkIdentitySynced.mockImplementation(async () => order.push('marked'))
    mockCreateClient.mockResolvedValue(client)

    const {updateBand} = await import('./update-band')
    await updateBand('user-1', 'band-1', body, requestContext)

    expect(order).toEqual(['supabase', 'sanity', 'marked'])
    expect(client.rpc).toHaveBeenCalledWith(
      'band_begin_identity_sync',
      expect.objectContaining({target_band_id: 'band-1', new_slug: 'slug-nuevo', new_status: 'published'})
    )
    expect(mockUpsertBandDocument.mock.calls[0][0]).toBe('banda-band-1')
    expect(mockUpsertBandDocument.mock.calls[0][5]).toEqual({syncVersion: 4})
    expect(mockMarkIdentitySynced).toHaveBeenCalledWith('band-1', 4)
  })

  it('si Sanity falla NO revierte Supabase: devuelve 503 con publicación pendiente', async () => {
    mockUpsertBandDocument.mockRejectedValue(new Error('sanity down'))
    const {client, update} = buildSupabase([{data: 2, error: null}])
    mockCreateClient.mockResolvedValue(client)

    const {updateBand} = await import('./update-band')
    await expect(updateBand('user-1', 'band-1', body, requestContext)).rejects.toMatchObject({
      status: 503,
      details: {pendingPublication: true},
    })

    expect(update).not.toHaveBeenCalled()
    expect(mockMarkIdentitySynced).not.toHaveBeenCalled()
  })

  it('reintentar tras un fallo de Sanity reserva una versión nueva y la marca al publicar', async () => {
    mockUpsertBandDocument.mockRejectedValueOnce(new Error('sanity down')).mockResolvedValueOnce({})
    const {client} = buildSupabase([
      {data: 1, error: null},
      {data: 2, error: null},
    ])
    mockCreateClient.mockResolvedValue(client)

    const {updateBand} = await import('./update-band')
    await expect(updateBand('user-1', 'band-1', body, requestContext)).rejects.toMatchObject({status: 503})
    await updateBand('user-1', 'band-1', body, requestContext)

    expect(mockUpsertBandDocument.mock.calls.map((call) => call[5])).toEqual([
      {syncVersion: 1},
      {syncVersion: 2},
    ])
    expect(mockMarkIdentitySynced).toHaveBeenCalledTimes(1)
    expect(mockMarkIdentitySynced).toHaveBeenCalledWith('band-1', 2)
  })

  it('no publica en Sanity cuando la versión devuelta por la base no es válida', async () => {
    const {client} = buildSupabase([{data: null, error: null}])
    mockCreateClient.mockResolvedValue(client)

    const {updateBand} = await import('./update-band')
    await expect(updateBand('user-1', 'band-1', body, requestContext)).rejects.toMatchObject({status: 500})
    expect(mockUpsertBandDocument).not.toHaveBeenCalled()
  })

  it('devuelve 409 y no escribe nada si otro documento de Sanity usa el slug', async () => {
    mockHasBandSlugConflict.mockResolvedValue(true)
    const {client} = buildSupabase([])
    mockCreateClient.mockResolvedValue(client)

    const {updateBand} = await import('./update-band')
    await expect(updateBand('user-1', 'band-1', body, requestContext)).rejects.toMatchObject({status: 409})
    expect(client.rpc).not.toHaveBeenCalled()
    expect(mockUpsertBandDocument).not.toHaveBeenCalled()
  })

  it('devuelve 409 sin tocar Sanity si la base rechaza el slug duplicado (índice único)', async () => {
    const {client} = buildSupabase([{data: null, error: {code: '23505'}}])
    mockCreateClient.mockResolvedValue(client)

    const {updateBand} = await import('./update-band')
    await expect(updateBand('user-1', 'band-1', body, requestContext)).rejects.toMatchObject({status: 409})
    expect(mockUpsertBandDocument).not.toHaveBeenCalled()
  })

  it('traduce el rechazo de rol de la base a 403 sin tocar Sanity', async () => {
    const {client} = buildSupabase([{data: null, error: {code: '42501'}}])
    mockCreateClient.mockResolvedValue(client)

    const {updateBand} = await import('./update-band')
    await expect(updateBand('user-1', 'band-1', body, requestContext)).rejects.toMatchObject({status: 403})
    expect(mockUpsertBandDocument).not.toHaveBeenCalled()
  })

  it('no consulta conflictos de slug si el slug no cambia', async () => {
    const {client} = buildSupabase([])
    mockCreateClient.mockResolvedValue(client)

    const {updateBand} = await import('./update-band')
    await updateBand('user-1', 'band-1', {...body, slug: 'mi-banda'}, requestContext)
    expect(mockHasBandSlugConflict).not.toHaveBeenCalled()
  })

  it('rechaza a un viewer sin reservar nada', async () => {
    mockGetMembershipRole.mockResolvedValue('viewer')
    const {client} = buildSupabase([])
    mockCreateClient.mockResolvedValue(client)

    const {updateBand} = await import('./update-band')
    await expect(updateBand('user-1', 'band-1', body, requestContext)).rejects.toMatchObject({status: 403})
    expect(client.rpc).not.toHaveBeenCalled()
    expect(mockUpsertBandDocument).not.toHaveBeenCalled()
  })
})
