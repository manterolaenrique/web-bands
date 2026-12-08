import {beforeEach, describe, expect, it, vi} from 'vitest'

const {mockLogWarning} = vi.hoisted(() => ({mockLogWarning: vi.fn()}))
vi.mock('@/lib/server/log', () => ({logServerWarning: mockLogWarning}))

import {removeBandStorageObject, type StorageRemovalClient} from './band-storage-guard'

const BAND = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

function buildClient() {
  const remove = vi.fn().mockResolvedValue({error: null})
  const from = vi.fn(() => ({remove}))
  const client: StorageRemovalClient = {storage: {from}}
  return {client, from, remove}
}

describe('removeBandStorageObject (SEC-1)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('borra una portada canónica de la propia banda', async () => {
    const {client, remove} = buildClient()
    const ok = await removeBandStorageObject(client, {
      action: 'test',
      bandId: BAND,
      bucket: 'band-demos',
      kind: 'playlist-cover',
      path: `${BAND}/playlists/pl-1/cover-abc12345.jpg`,
    })
    expect(ok).toBe(true)
    expect(remove).toHaveBeenCalledWith([`${BAND}/playlists/pl-1/cover-abc12345.jpg`])
  })

  it('no toca Storage con una ruta de otra banda (cruce entre bandas)', async () => {
    const {client, remove} = buildClient()
    const ok = await removeBandStorageObject(client, {
      action: 'test',
      bandId: BAND,
      bucket: 'band-demos',
      kind: 'playlist-cover',
      path: `${OTHER}/playlists/pl-1/cover-abc12345.jpg`,
    })
    expect(ok).toBe(false)
    expect(remove).not.toHaveBeenCalled()
    expect(mockLogWarning).toHaveBeenCalledWith('storage.path_rejected', expect.any(Object))
  })

  it('rechaza traversal, bucket incorrecto y forma de otro tipo', async () => {
    const {client, remove} = buildClient()
    const attempts = [
      {bucket: 'band-demos', path: `${BAND}/playlists/../../${OTHER}/x.jpg`, kind: 'playlist-cover' as const},
      {bucket: 'band-press-assets', path: `${BAND}/playlists/pl-1/cover.jpg`, kind: 'playlist-cover' as const},
      {bucket: 'band-demos', path: `${BAND}/%2e%2e/x.jpg`, kind: 'demo' as const},
      {bucket: 'band-demos', path: `/${BAND}/playlists/pl-1/cover.jpg`, kind: 'playlist-cover' as const},
    ]
    for (const attempt of attempts) {
      expect(
        await removeBandStorageObject(client, {action: 'test', bandId: BAND, ...attempt})
      ).toBe(false)
    }
    expect(remove).not.toHaveBeenCalled()
  })

  it('omite sin bucket o sin ruta', async () => {
    const {client, remove} = buildClient()
    expect(await removeBandStorageObject(client, {action: 'test', bandId: BAND, bucket: null, kind: 'demo', path: 'x'})).toBe(false)
    expect(await removeBandStorageObject(client, {action: 'test', bandId: BAND, bucket: 'band-demos', kind: 'demo', path: null})).toBe(false)
    expect(remove).not.toHaveBeenCalled()
  })

  it('es best-effort: un fallo de Storage no lanza al llamador', async () => {
    const client: StorageRemovalClient = {
      storage: {from: () => ({remove: vi.fn().mockRejectedValue(new Error('storage down'))})},
    }
    await expect(
      removeBandStorageObject(client, {
        action: 'test',
        bandId: BAND,
        bucket: 'band-demos',
        kind: 'demo',
        path: `${BAND}/track-1/audio.mp3`,
      })
    ).resolves.toBe(false)
  })
})
