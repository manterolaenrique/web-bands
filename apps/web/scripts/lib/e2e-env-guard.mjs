// QA-1 · Guard de entorno de pruebas.
//
// Toda prueba que escribe datos (fixture e2e, Playwright) debe pasar por aca. El guard:
//  1. Carga las variables SOLO desde el archivo de pruebas (`.env.e2e.local` o E2E_ENV_FILE),
//     nunca desde `.env.local` (que tiene la configuracion de produccion).
//  2. Bloquea la ejecucion si no puede verificar POSITIVAMENTE que cada servicio
//     (Supabase, Sanity, URL de la app) es de pruebas. Ante la duda, falla cerrado.
//
// Nunca imprime valores de variables: solo nombres y motivos.
import {existsSync, readFileSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const PRODUCTION_HOSTNAMES = ['web-bands.vercel.app', 'web-bands-v2.vercel.app']
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])
const ALLOWED_TARGETS = new Set(['local', 'staging'])

export const REQUIRED_KEYS = [
  'WEB_BANDS_E2E_TARGET',
  'NEXT_PUBLIC_SITE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_SECRET_KEY',
  'NEXT_PUBLIC_SANITY_PROJECT_ID',
  'NEXT_PUBLIC_SANITY_DATASET',
]

// Sanity de escritura: solo con E2E_SANITY_WRITE=true y un dataset de pruebas (nunca en TARGET=local).
export function isSanityWriteEnabled(env) {
  return (env.E2E_SANITY_WRITE || '').trim().toLowerCase() === 'true'
}

// Si alguna de estas variables tiene el mismo valor que en la configuracion de produccion, se bloquea.
const SECRET_KEYS_MUST_DIFFER = ['SUPABASE_SECRET_KEY', 'SANITY_API_WRITE_TOKEN', 'NEXT_PUBLIC_SUPABASE_URL']

export class E2EGuardError extends Error {}

export const E2E_DISABLED_VALUE = '__disabled_in_e2e__'

export function parseEnvText(text) {
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/)
    if (!match) continue
    let value = match[2]
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    values[match[1]] = value
  }
  return values
}

function hostnameOf(value) {
  try {
    return new URL(value).hostname.toLowerCase()
  } catch {
    return null
  }
}

function supabaseRefOf(url) {
  const host = hostnameOf(url)
  const match = host?.match(/^([a-z0-9]+)\.supabase\.co$/)
  return match ? match[1] : null
}

/**
 * Verifica (sin efectos) que `env` apunta a un entorno de pruebas.
 * `production` son las variables de produccion conocidas (de `.env.local` o de
 * WEB_BANDS_PRODUCTION_* ); si no hay ninguna referencia de produccion, se bloquea.
 * Devuelve la lista de problemas; vacia = OK.
 */
export function findE2EEnvironmentProblems(env, production) {
  const problems = []

  for (const key of REQUIRED_KEYS) {
    if (!env[key]?.trim()) problems.push(`Falta ${key} en el archivo de pruebas.`)
  }
  if (problems.length) return problems

  const target = env.WEB_BANDS_E2E_TARGET.trim()
  if (!ALLOWED_TARGETS.has(target)) {
    problems.push('WEB_BANDS_E2E_TARGET debe ser "local" o "staging".')
  }

  const productionSupabaseRef = production.supabaseRef
  const productionSanity = production.sanity
  if (!productionSupabaseRef || !productionSanity?.projectId || !productionSanity?.dataset) {
    problems.push(
      'No se pudo identificar la configuración de producción para compararla (falta .env.local o WEB_BANDS_PRODUCTION_SUPABASE_REF / WEB_BANDS_PRODUCTION_SANITY).'
    )
    return problems
  }

  // Supabase: local, o un proyecto remoto explícitamente permitido y distinto del de producción.
  const supabaseHost = hostnameOf(env.NEXT_PUBLIC_SUPABASE_URL)
  const supabaseRef = supabaseRefOf(env.NEXT_PUBLIC_SUPABASE_URL)
  const supabaseIsLocal = supabaseHost !== null && LOCAL_HOSTNAMES.has(supabaseHost)
  if (!supabaseIsLocal) {
    if (!supabaseRef) {
      problems.push('NEXT_PUBLIC_SUPABASE_URL no es local ni un proyecto *.supabase.co reconocible.')
    } else if (supabaseRef === productionSupabaseRef) {
      problems.push('Supabase apunta al proyecto de PRODUCCIÓN.')
    } else if (supabaseRef !== env.E2E_SUPABASE_PROJECT_REF?.trim()) {
      problems.push('El proyecto de Supabase no coincide con E2E_SUPABASE_PROJECT_REF (lista de permitidos).')
    }
  }
  if (target === 'local' && !supabaseIsLocal) {
    problems.push('Con WEB_BANDS_E2E_TARGET=local, Supabase debe ser local.')
  }

  // Sanity. En TARGET=local NO hay dataset de pruebas: el E2E solo LEE el dataset público de producción
  // y no puede escribir (sin token de escritura). Sin esa lectura, las páginas públicas no cargan.
  // Cualquier otro caso exige un dataset de pruebas que no sea "production".
  const sanityProject = env.NEXT_PUBLIC_SANITY_PROJECT_ID.trim()
  const sanityDataset = env.NEXT_PUBLIC_SANITY_DATASET.trim()
  const sanityWrites = isSanityWriteEnabled(env)
  const sanityReadOnlyLocal = target === 'local' && !sanityWrites
  const pointsToProductionDataset =
    sanityProject === productionSanity.projectId && sanityDataset === productionSanity.dataset

  if (!sanityReadOnlyLocal) {
    if (pointsToProductionDataset) problems.push('Sanity apunta al dataset de PRODUCCIÓN.')
    if (sanityDataset === 'production') problems.push('El dataset de Sanity de pruebas no puede llamarse "production".')
  }
  if (target === 'local' && sanityWrites) {
    problems.push('En WEB_BANDS_E2E_TARGET=local no se permite escritura en Sanity (E2E_SANITY_WRITE=true).')
  }
  if (sanityReadOnlyLocal && env.SANITY_API_WRITE_TOKEN?.trim()) {
    problems.push('Con Sanity de solo lectura (local) no puede existir SANITY_API_WRITE_TOKEN en el archivo de pruebas.')
  }
  if (sanityWrites && !env.SANITY_API_WRITE_TOKEN?.trim()) {
    problems.push('E2E_SANITY_WRITE=true requiere SANITY_API_WRITE_TOKEN.')
  }
  if (sanityDataset !== env.E2E_SANITY_DATASET?.trim()) {
    problems.push('El dataset de Sanity no coincide con E2E_SANITY_DATASET (lista de permitidos).')
  }

  // Credenciales: ninguna puede ser la de producción.
  for (const key of SECRET_KEYS_MUST_DIFFER) {
    if (production.values?.[key] && production.values[key] === env[key]) {
      problems.push(`${key} es igual al de producción.`)
    }
  }

  // URLs de la app: nunca los dominios de producción.
  for (const key of ['NEXT_PUBLIC_SITE_URL', 'PLAYWRIGHT_BASE_URL']) {
    const host = env[key] ? hostnameOf(env[key]) : null
    if (env[key] && !host) problems.push(`${key} no es una URL válida.`)
    if (host && PRODUCTION_HOSTNAMES.includes(host)) problems.push(`${key} apunta al dominio de PRODUCCIÓN.`)
  }

  return problems
}

