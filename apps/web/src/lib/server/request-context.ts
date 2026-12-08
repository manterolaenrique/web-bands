import {headers} from 'next/headers'
import {isIP} from 'node:net'

export type HeaderReader = Pick<Headers, 'get'>

export type RequestContext = {
  ip: string | null
  requestId: string | null
  userAgent: string | null
}

// R-6 / SEC-6: de dónde sale la IP del cliente depende de quién garantiza la cabecera.
//
// - 'vercel': Vercel escribe `x-vercel-forwarded-for` con la IP que se conectó directamente
//   a su edge (docs: https://vercel.com/docs/headers/request-headers). Solo es confiable si
//   la app corre en Vercel, detectado con la variable de sistema `VERCEL` (o declarado a mano
//   con WEB_BANDS_CLIENT_IP_SOURCE=vercel). Requiere que el proyecto tenga activada la opción
//   "Enable access to System Environment Variables" en Vercel.
// - 'trusted-proxy': un proxy propio que SOBRESCRIBE `x-forwarded-for`. Solo se activa con
//   WEB_BANDS_CLIENT_IP_SOURCE=trusted-proxy.
// - 'none' (por defecto fuera de Vercel): ninguna cabecera del cliente es confiable. La IP es
//   null y los rate limits se aplican solo por identidad (p. ej. email). Nunca se cae en
//   `x-forwarded-for` ni `x-real-ip` por defecto: los envía el cliente tal cual.
export type ClientIpSource = 'vercel' | 'trusted-proxy' | 'none'

const MAX_HEADER_LENGTH = 128
const MAX_REQUEST_ID_LENGTH = 128
const MAX_USER_AGENT_LENGTH = 256

function isTruthyEnv(value: string | undefined) {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return normalized !== '' && normalized !== '0' && normalized !== 'false'
}

export function resolveClientIpSource(env: Record<string, string | undefined> = process.env): ClientIpSource {
  const explicit = env.WEB_BANDS_CLIENT_IP_SOURCE?.trim().toLowerCase()

  if (explicit === 'vercel' || explicit === 'trusted-proxy' || explicit === 'none') {
    return explicit
  }

  // Un valor explícito inválido no debe degradar a una fuente de confianza: falla cerrado a 'none'.
  if (explicit) {
    return 'none'
  }

  return isTruthyEnv(env.VERCEL) ? 'vercel' : 'none'
}

/**
 * Valida y normaliza una IP. Acepta solo IPv4 o IPv6 sin zona; desenvuelve IPv4 mapeadas en IPv6.
 * Devuelve null para cualquier otra cosa, así un valor falsificado nunca llega a las claves del rate limit.
 */
export function normalizeClientIp(value: string | null | undefined, position: 'first' | 'last' = 'first') {
  if (!value) {
    return null
  }

  const parts = value.split(',')
  const candidate = (position === 'last' ? parts[parts.length - 1] : parts[0])?.trim()
  // Las zonas IPv6 (fe80::1%eth0) no son IP de cliente y ensucian las claves del rate limit.
  if (!candidate || candidate.length > MAX_HEADER_LENGTH || candidate.includes('%')) {
    return null
  }

  const unwrapped = candidate.toLowerCase().startsWith('::ffff:') && isIP(candidate.slice(7)) === 4
    ? candidate.slice(7)
    : candidate

  return isIP(unwrapped) ? unwrapped.toLowerCase() : null
}

// R6-b: estos valores llegan a la auditoría; se acotan para no inflar la tabla.
function truncate(value: string | null, max: number) {
  return value ? value.slice(0, max) : null
}

export function resolveClientIp(reader: HeaderReader, source: ClientIpSource = resolveClientIpSource()) {
  switch (source) {
    case 'vercel':
      return normalizeClientIp(reader.get('x-vercel-forwarded-for'))
    case 'trusted-proxy':
      // R6-a: el proxy de confianza AÑADE la IP que vio al final; el primer valor lo elige el cliente.
      return normalizeClientIp(reader.get('x-forwarded-for'), 'last')
    default:
      return null
  }
}

export function resolveRequestContext(reader: HeaderReader): RequestContext {
  const ip = resolveClientIp(reader)

  return {
    ip,
    requestId: truncate(reader.get('x-vercel-id') || reader.get('x-request-id'), MAX_REQUEST_ID_LENGTH),
    userAgent: truncate(reader.get('user-agent'), MAX_USER_AGENT_LENGTH),
  }
}

export async function getServerActionRequestContext() {
  const headerStore = await headers()
  return resolveRequestContext(headerStore)
}
