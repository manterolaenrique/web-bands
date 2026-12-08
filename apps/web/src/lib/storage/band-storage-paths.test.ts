import {describe, expect, it} from 'vitest'

import {
  assertBandStoragePath,
  BAND_STORAGE_PATH_MAX_LENGTH,
  isBandStorageLocation,
  isBandStoragePath,
  isSafeStoragePath,
  sanitizeStorageBase,
  sanitizeStorageExtension,
  StoragePathError,
} from './band-storage-paths'

const BAND_A = 'band-a'
const BAND_B = 'band-b'
const TRACK = '123e4567-e89b-12d3-a456-426614174099'
const PLAYLIST = '123e4567-e89b-12d3-a456-426614174000'

describe('isSafeStoragePath', () => {
  it('accepts plain printable ASCII paths', () => {
    expect(isSafeStoragePath(`${BAND_A}/${TRACK}/demo.mp3`)).toBe(true)
  })

  it.each([
    ['empty string', ''],
    ['traversal ../', `${BAND_A}/../${BAND_B}/demo.mp3`],
    ['traversal in the middle', `${BAND_A}/x/../../${BAND_B}/y.mp3`],
    ['percent-encoded dots', `${BAND_A}/%2e%2e/${BAND_B}/y.mp3`],
    ['percent sign alone', `${BAND_A}/a%20b/y.mp3`],
    ['backslash', `${BAND_A}\\x\\y.mp3`],
    ['absolute path', `/${BAND_A}/${TRACK}/demo.mp3`],
    ['trailing slash', `${BAND_A}/${TRACK}/`],
    ['double slash', `${BAND_A}//${TRACK}/demo.mp3`],
    ['control character', `${BAND_A}/${TRACK}/de\u0007mo.mp3`],
    ['NUL byte', `${BAND_A}/${TRACK}/demo\u0000.mp3`],
    ['space', `${BAND_A}/${TRACK}/demo nueva.mp3`],
    ['unicode', `${BAND_A}/${TRACK}/demo-ñ.mp3`],
    ['too long', `${BAND_A}/${'a'.repeat(BAND_STORAGE_PATH_MAX_LENGTH)}/demo.mp3`],
    ['not a string', 42],
    ['null', null],
  ])('rejects %s', (_label, value) => {
    expect(isSafeStoragePath(value)).toBe(false)
  })
})

describe('isBandStoragePath', () => {
  it('accepts the canonical demo shape of its own band', () => {
    expect(isBandStoragePath(`${BAND_A}/${TRACK}/demo-nueva.wav`, BAND_A, 'demo')).toBe(true)
  })

  it('accepts the canonical press asset shape', () => {
    expect(isBandStoragePath(`${BAND_A}/${TRACK}/logo.png`, BAND_A, 'press-asset')).toBe(true)
  })

  it('accepts the canonical playlist cover shape', () => {
    expect(isBandStoragePath(`${BAND_A}/playlists/${PLAYLIST}/cover-1a2b3c4d.png`, BAND_A, 'playlist-cover')).toBe(true)
  })

  it('rejects a path of band B when the caller is band A (cross-band)', () => {
    expect(isBandStoragePath(`${BAND_B}/${TRACK}/demo.mp3`, BAND_A, 'demo')).toBe(false)
    expect(isBandStoragePath(`${BAND_B}/${TRACK}/logo.png`, BAND_A, 'press-asset')).toBe(false)
    expect(isBandStoragePath(`${BAND_B}/playlists/${PLAYLIST}/cover.png`, BAND_A, 'playlist-cover')).toBe(false)
  })

  it('rejects band A prefix with traversal into band B', () => {
    expect(isBandStoragePath(`${BAND_A}/x/../../${BAND_B}/y.mp3`, BAND_A, 'demo')).toBe(false)
    expect(isBandStoragePath(`${BAND_A}/%2e%2e/${BAND_B}/y.mp3`, BAND_A, 'demo')).toBe(false)
  })

  it('rejects a demo path with the playlist shape and the reverse', () => {
    expect(isBandStoragePath(`${BAND_A}/playlists/${PLAYLIST}/cover.png`, BAND_A, 'demo')).toBe(false)
    expect(isBandStoragePath(`${BAND_A}/${TRACK}/demo.mp3`, BAND_A, 'playlist-cover')).toBe(false)
  })

  it('rejects paths with too few or too many segments', () => {
    expect(isBandStoragePath(`${BAND_A}/demo.mp3`, BAND_A, 'demo')).toBe(false)
    expect(isBandStoragePath(`${BAND_A}/${TRACK}/extra/demo.mp3`, BAND_A, 'demo')).toBe(false)
    expect(isBandStoragePath(BAND_A, BAND_A, 'demo')).toBe(false)
  })

  it('rejects empty and dotted file names', () => {
    expect(isBandStoragePath(`${BAND_A}/${TRACK}/`, BAND_A, 'demo')).toBe(false)
    expect(isBandStoragePath(`${BAND_A}/${TRACK}/.env`, BAND_A, 'demo')).toBe(false)
    expect(isBandStoragePath(`${BAND_A}/${TRACK}/..`, BAND_A, 'demo')).toBe(false)
  })

  it('rejects an unsafe band id', () => {
    expect(isBandStoragePath(`${BAND_A}/${TRACK}/demo.mp3`, '', 'demo')).toBe(false)
    expect(isBandStoragePath(`${BAND_A}/${TRACK}/demo.mp3`, '../x', 'demo')).toBe(false)
  })

  it('rejects absolute and empty paths', () => {
    expect(isBandStoragePath(`/${BAND_A}/${TRACK}/demo.mp3`, BAND_A, 'demo')).toBe(false)
    expect(isBandStoragePath('', BAND_A, 'demo')).toBe(false)
  })
})

