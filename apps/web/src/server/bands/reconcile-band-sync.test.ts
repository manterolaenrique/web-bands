import {beforeEach, describe, expect, it, vi} from 'vitest'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  createIfNotExists: vi.fn(),
  patchCommit: vi.fn(),
  ifRevisionId: vi.fn(),
  setFields: vi.fn(),
  getSanityWriteClient: vi.fn(),
  adminUpdate: vi.fn(),
  adminEqCalls: [] as Array<[string, unknown]>,
  adminResult: {error: null as unknown},
  logServerError: vi.fn(),
}))

vi.mock('@/lib/sanity/client', () => ({getSanityWriteClient: mocks.getSanityWriteClient}))
vi.mock('@/lib/sanity/mutations', () => ({BAND_DOCUMENT_SHAPE: {colores: {}, hero: {}}}))
vi.mock('@/lib/server/log', () => ({logServerError: mocks.logServerError, logServerWarning: vi.fn()}))
vi.mock('@/lib/supabase/admin', () => ({createAdminClient: () => ({from: () => ({update: mocks.adminUpdate})})}))

import {markIdentitySynced, reconcileBandIdentity} from './reconcile-band-sync'

const pendingRow = {
  id: 'band-1',
  name: 'Nombre nuevo',
  slug: 'slug-nuevo',
  status: 'published',
  sanity_sync_version: 3,
  sanity_sync_pending: true,
}

const DOCUMENT_ID = 'banda-band-1'

function setupSanity() {
  const client = {
    withConfig: () => client,
    fetch: mocks.fetch,
    createIfNotExists: mocks.createIfNotExists,
    patch: () => ({
      ifRevisionId: (rev: string) => {
        mocks.ifRevisionId(rev)
        return {
          set: (fields: unknown) => {
            mocks.setFields(fields)
            return {commit: mocks.patchCommit}
          },
        }
      },
    }),
  }
  mocks.getSanityWriteClient.mockReturnValue(client)
}

function setupAdmin(error: unknown = null) {
  mocks.adminEqCalls.length = 0
  mocks.adminResult.error = error
  mocks.adminUpdate.mockImplementation(() => ({
    eq: (column: string, value: unknown) => {
      mocks.adminEqCalls.push([column, value])
      return {
        eq: (column2: string, value2: unknown) => {
          mocks.adminEqCalls.push([column2, value2])
          return Promise.resolve(mocks.adminResult)
        },
      }
    },
  }))
}

describe('reconcileBandIdentity (SEC-2a)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupSanity()
    setupAdmin()
    mocks.patchCommit.mockResolvedValue({})
  })

  it('no hace nada si la identidad no está pendiente', async () => {
    const result = await reconcileBandIdentity({...pendingRow, sanity_sync_pending: false}, DOCUMENT_ID)

    expect(result).toEqual({outcome: 'not-pending', pending: false})
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(mocks.adminUpdate).not.toHaveBeenCalled()
  })

  it('publica con ifRevisionId cuando la versión remota es anterior y marca la versión', async () => {
    mocks.fetch.mockResolvedValue({_rev: 'rev-1', syncVersion: 2})

    const result = await reconcileBandIdentity(pendingRow, DOCUMENT_ID)

    expect(result).toEqual({outcome: 'published', pending: false})
    expect(mocks.ifRevisionId).toHaveBeenCalledWith('rev-1')
    expect(mocks.setFields).toHaveBeenCalledWith(
      expect.objectContaining({nombre: 'Nombre nuevo', status: 'published', syncVersion: 3})
    )
    expect(mocks.adminEqCalls).toEqual([
      ['id', 'band-1'],
      ['sanity_sync_version', 3],
    ])
  })

  it('no sobrescribe si Sanity ya tiene una versión posterior, y marca solo la versión pendiente', async () => {
    mocks.fetch.mockResolvedValue({_rev: 'rev-9', syncVersion: 5})

    const result = await reconcileBandIdentity(pendingRow, DOCUMENT_ID)

    expect(result.outcome).toBe('superseded')
    expect(mocks.patchCommit).not.toHaveBeenCalled()
    expect(mocks.createIfNotExists).not.toHaveBeenCalled()
  })

  it('si la versión ya está publicada solo corrige la marca de Supabase', async () => {
    mocks.fetch.mockResolvedValue({_rev: 'rev-2', syncVersion: 3})

    const result = await reconcileBandIdentity(pendingRow, DOCUMENT_ID)

    expect(result).toEqual({outcome: 'already-published', pending: false})
    expect(mocks.patchCommit).not.toHaveBeenCalled()
    expect(mocks.adminUpdate).toHaveBeenCalled()
  })

  it('crea el documento si falta y lo vuelve a leer antes de marcarlo', async () => {
    mocks.fetch.mockResolvedValueOnce(null).mockResolvedValueOnce({_rev: 'rev-new', syncVersion: 3})

    const result = await reconcileBandIdentity(pendingRow, DOCUMENT_ID)

    expect(mocks.createIfNotExists).toHaveBeenCalledWith(
      expect.objectContaining({_id: DOCUMENT_ID, _type: 'banda', syncVersion: 3, nombre: 'Nombre nuevo'})
    )
    expect(result).toEqual({outcome: 'already-published', pending: false})
  })

  it('si el documento cambió entre la lectura y la escritura, no escribe y deja la fila pendiente', async () => {
    mocks.fetch.mockResolvedValue({_rev: 'rev-1', syncVersion: 2})
    mocks.patchCommit.mockRejectedValue(new Error('Revision mismatch'))

    const result = await reconcileBandIdentity(pendingRow, DOCUMENT_ID)

    expect(result).toEqual({outcome: 'failed', pending: true})
    expect(mocks.adminUpdate).not.toHaveBeenCalled()
    expect(mocks.logServerError).toHaveBeenCalledWith(
      'bands.sync.reconcile_failed',
      expect.any(Error),
      expect.objectContaining({bandId: 'band-1', syncVersion: 3})
    )
  })

  it('si Sanity no está configurado no lanza y deja la fila pendiente', async () => {
    mocks.getSanityWriteClient.mockImplementation(() => {
      throw new Error('Missing SANITY_API_WRITE_TOKEN.')
    })

    const result = await reconcileBandIdentity(pendingRow, DOCUMENT_ID)

    expect(result).toEqual({outcome: 'failed', pending: true})
    expect(mocks.adminUpdate).not.toHaveBeenCalled()
  })

  it('si Supabase no puede marcar la versión, informa que sigue pendiente sin lanzar', async () => {
    mocks.fetch.mockResolvedValue({_rev: 'rev-1', syncVersion: 2})
    setupAdmin({code: 'XX000', message: 'db down'})

    const result = await reconcileBandIdentity(pendingRow, DOCUMENT_ID)

    expect(result).toEqual({outcome: 'published', pending: true})
    expect(mocks.logServerError).toHaveBeenCalledWith(
      'bands.sync.mark_synced_failed',
      expect.anything(),
      expect.objectContaining({bandId: 'band-1', syncVersion: 3})
    )
  })
})

describe('markIdentitySynced', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupAdmin()
  })

  it('solo limpia la marca para la versión indicada (un cambio posterior no se pierde)', async () => {
    expect(await markIdentitySynced('band-1', 7)).toBe(true)
    expect(mocks.adminEqCalls).toEqual([
      ['id', 'band-1'],
      ['sanity_sync_version', 7],
    ])
  })
})
