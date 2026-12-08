import {chromium, type FullConfig} from '@playwright/test'
import {mkdir, rm} from 'node:fs/promises'
import path from 'node:path'

const generatedDir = path.join(process.cwd(), 'e2e', '.generated')
const storageStatePath = path.join(generatedDir, 'vercel-protection-state.json')

function getConfiguredBaseURL(config: FullConfig) {
  const configured = config.projects.find((project) => typeof project.use.baseURL === 'string')?.use.baseURL
  return typeof configured === 'string' ? configured : process.env.PLAYWRIGHT_BASE_URL
}

function getVercelProtectionSeedUrl(baseURL: string | undefined) {
  const shareUrl = process.env.PLAYWRIGHT_VERCEL_SHARE_URL?.trim()
  if (shareUrl) {
    return shareUrl
  }

  const bypassToken = process.env.PLAYWRIGHT_VERCEL_PROTECTION_BYPASS_TOKEN?.trim()
  if (!bypassToken) {
    return null
  }

  if (!baseURL) {
    throw new Error(
      'PLAYWRIGHT_BASE_URL is required when using PLAYWRIGHT_VERCEL_PROTECTION_BYPASS_TOKEN.'
    )
  }

  const targetPath = process.env.PLAYWRIGHT_VERCEL_PROTECTION_PATH?.trim() || '/'
  const seedUrl = new URL(targetPath, baseURL)
  seedUrl.searchParams.set('x-vercel-set-bypass-cookie', 'true')
  seedUrl.searchParams.set('x-vercel-protection-bypass', bypassToken)

  return seedUrl.toString()
}

async function clearVercelProtectionState() {
  await rm(storageStatePath, {force: true})
}

// En TARGET=local el rate limit vive en la base de pruebas y acumula los logins de cada ejecución
// (ventana de 300 s). Se vacía al inicio para que una suite completa no falle por "login-rate-limited".
// Solo se ejecuta si el guard verificó que Supabase es local.
async function resetLocalRateLimits() {
  if (process.env.WEB_BANDS_E2E_TARGET !== 'local') return

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !secretKey) return

  const response = await fetch(`${supabaseUrl}/rest/v1/rate_limit_buckets?updated_at=gte.1970-01-01T00:00:00Z`, {
    method: 'DELETE',
    headers: {apikey: secretKey, Authorization: `Bearer ${secretKey}`, Prefer: 'return=minimal'},
  })
  if (!response.ok) {
    throw new Error(`No se pudo limpiar rate_limit_buckets en Supabase local (${response.status}).`)
  }
}

export default async function globalSetup(config: FullConfig) {
  await resetLocalRateLimits()

  const baseURL = getConfiguredBaseURL(config)
  const protectionSeedUrl = getVercelProtectionSeedUrl(baseURL)

  if (!protectionSeedUrl) {
    await clearVercelProtectionState()
    return
  }

  await mkdir(generatedDir, {recursive: true})

  const browser = await chromium.launch()
  const context = await browser.newContext()
  const page = await context.newPage()

  try {
    const response = await page.goto(protectionSeedUrl, {
      timeout: 60_000,
      waitUntil: 'domcontentloaded',
    })
    await page.waitForTimeout(2_000)

    if (page.url().startsWith('https://vercel.com/login')) {
      throw new Error(
        'The Vercel preview still redirected to vercel.com/login. For headless Playwright runs, prefer PLAYWRIGHT_VERCEL_PROTECTION_BYPASS_TOKEN or disable preview protection temporarily.'
      )
    }

    if (!response || !response.ok()) {
      const status = response ? `${response.status()} ${response.statusText()}` : 'no response'
      throw new Error(`Could not initialize Vercel preview access for Playwright (${status}).`)
    }

    await context.storageState({path: storageStatePath})
  } finally {
    await context.close()
    await browser.close()
  }
}