describe('isBandStorageLocation', () => {
  it('requires the bucket that belongs to the kind', () => {
    expect(isBandStorageLocation('band-demos', `${BAND_A}/${TRACK}/demo.mp3`, BAND_A, 'demo')).toBe(true)
    expect(isBandStorageLocation('band-press-assets', `${BAND_A}/${TRACK}/demo.mp3`, BAND_A, 'demo')).toBe(false)
    expect(isBandStorageLocation('band-press-assets', `${BAND_A}/${TRACK}/logo.png`, BAND_A, 'press-asset')).toBe(true)
    expect(isBandStorageLocation('band-demos', `${BAND_A}/${TRACK}/logo.png`, BAND_A, 'press-asset')).toBe(false)
  })

  it('rejects a null or foreign bucket', () => {
    expect(isBandStorageLocation(null, `${BAND_A}/${TRACK}/demo.mp3`, BAND_A, 'demo')).toBe(false)
    expect(isBandStorageLocation('other-bucket', `${BAND_A}/${TRACK}/demo.mp3`, BAND_A, 'demo')).toBe(false)
  })
})

describe('assertBandStoragePath', () => {
  it('returns the path when valid', () => {
    expect(assertBandStoragePath(`${BAND_A}/${TRACK}/demo.mp3`, BAND_A, 'demo')).toBe(`${BAND_A}/${TRACK}/demo.mp3`)
  })

  it('throws a generic StoragePathError without echoing the path', () => {
    let thrown: unknown = null
    try {
      assertBandStoragePath(`${BAND_B}/${TRACK}/demo.mp3`, BAND_A, 'demo')
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(StoragePathError)
    expect((thrown as Error).message).not.toContain(BAND_B)
  })
})

describe('sanitizeStorageExtension and sanitizeStorageBase', () => {
  it('keeps simple lowercase extensions and falls back otherwise', () => {
    expect(sanitizeStorageExtension('mp3', 'bin')).toBe('mp3')
    expect(sanitizeStorageExtension('MP3', 'bin')).toBe('mp3')
    expect(sanitizeStorageExtension('b/../c', 'bin')).toBe('bin')
    expect(sanitizeStorageExtension('', 'bin')).toBe('bin')
    expect(sanitizeStorageExtension('a%2e', 'bin')).toBe('bin')
  })

  it('collapses dot runs and strips edge dots from the base', () => {
    expect(sanitizeStorageBase('a..b', 'demo')).toBe('a.b')
    expect(sanitizeStorageBase('..secret', 'demo')).toBe('secret')
    expect(sanitizeStorageBase('...', 'demo')).toBe('demo')
    expect(sanitizeStorageBase('mix-v2', 'demo')).toBe('mix-v2')
  })
})
