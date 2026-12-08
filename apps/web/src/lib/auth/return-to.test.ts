import {describe, expect, it} from 'vitest'

import {appendQueryParams, resolveSafeReturnTo} from './return-to'

describe('resolveSafeReturnTo', () => {
  it('accepts internal relative routes', () => {
    expect(resolveSafeReturnTo('/invite/demo-token')).toBe('/invite/demo-token')
    expect(resolveSafeReturnTo('/dashboard?message=ok')).toBe('/dashboard?message=ok')
  })

  it('falls back for external or malformed values', () => {
    expect(resolveSafeReturnTo('https://evil.example')).toBe('/dashboard')
    expect(resolveSafeReturnTo('//evil.example')).toBe('/dashboard')
    expect(resolveSafeReturnTo('javascript:alert(1)')).toBe('/dashboard')
    expect(resolveSafeReturnTo('')).toBe('/dashboard')
    expect(resolveSafeReturnTo(null)).toBe('/dashboard')
  })

  it.each([
    '/\\evil.example',
    '/\\/evil.example',
    '\\\\evil.example',
    '\\/evil.example',
    '//evil.example/dashboard',
    '///evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    '/\r\n/evil.example',
    '/\u0000/evil.example',
    '  //evil.example',
    '/..//evil.example',
    '/dashboard/..//evil.example',
    '/%2e%2e//evil.example',
    'https:/evil.example',
    'http://evil.example',
    'HTTPS://evil.example',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'evil.example',
    'dashboard',
  ])('rejects the malicious value %j', (value) => {
    expect(resolveSafeReturnTo(value)).toBe('/dashboard')
  })

  it('normalizes internal paths without changing their destination', () => {
    expect(resolveSafeReturnTo('  /dashboard/bands/abc  ')).toBe('/dashboard/bands/abc')
    expect(resolveSafeReturnTo('/dashboard/../bandas/slug')).toBe('/bandas/slug')
    expect(resolveSafeReturnTo('/dashboard/bands/abc#team')).toBe('/dashboard/bands/abc#team')
    expect(appendQueryParams('/dashboard/bands/abc?tab=x#team', {message: 'ok'})).toBe(
      '/dashboard/bands/abc?tab=x&message=ok#team'
    )
    expect(appendQueryParams('/dashboard/bands/abc#team', {message: 'ok'})).toBe(
      '/dashboard/bands/abc?message=ok#team'
    )
  })

  it('rejects non-string values such as uploaded files', () => {
    expect(resolveSafeReturnTo(new File(['x'], 'x.txt'))).toBe('/dashboard')
    expect(resolveSafeReturnTo(42)).toBe('/dashboard')
  })

  it('uses a valid fallback and never returns an unsafe one', () => {
    expect(resolveSafeReturnTo('//evil.example', '/dashboard/bands/band-1')).toBe('/dashboard/bands/band-1')
    expect(resolveSafeReturnTo(undefined, '//evil.example')).toBe('/dashboard')
    expect(resolveSafeReturnTo(undefined, '/dashboard/bands//evil.example')).toBe('/dashboard/bands//evil.example')
  })
})

describe('appendQueryParams', () => {
  it('adds and replaces query params on relative paths', () => {
    expect(appendQueryParams('/login', {message: 'invite-expired', next: '/invite/demo'})).toBe(
      '/login?message=invite-expired&next=%2Finvite%2Fdemo'
    )

    expect(appendQueryParams('/login?message=old', {message: 'new'})).toBe('/login?message=new')
  })
})
