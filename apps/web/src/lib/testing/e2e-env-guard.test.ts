import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'

import {describe, expect, it} from 'vitest'

import {
  E2E_DISABLED_VALUE,
  E2EGuardError,
  findE2EEnvironmentProblems,
  parseEnvText,
  prepareE2EEnvironment,
  readProductionReference,
} from '../../../scripts/lib/e2e-env-guard.mjs'

// Valores ficticios: ningún identificador ni credencial real.
const production = {
  supabaseRef: 'prodref000000000000a',
  sanity: {projectId: 'prodproj', dataset: 'production'},
  values: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://prodref000000000000a.supabase.co',
    NEXT_PUBLIC_SANITY_PROJECT_ID: 'prodproj',
    NEXT_PUBLIC_SANITY_DATASET: 'production',
    SUPABASE_SECRET_KEY: 'prod-secret',
    SANITY_API_WRITE_TOKEN: 'prod-sanity-token',
    RESEND_API_KEY: 'prod-resend',
  },
}

// En local, Sanity es solo lectura del dataset público (sin token de escritura).
const localEnv = {
  WEB_BANDS_E2E_TARGET: 'local',
  NEXT_PUBLIC_SITE_URL: 'http://localhost:3100',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'local-publishable',
  SUPABASE_SECRET_KEY: 'local-secret',
  NEXT_PUBLIC_SANITY_PROJECT_ID: 'prodproj',
  NEXT_PUBLIC_SANITY_DATASET: 'production',
  E2E_SANITY_DATASET: 'production',
}

// Staging (pospuesto): Sanity de escritura solo en un dataset de pruebas.
const stagingEnv = {
  ...localEnv,
  WEB_BANDS_E2E_TARGET: 'staging',
  NEXT_PUBLIC_SUPABASE_URL: 'https://stagingref00000000000b.supabase.co',
  E2E_SUPABASE_PROJECT_REF: 'stagingref00000000000b',
  NEXT_PUBLIC_SANITY_DATASET: 'e2e',
  E2E_SANITY_DATASET: 'e2e',
  E2E_SANITY_WRITE: 'true',
  SANITY_API_WRITE_TOKEN: 'e2e-sanity-token',
}

