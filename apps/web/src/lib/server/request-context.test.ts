import {describe, expect, it} from 'vitest'

import {
  normalizeClientIp,
  resolveClientIp,
  resolveClientIpSource,
  resolveRequestContext,
} from './request-context'

const onVercel = {VERCEL: '1'}
const local = {}

describe('resolveClientIpSource (R-6)', () => {
  it('confía en Vercel solo cuando la variable de sistema VERCEL está activa', () => {
    expect(resolveClientIpSource(onVercel)).toBe('vercel')
    expect(resolveClientIpSource(local)).toBe('none')
    expect(resolveClientIpSource({VERCEL: '0'})).toBe('none')
  })

  it('permite declarar la fuente a mano y falla cerrado ante un valor inválido', () => {
    expect(resolveClientIpSource({WEB_BANDS_CLIENT_IP_SOURCE: 'trusted-proxy'})).toBe(
      'trusted-proxy'
    )
    expect(resolveClientIpSource({...onVercel, WEB_BANDS_CLIENT_IP_SOURCE: 'cualquiera'})).toBe(
      'none'
    )
  })
})

describe('resolveClientIp (R-6, anti falsificación)', () => {
  it('fuera de Vercel no confía en ninguna cabecera de cliente', () => {
    const spoofed = new Headers({
      'x-forwarded-for': '1.2.3.4',
      'x-real-ip': '198.51.100.7',
      'x-vercel-forwarded-for': '203.0.113.9',
      'cf-connecting-ip': '192.0.2.1',
    })

    expect(resolveClientIp(spoofed, 'none')).toBeNull()
  })

  it('en Vercel usa x-vercel-forwarded-for y no x-forwarded-for falsificado', () => {
    const headers = new Headers({
      'x-forwarded-for': '1.2.3.4',
      'x-vercel-forwarded-for': '203.0.113.9',
    })

    expect(resolveClientIp(headers, 'vercel')).toBe('203.0.113.9')
  })

  it('con proxy propio declarado usa el último valor (el que añadió el proxy), no el que eligió el cliente', () => {
    expect(
      resolveClientIp(new Headers({'x-forwarded-for': '198.51.100.99, 203.0.113.9'}), 'trusted-proxy')
    ).toBe('203.0.113.9')
  })

  it('acota user-agent y request id (R6-b)', () => {
    const context = resolveRequestContext(
      new Headers({'user-agent': 'a'.repeat(1000), 'x-request-id': 'r'.repeat(1000)})
    )
    expect(context.userAgent?.length).toBe(256)
    expect(context.requestId?.length).toBe(128)
  })

  it('no cae a cabeceras alternativas si la principal es inválida', () => {
    const headers = new Headers({
      'x-real-ip': '198.51.100.7',
      'x-vercel-forwarded-for': 'no-es-una-ip<script>',
    })

    expect(resolveClientIp(headers, 'vercel')).toBeNull()
  })

  it('devuelve null cuando no hay cabecera', () => {
    expect(resolveClientIp(new Headers(), 'vercel')).toBeNull()
  })
})

describe('normalizeClientIp', () => {
  it('acepta IPv4 e IPv6 y normaliza a minúsculas', () => {
    expect(normalizeClientIp('203.0.113.9')).toBe('203.0.113.9')
    expect(normalizeClientIp('2001:DB8::1')).toBe('2001:db8::1')
  })

  it('desenvuelve IPv4 mapeadas en IPv6', () => {
    expect(normalizeClientIp('::ffff:203.0.113.9')).toBe('203.0.113.9')
  })

  it('rechaza basura, zonas, valores largos y cadenas con inyección', () => {
    expect(normalizeClientIp('999.1.1.1')).toBeNull()
    expect(normalizeClientIp('fe80::1%eth0')).toBeNull()
    expect(normalizeClientIp('1'.repeat(200))).toBeNull()
    expect(normalizeClientIp('1.2.3.4"; drop table')).toBeNull()
    expect(normalizeClientIp('')).toBeNull()
    expect(normalizeClientIp(undefined)).toBeNull()
  })
})

describe('resolveRequestContext', () => {
  it('extrae request id y user agent, y la IP solo según la fuente confiable', () => {
    const headers = new Headers({
      'user-agent': 'Vitest Browser',
      'x-vercel-id': 'gru1:iad1::abc',
      'x-vercel-forwarded-for': '203.0.113.9',
    })

    // Por defecto (fuera de Vercel en este test) la IP no se confía.
    const previous = process.env.VERCEL
    delete process.env.VERCEL
    try {
      expect(resolveRequestContext(headers)).toEqual({
        ip: null,
        requestId: 'gru1:iad1::abc',
        userAgent: 'Vitest Browser',
      })
    } finally {
      if (previous !== undefined) process.env.VERCEL = previous
    }
  })
})
