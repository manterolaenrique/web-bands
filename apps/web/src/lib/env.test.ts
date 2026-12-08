import {afterEach, describe, expect, it, vi} from 'vitest'

import {E2E_DISABLED_SECRET, getSanityWriteToken, readServerSecret} from './env'

describe('readServerSecret', () => {
  it('trata vacío, espacios y placeholders como no configurado', () => {
    expect(readServerSecret(undefined)).toBeUndefined()
    expect(readServerSecret('   ')).toBeUndefined()
    expect(readServerSecret(E2E_DISABLED_SECRET)).toBeUndefined()
    expect(readServerSecret('sk_sanity_read_token_optional')).toBeUndefined()
  })

  it('devuelve el secreto sin espacios sobrantes', () => {
    expect(readServerSecret('  abc123  ')).toBe('abc123')
  })
})

describe('getSanityWriteToken', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('nunca devuelve el centinela E2E', () => {
    vi.stubEnv('SANITY_API_WRITE_TOKEN', E2E_DISABLED_SECRET)
    expect(getSanityWriteToken()).toBeUndefined()
  })
})