export function readProductionReference({envLocalPath = path.join(appRoot, '.env.local'), processEnv = process.env} = {}) {
  const values = existsSync(envLocalPath) ? parseEnvText(readFileSync(envLocalPath, 'utf8')) : {}
  const sanityFromEnv = processEnv.WEB_BANDS_PRODUCTION_SANITY?.split('/') || []
  return {
    supabaseRef: supabaseRefOf(values.NEXT_PUBLIC_SUPABASE_URL) || processEnv.WEB_BANDS_PRODUCTION_SUPABASE_REF?.trim() || null,
    sanity: {
      projectId: values.NEXT_PUBLIC_SANITY_PROJECT_ID || sanityFromEnv[0] || null,
      dataset: values.NEXT_PUBLIC_SANITY_DATASET || sanityFromEnv[1] || null,
    },
    values,
  }
}

/**
 * Carga el archivo de pruebas en process.env (sobrescribiendo) y verifica el entorno.
 * Lanza E2EGuardError si algo no se puede verificar. Llamarlo antes de cualquier escritura.
 */
export function prepareE2EEnvironment({processEnv = process.env, envLocalPath} = {}) {
  const envFile = path.resolve(appRoot, processEnv.E2E_ENV_FILE || '.env.e2e.local')
  if (path.basename(envFile) === '.env.local') {
    throw new E2EGuardError('E2E_ENV_FILE no puede ser .env.local (configuración de producción).')
  }
  let testValues
  if (existsSync(envFile)) {
    testValues = parseEnvText(readFileSync(envFile, 'utf8'))
  } else if (processEnv.CI === 'true' && !processEnv.E2E_ENV_FILE) {
    // En CI no hay archivo: las variables de pruebas llegan como secrets de staging y la
    // referencia de producción como variables WEB_BANDS_PRODUCTION_* (identificadores públicos).
    testValues = Object.fromEntries(Object.entries(processEnv).filter(([, value]) => typeof value === 'string'))
  } else {
    throw new E2EGuardError(
      `No existe ${path.relative(appRoot, envFile)}. Creálo a partir de .env.e2e.example (ver docs/audit/06-estrategia-testing.md).`
    )
  }

  const merged = {...testValues, PLAYWRIGHT_BASE_URL: processEnv.PLAYWRIGHT_BASE_URL || testValues.PLAYWRIGHT_BASE_URL}
  const problems = findE2EEnvironmentProblems(merged, readProductionReference({envLocalPath, processEnv}))
  if (problems.length) {
    throw new E2EGuardError(`Entorno de pruebas NO verificado; se bloquea la ejecución:\n- ${problems.join('\n- ')}`)
  }

  // Las variables de pruebas tienen prioridad sobre cualquier otra: Next.js usa process.env antes
  // que los archivos .env. Toda variable de producción (.env.local) que el archivo de pruebas no
  // defina se neutraliza con un centinela, para que Next no la tome de .env.local (p. ej. RESEND_API_KEY).
  const production = readProductionReference({envLocalPath, processEnv})
  const neutralizedKeys = []
  for (const key of Object.keys(production.values || {})) {
    if (!(key in testValues)) {
      processEnv[key] = E2E_DISABLED_VALUE
      neutralizedKeys.push(key)
    }
  }
  // El E2E nunca envía correos reales: aunque la clave de Resend esté en el entorno del shell, se neutraliza.
  if (!('RESEND_API_KEY' in testValues) && !neutralizedKeys.includes('RESEND_API_KEY')) {
    processEnv.RESEND_API_KEY = E2E_DISABLED_VALUE
    neutralizedKeys.push('RESEND_API_KEY')
  }
  for (const [key, value] of Object.entries(testValues)) {
    processEnv[key] = value
  }
  return {envFile, target: testValues.WEB_BANDS_E2E_TARGET, neutralizedKeys}
}