describe('e2e-env-guard (QA-1)', () => {
  it('acepta un entorno local y uno de staging permitidos', () => {
    expect(findE2EEnvironmentProblems(localEnv, production)).toEqual([])
    expect(findE2EEnvironmentProblems(stagingEnv, production)).toEqual([])
  })

  it('bloquea si falta cualquier variable requerida', () => {
    const env: Record<string, string> = {...localEnv}
    delete env.NEXT_PUBLIC_SANITY_PROJECT_ID
    expect(findE2EEnvironmentProblems(env, production).join(' ')).toContain('NEXT_PUBLIC_SANITY_PROJECT_ID')
  })

  it('bloquea un objetivo distinto de local o staging', () => {
    expect(findE2EEnvironmentProblems({...localEnv, WEB_BANDS_E2E_TARGET: 'production'}, production)).not.toEqual([])
  })

  it('falla cerrado si no conoce la configuración de producción', () => {
    const unknown = {supabaseRef: null, sanity: {projectId: null, dataset: null}}
    expect(findE2EEnvironmentProblems(localEnv, unknown)).not.toEqual([])
  })

  it('bloquea el proyecto Supabase de producción', () => {
    const env = {...stagingEnv, NEXT_PUBLIC_SUPABASE_URL: 'https://prodref000000000000a.supabase.co', E2E_SUPABASE_PROJECT_REF: 'prodref000000000000a'}
    expect(findE2EEnvironmentProblems(env, production).join(' ')).toContain('PRODUCCIÓN')
  })

  it('bloquea un proyecto Supabase remoto que no está en la lista de permitidos', () => {
    expect(findE2EEnvironmentProblems({...stagingEnv, E2E_SUPABASE_PROJECT_REF: 'otro'}, production)).not.toEqual([])
  })

  it('bloquea Supabase remoto con target=local y URLs no reconocibles', () => {
    expect(findE2EEnvironmentProblems({...stagingEnv, WEB_BANDS_E2E_TARGET: 'local'}, production)).not.toEqual([])
    expect(findE2EEnvironmentProblems({...localEnv, NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.com'}, production)).not.toEqual([])
  })

  it('en local, Sanity solo de lectura sobre el dataset de producción se permite', () => {
    expect(findE2EEnvironmentProblems(localEnv, production)).toEqual([])
  })

  it('en local bloquea cualquier escritura en Sanity', () => {
    const writes = {...localEnv, E2E_SANITY_WRITE: 'true', SANITY_API_WRITE_TOKEN: 'algun-token'}
    expect(findE2EEnvironmentProblems(writes, production).join(' ')).toContain('no se permite escritura')
  })

  it('en local bloquea un token de escritura de Sanity aunque no se use', () => {
    const withToken = {...localEnv, SANITY_API_WRITE_TOKEN: 'algun-token'}
    expect(findE2EEnvironmentProblems(withToken, production).join(' ')).toContain('SANITY_API_WRITE_TOKEN')
  })

  it('fuera de local bloquea el dataset de producción y los datasets no permitidos', () => {
    const prodDataset = {...stagingEnv, NEXT_PUBLIC_SANITY_DATASET: 'production', E2E_SANITY_DATASET: 'production'}
    expect(findE2EEnvironmentProblems(prodDataset, production).join(' ')).toContain('PRODUCCIÓN')
    expect(findE2EEnvironmentProblems({...stagingEnv, E2E_SANITY_DATASET: 'otro'}, production)).not.toEqual([])
  })

  it('con escritura de Sanity habilitada exige token y dataset distinto de producción', () => {
    const noToken = {...stagingEnv, SANITY_API_WRITE_TOKEN: ''}
    expect(findE2EEnvironmentProblems(noToken, production).join(' ')).toContain('requiere SANITY_API_WRITE_TOKEN')
  })

  it('bloquea credenciales iguales a las de producción', () => {
    const secret = findE2EEnvironmentProblems({...localEnv, SUPABASE_SECRET_KEY: production.values.SUPABASE_SECRET_KEY}, production)
    expect(secret.join(' ')).toContain('SUPABASE_SECRET_KEY')
    const token = findE2EEnvironmentProblems({...stagingEnv, SANITY_API_WRITE_TOKEN: production.values.SANITY_API_WRITE_TOKEN}, production)
    expect(token.join(' ')).toContain('SANITY_API_WRITE_TOKEN')
  })

  it('bloquea las URLs de producción como sitio o baseURL de Playwright', () => {
    expect(findE2EEnvironmentProblems({...localEnv, NEXT_PUBLIC_SITE_URL: 'https://web-bands.vercel.app'}, production)).not.toEqual([])
    expect(findE2EEnvironmentProblems({...localEnv, PLAYWRIGHT_BASE_URL: 'https://web-bands-v2.vercel.app/'}, production)).not.toEqual([])
  })

  it('los mensajes nunca incluyen valores', () => {
    const env = {...localEnv, SUPABASE_SECRET_KEY: production.values.SUPABASE_SECRET_KEY}
    const text = findE2EEnvironmentProblems(env, production).join(' ')
    expect(text).not.toContain('prod-secret')
  })

  it('parseEnvText ignora comentarios y quita comillas', () => {
    expect(parseEnvText('# x\nA=1\nB="dos"\n\nC=\'tres\'')).toEqual({A: '1', B: 'dos', C: 'tres'})
  })

  describe('prepareE2EEnvironment', () => {
    function setup(testFile: Record<string, string> | null) {
      const dir = mkdtempSync(path.join(tmpdir(), 'e2e-guard-'))
      const envFile = path.join(dir, '.env.e2e.local')
      if (testFile) {
        writeFileSync(envFile, Object.entries(testFile).map(([k, v]) => `${k}=${v}`).join('\n'))
      }
      const prodFile = path.join(dir, '.env.local')
      writeFileSync(prodFile, Object.entries(production.values).map(([k, v]) => `${k}=${v}`).join('\n'))
      return {envFile, prodFile}
    }

    // Nunca se lee el .env.local real de la máquina: cada test usa una ruta temporal.
    const missingProd = path.join(tmpdir(), 'e2e-guard-no-existe', '.env.local')

    it('rechaza .env.local como archivo de pruebas', () => {
      expect(() =>
        prepareE2EEnvironment({processEnv: {E2E_ENV_FILE: '.env.local'}, envLocalPath: missingProd})
      ).toThrow(E2EGuardError)
    })

    it('bloquea si el archivo de pruebas no existe (fuera de CI)', () => {
      const {envFile, prodFile} = setup(null)
      expect(() => prepareE2EEnvironment({processEnv: {E2E_ENV_FILE: envFile}, envLocalPath: prodFile})).toThrow(
        E2EGuardError
      )
    })

    it('en CI sin archivo y sin referencia de producción, bloquea', () => {
      expect(() =>
        prepareE2EEnvironment({processEnv: {CI: 'true', ...localEnv}, envLocalPath: missingProd})
      ).toThrow(E2EGuardError)
    })

    it('en CI sin archivo, con referencia de producción y valores de pruebas, permite', () => {
      const processEnv = {
        CI: 'true',
        ...localEnv,
        WEB_BANDS_PRODUCTION_SUPABASE_REF: production.supabaseRef,
        WEB_BANDS_PRODUCTION_SANITY: 'prodproj/production',
      }
      expect(prepareE2EEnvironment({processEnv, envLocalPath: missingProd}).target).toBe('local')
    })

    it('bloquea si el archivo de pruebas apunta a producción', () => {
      const {envFile, prodFile} = setup({...localEnv, SUPABASE_SECRET_KEY: production.values.SUPABASE_SECRET_KEY})
      expect(() => prepareE2EEnvironment({processEnv: {E2E_ENV_FILE: envFile}, envLocalPath: prodFile})).toThrow(
        E2EGuardError
      )
    })

    it('carga el entorno de pruebas y neutraliza las variables de producción no definidas', () => {
      const {envFile, prodFile} = setup(localEnv)
      const processEnv: Record<string, string | undefined> = {E2E_ENV_FILE: envFile}

      const result = prepareE2EEnvironment({processEnv, envLocalPath: prodFile})
      expect(result.target).toBe('local')
      expect(processEnv.SUPABASE_SECRET_KEY).toBe('local-secret')
      expect(processEnv.NEXT_PUBLIC_SANITY_DATASET).toBe('production')
      expect(result.neutralizedKeys).toEqual(['SANITY_API_WRITE_TOKEN', 'RESEND_API_KEY'])
      expect(processEnv.SANITY_API_WRITE_TOKEN).toBe(E2E_DISABLED_VALUE)
      expect(processEnv.RESEND_API_KEY).toBe(E2E_DISABLED_VALUE)
    })

    it('readProductionReference usa WEB_BANDS_PRODUCTION_* si no hay .env.local', () => {
      const reference = readProductionReference({
        envLocalPath: missingProd,
        processEnv: {WEB_BANDS_PRODUCTION_SUPABASE_REF: production.supabaseRef, WEB_BANDS_PRODUCTION_SANITY: 'prodproj/production'},
      })
      expect(reference).toMatchObject({supabaseRef: production.supabaseRef, sanity: {projectId: 'prodproj', dataset: 'production'}})
    })
  })
})
