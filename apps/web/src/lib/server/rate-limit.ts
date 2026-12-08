import {isSupabaseAdminConfigured} from '@/lib/env'
import {createAdminClient} from '@/lib/supabase/admin'
import {hashIdentityParts} from '@/lib/server/identity'
import {logServerError} from '@/lib/server/log'

/**
 * 'open': si el servicio de rate limit falla, la petición pasa (navegación y acciones no sensibles).
 * 'closed': si falla, la petición se rechaza con status 'unavailable' (autenticación y cambios de acceso).
 */
export type RateLimitFailMode = 'open' | 'closed'

export type RateLimitPolicy = {
  bucket: string
  maxAttempts: number
  windowSeconds: number
  failMode?: RateLimitFailMode
}

/**
 * 'allowed': dentro del límite. 'limited': límite alcanzado (429). 'unavailable': el servicio
 * de rate limit no respondió (503). Son situaciones distintas: nunca deben mostrarse igual.
 */
export type RateLimitStatus = 'allowed' | 'limited' | 'unavailable'

export type RateLimitResult = {
  allowed: boolean
  status: RateLimitStatus
  keyHash: string
  remaining: number
  resetAt: string | null
  retryAfterSeconds: number
}

// Segundos sugeridos al cliente cuando el servicio no está disponible.
const UNAVAILABLE_RETRY_AFTER_SECONDS = 30

type ConsumeRateLimitRow = {
  allowed: boolean
  remaining: number
  reset_at: string | null
  retry_after_seconds: number
}

export const RATE_LIMIT_POLICIES = {
  login: {
    bucket: 'auth.login',
    maxAttempts: 5,
    windowSeconds: 300,
    failMode: 'closed',
  },
  bandWrite: {
    bucket: 'bands.update',
    maxAttempts: 20,
    windowSeconds: 300,
  },
  assetUpload: {
    bucket: 'bands.asset_upload',
    maxAttempts: 10,
    windowSeconds: 300,
  },
  demosUpload: {
    bucket: 'bands.demos_upload',
    maxAttempts: 12,
    windowSeconds: 300,
  },
  demosWrite: {
    bucket: 'bands.demos_write',
    maxAttempts: 30,
    windowSeconds: 300,
  },
  // R5-a: límite adicional solo por email. Con IP en la clave, rotar IPs evadía el límite de la cuenta.
  loginByEmail: {
    bucket: 'auth.login_email',
    maxAttempts: 10,
    windowSeconds: 300,
    failMode: 'closed',
  },
  teamActions: {
    bucket: 'bands.team_actions',
    maxAttempts: 20,
    windowSeconds: 300,
    failMode: 'closed',
  },
} satisfies Record<string, RateLimitPolicy>

function buildResult(
  keyHash: string,
  policy: RateLimitPolicy,
  status: RateLimitStatus,
  overrides: Partial<RateLimitResult> = {}
): RateLimitResult {
  return {
    allowed: status === 'allowed',
    status,
    keyHash,
    remaining: status === 'allowed' ? policy.maxAttempts : 0,
    resetAt: null,
    retryAfterSeconds: 0,
    ...overrides,
  }
}

/** Resultado para un servicio caído: abierto deja pasar, cerrado rechaza. */
function buildUnavailableResult(keyHash: string, policy: RateLimitPolicy): RateLimitResult {
  const failMode = policy.failMode ?? 'open'
  const result = buildResult(keyHash, policy, 'unavailable', {
    retryAfterSeconds: UNAVAILABLE_RETRY_AFTER_SECONDS,
  })

  return failMode === 'open' ? {...result, allowed: true} : result
}

export function getRateLimitHeaders(result: Pick<RateLimitResult, 'retryAfterSeconds'>) {
  return {
    'Retry-After': String(Math.max(result.retryAfterSeconds, 1)),
  }
}

export async function consumeRateLimit(policy: RateLimitPolicy, keyParts: Array<string | null | undefined>) {
  const keyHash = hashIdentityParts([policy.bucket, ...keyParts])

  if (!isSupabaseAdminConfigured()) {
    // Sin clave de servicio no hay forma de contar intentos: se trata como servicio caído.
    logServerError('rate_limit.not_configured', new Error('Supabase admin client is not configured'), {
      bucket: policy.bucket,
      keyHash,
    })
    return buildUnavailableResult(keyHash, policy)
  }

  try {
    const admin = createAdminClient()
    const {data, error} = await admin.rpc('consume_rate_limit', {
      rate_bucket: policy.bucket,
      rate_key_hash: keyHash,
      max_attempts: policy.maxAttempts,
      window_seconds: policy.windowSeconds,
    })

    if (error) {
      throw error
    }

    const row = (Array.isArray(data) ? data[0] : data) as ConsumeRateLimitRow | null

    if (!row) {
      throw new Error('consume_rate_limit returned no row')
    }

    return buildResult(keyHash, policy, row.allowed ? 'allowed' : 'limited', {
      remaining: row.remaining,
      resetAt: row.reset_at,
      retryAfterSeconds: row.retry_after_seconds,
    })
  } catch (error) {
    logServerError('rate_limit.consume_failed', error, {
      bucket: policy.bucket,
      keyHash,
    })

    return buildUnavailableResult(keyHash, policy)
  }
}
