#!/usr/bin/env node
/**
 * SEC-4 · Mitigacion y migracion del press kit privado (internalKit).
 *
 * Saca `internalKit` del dataset PUBLICO de Sanity y lo lleva a Supabase
 * (`public.band_press_kits`, con RLS). Por defecto todo es simulacion: nada se escribe
 * sin `--apply`, y en el dataset `production` ademas hace falta `--confirm-production`.
 *
 * Nunca imprime valores privados ni credenciales: solo ids de documento, nombres de
 * campos, conteos y hashes.
 *
 * Comandos (ver docs/audit/10-sec4-procedimiento.md):
 *   inventory                                   lectura: que documentos/campos estan expuestos
 *   backup --out <archivo>                      respaldo CIFRADO fuera del repo
 *   copy-to-supabase --backup <archivo>         copia a band_press_kits (no pisa filas existentes)
 *   unset --backup <archivo>                    retira internalKit de Sanity (con bloqueo por revision)
 *   preflight [--backup <archivo>]              lectura: revision actual del documento y (si hay respaldo) si cambio
 *   verify                                      consultas ANONIMAS: debe dar 0 en API y CDN
 *   export-supabase --out <archivo>             respaldo cifrado de band_press_kits (antes de un rollback)
 *
 * No existe un comando para volver a escribir internalKit en Sanity: ningun rollback puede
 * republicar estos datos en el dataset publico. El respaldo solo se restaura hacia Supabase.
 *
 * Opciones comunes: --env-file <ruta> (por defecto apps/web/.env.local), --apply, --confirm-production
 * El respaldo se cifra con AES-256-GCM; la clave se deriva con scrypt (N=2^17) de una frase que
 * el script pide SIN ECO por la terminal (no se escribe en archivos ni en el historial del shell).
 */
import {createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync} from 'node:crypto'
import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'

import {createClient as createSanityClient} from '@sanity/client'
import {createClient as createSupabaseClient} from '@supabase/supabase-js'

const appRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const repoRoot = path.resolve(appRoot, '..', '..')
const API_VERSION = '2026-03-01'
const BACKUP_FORMAT = 'sec4-internal-kit-backup/v2'
const KDF_PARAMS = {N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024}
const LOCAL_SUPABASE_HOSTS = new Set(['localhost', '127.0.0.1'])
const INTERNAL_KIT_FIELDS = [
  'shortPitch',
  'bioShort',
  'bioLong',
  'shareNotes',
  'contactName',
  'contactEmail',
  'contactPhone',
  'bookingNotes',
  'keyLinks',
]

// ---------- argumentos y entorno ----------

function parseArgs(argv) {
  const [command, ...rest] = argv
  const options = {}
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]
    if (!token.startsWith('--')) throw new Error(`Argumento inesperado: ${token}`)
    const key = token.slice(2)
    const next = rest[index + 1]
    if (next && !next.startsWith('--')) {
      options[key] = next
      index += 1
    } else {
      options[key] = true
    }
  }
  return {command, options}
}

function loadEnvFile(pathname) {
  if (!existsSync(pathname)) throw new Error(`No existe el archivo de entorno: ${pathname}`)
  for (const line of readFileSync(pathname, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_]+)=(.*)$/)
    if (!match) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    process.env[match[1]] ??= value
  }
}

function requiredEnv(name) {
  const value = process.env[name]
  if (!value) throw new Error(`Falta la variable de entorno ${name}`)
  return value
}

function sanityTarget() {
  return {
    projectId: requiredEnv('NEXT_PUBLIC_SANITY_PROJECT_ID'),
    dataset: requiredEnv('NEXT_PUBLIC_SANITY_DATASET'),
  }
}

function assertWriteAllowed(options, target) {
  if (!options.apply) return false
  if (target.dataset === 'production' && !options['confirm-production']) {
    throw new Error('Dataset "production": agregá --confirm-production para escribir (requiere autorización).')
  }
  return true
}

function sanityAuthClient() {
  return createSanityClient({
    ...sanityTarget(),
    apiVersion: API_VERSION,
    token: requiredEnv('SANITY_API_WRITE_TOKEN'),
    useCdn: false,
    perspective: 'raw',
  })
}

function supabaseAdminClient() {
  return createSupabaseClient(
    requiredEnv('NEXT_PUBLIC_SUPABASE_URL'),
    process.env.SUPABASE_SECRET_KEY || requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
    {auth: {persistSession: false, autoRefreshToken: false}}
  )
}

// ---------- respaldo cifrado ----------

function assertOutsideRepo(file) {
  const resolved = path.resolve(file)
  const relative = path.relative(repoRoot, resolved)
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
    throw new Error('El respaldo debe guardarse FUERA del repositorio Git.')
  }
  return resolved
}

let cachedPassphrase = null

/** Solo para pruebas automatizadas: evita el prompt interactivo. */
export function setPassphraseForTests(passphrase) {
  cachedPassphrase = passphrase
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('La frase del respaldo se pide por terminal interactiva (sin eco).'))
      return
    }
    process.stdout.write(question)
    const stdin = process.stdin
    let value = ''
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.off('data', onData)
          process.stdout.write('\n')
          resolve(value)
          return
        }
        if (char === '\u0003') {
          stdin.setRawMode(false)
          process.exit(130)
        }
        value = char === '\u0008' || char === '\u007f' ? value.slice(0, -1) : value + char
      }
    }
    stdin.on('data', onData)
  })
}

async function getPassphrase({confirm = false} = {}) {
  if (cachedPassphrase) return cachedPassphrase
  const passphrase = await promptHidden('Frase del respaldo (no se muestra): ')
  if (passphrase.length < 16) throw new Error('La frase debe tener al menos 16 caracteres.')
  if (confirm && (await promptHidden('Repetí la frase: ')) !== passphrase) {
    throw new Error('Las frases no coinciden.')
  }
  cachedPassphrase = passphrase
  return passphrase
}

function deriveKey(passphrase, salt, params = KDF_PARAMS) {
  return scryptSync(passphrase, salt, 32, params)
}

export async function writeEncrypted(file, payload) {
  const target = assertOutsideRepo(file)
  if (existsSync(target)) throw new Error('El archivo de respaldo ya existe; usá otro nombre.')
  const passphrase = await getPassphrase({confirm: true})
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv, {authTagLength: 16})
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
  const envelope = {
    format: BACKUP_FORMAT,
    cipher: 'aes-256-gcm',
    kdf: {name: 'scrypt', N: KDF_PARAMS.N, r: KDF_PARAMS.r, p: KDF_PARAMS.p},
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: body.toString('base64'),
  }
  const serialized = JSON.stringify(envelope)
  writeFileSync(target, serialized, {mode: 0o600, flag: 'wx'})
  return {target, sha256: createHash('sha256').update(serialized).digest('hex')}
}

export async function readEncrypted(file) {
  const envelope = JSON.parse(readFileSync(path.resolve(file), 'utf8'))
  if (envelope.format !== BACKUP_FORMAT || envelope.kdf?.name !== 'scrypt') {
    throw new Error('Formato de respaldo desconocido.')
  }
  const {N, r, p} = envelope.kdf
  const key = deriveKey(await getPassphrase(), Buffer.from(envelope.salt, 'base64'), {...KDF_PARAMS, N, r, p})
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'), {authTagLength: 16})
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
  let plain
  try {
    plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()])
  } catch {
    throw new Error('No se pudo descifrar el respaldo (frase incorrecta o archivo alterado).')
  }
  return JSON.parse(plain.toString('utf8'))
}

async function readBackupFor(file, target) {
  const data = await readEncrypted(file)
  if (data.projectId !== target.projectId || data.dataset !== target.dataset) {
    throw new Error('El respaldo corresponde a otro proyecto/dataset.')
  }
  return data
}

// ---------- utilidades ----------

function filledFields(internalKit) {
  if (!internalKit || typeof internalKit !== 'object') return []
  return INTERNAL_KIT_FIELDS.filter((field) => {
    const value = internalKit[field]
    return Array.isArray(value) ? value.length > 0 : Boolean(value)
  })
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

/** Huella de todo el documento salvo internalKit y metadatos de revision. */
export function publicFingerprint(document) {
  const clone = {...document}
  for (const key of ['internalKit', '_rev', '_updatedAt']) delete clone[key]
  return createHash('sha256').update(stableStringify(clone)).digest('hex')
}

function bandIdFromDocumentId(documentId) {
  const published = documentId.replace(/^drafts\./, '')
  const match = published.match(/^banda[-.]([0-9a-f-]{36})$/i)
  return match ? match[1] : null
}

export function kitToRow(bandId, kit = {}) {
  return {
    band_id: bandId,
    short_pitch: kit.shortPitch || null,
    bio_short: kit.bioShort || null,
    bio_long: kit.bioLong || null,
    share_notes: kit.shareNotes || null,
    contact_name: kit.contactName || null,
    contact_email: kit.contactEmail || null,
    contact_phone: kit.contactPhone || null,
    booking_notes: kit.bookingNotes || null,
    key_links: Array.isArray(kit.keyLinks)
      ? kit.keyLinks.map((link) => ({_key: link._key, label: link.label, url: link.url, kind: link.kind}))
      : [],
  }
}

const ROW_CONTENT_FIELDS = [
  'short_pitch',
  'bio_short',
  'bio_long',
  'share_notes',
  'contact_name',
  'contact_email',
  'contact_phone',
  'booking_notes',
  'key_links',
]

/** Hash del contenido privado normalizado: permite comparar origen y destino sin mostrar valores. */
export function contentHash(row) {
  const normalized = Object.fromEntries(
    ROW_CONTENT_FIELDS.map((field) => [
      field,
      field === 'key_links'
        ? (row.key_links || []).map((link) => ({_key: link._key, label: link.label, url: link.url, kind: link.kind}))
        : row[field] || null,
    ])
  )
  return createHash('sha256').update(stableStringify(normalized)).digest('hex')
}

async function assertDocumentsUnchanged(client, backupDocuments) {
  for (const saved of backupDocuments) {
    const current = await client.fetch('*[_id == $id][0]{_id, _rev, internalKit}', {id: saved._id})
    if (!current) throw new Error(`${saved._id} ya no existe en Sanity.`)
    if (current._rev !== saved._rev) {
      throw new Error(
        `${saved._id} cambió desde el respaldo (revisión ${saved._rev} -> ${current._rev}). Generá un respaldo nuevo.`
      )
    }
  }
}

async function loadExposedDocuments(client) {
  return client.fetch('*[_type == "banda" && defined(internalKit)]{_id, _rev, internalKit}')
}

// ---------- comandos ----------

async function inventory() {
  const client = sanityAuthClient()
  const docs = await loadExposedDocuments(client)
  console.log(`Documentos "banda" con internalKit (publicados y borradores): ${docs.length}`)
  for (const doc of docs) {
    console.log(`- ${doc._id}  campos con datos: ${filledFields(doc.internalKit).join(', ') || '(vacio)'}`)
  }
  await verify({quiet: true})
}


async function backup(options) {
  if (!options.out) throw new Error('Falta --out <archivo fuera del repo>.')
  const target = sanityTarget()
  const docs = await loadExposedDocuments(sanityAuthClient())
  const {target: file, sha256} = await writeEncrypted(options.out, {
    createdAt: new Date().toISOString(),
    ...target,
    documents: docs,
  })
  console.log(`Respaldo cifrado: ${docs.length} documento(s) -> ${file}`)
  for (const doc of docs) console.log(`- ${doc._id} @ revisión ${doc._rev}`)
  console.log(`SHA-256 del archivo: ${sha256}`)
  const roundTrip = await readEncrypted(file)
  if (roundTrip.documents.length !== docs.length) throw new Error('El respaldo no se pudo verificar.')
  console.log('Verificación de descifrado: OK')
}

async function copyToSupabase(options) {
  if (!options.backup) throw new Error('Falta --backup <archivo>.')
  const data = await readBackupFor(options.backup, sanityTarget())
  const drafts = data.documents.filter((doc) => doc._id.startsWith('drafts.'))
  if (drafts.length > 0) {
    throw new Error(`El respaldo incluye ${drafts.length} borrador(es): revisarlos a mano antes de copiar.`)
  }
  const supabase = supabaseAdminClient()
  const published = data.documents
  const rows = []

  // Ninguna modificación concurrente: la revisión actual debe ser la del respaldo.
  await assertDocumentsUnchanged(sanityAuthClient(), published)

  for (const doc of published) {
    const fromId = bandIdFromDocumentId(doc._id)
    const {data: band, error} = await supabase
      .from('bands')
      .select('id')
      .or(`sanity_document_id.eq.${doc._id}${fromId ? `,id.eq.${fromId}` : ''}`)
      .maybeSingle()
    if (error || !band) {
      throw new Error(`${doc._id}: no se encontró la banda en Supabase; se detiene sin copiar nada.`)
    }
    rows.push({...kitToRow(band.id, doc.internalKit || {}), updated_by: null})
    console.log(`- ${doc._id} -> band ${band.id}: ${filledFields(doc.internalKit).join(', ')}`)
  }

  const supabaseHost = new URL(requiredEnv('NEXT_PUBLIC_SUPABASE_URL')).host
  if (!options.apply) {
    console.log(`SIMULACION: se copiarían ${rows.length} kit(s) a ${supabaseHost}. Agregá --apply para escribir.`)
    return
  }
  if (!LOCAL_SUPABASE_HOSTS.has(supabaseHost.split(':')[0]) && !options['confirm-production']) {
    throw new Error(`Supabase remoto (${supabaseHost}): agregá --confirm-production para escribir (requiere autorización).`)
  }
  // ignoreDuplicates: si la banda ya guardó su kit con la app nueva, no se pisa.
  const {error} = await supabase.from('band_press_kits').upsert(rows, {onConflict: 'band_id', ignoreDuplicates: true})
  if (error) throw new Error(`No se pudo copiar a Supabase (${error.code || 'error'}).`)
  await verifyCopy(supabase, rows)
}

async function verifyCopy(supabase, expectedRows) {
  const {data, error} = await supabase
    .from('band_press_kits')
    .select(ROW_CONTENT_FIELDS.concat('band_id').join(', '))
    .in('band_id', expectedRows.map((row) => row.band_id))
  if (error) throw new Error(`No se pudo verificar la copia (${error.code || 'error'}).`)
  let mismatches = 0
  for (const expected of expectedRows) {
    const stored = (data || []).find((row) => row.band_id === expected.band_id)
    const same = Boolean(stored) && contentHash(stored) === contentHash(expected)
    if (!same) mismatches += 1
    console.log(`- band ${expected.band_id}: ${stored ? 'presente' : 'AUSENTE'} · contenido ${same ? 'idéntico al respaldo' : 'DISTINTO al respaldo'}`)
  }
  if (mismatches) {
    process.exitCode = 3
    throw new Error(`${mismatches} kit(s) no coinciden con el respaldo. No continuar con el retiro.`)
  }
  console.log(`Verificación de la copia: ${expectedRows.length}/${expectedRows.length} idénticos (comparación por hash, sin valores).`)
}

async function unset(options) {
  if (!options.backup) throw new Error('Falta --backup <archivo> (el respaldo es obligatorio antes de borrar).')
  const target = sanityTarget()
  const backupData = await readBackupFor(options.backup, target)
  const backedUp = new Map(backupData.documents.map((doc) => [doc._id, doc]))
  const client = sanityAuthClient()
  const docs = await loadExposedDocuments(client)

  for (const doc of docs) {
    const saved = backedUp.get(doc._id)
    if (!saved || JSON.stringify(saved.internalKit) !== JSON.stringify(doc.internalKit)) {
      throw new Error(`${doc._id} cambió desde el respaldo: generá un respaldo nuevo antes de continuar.`)
    }
  }

  if (!assertWriteAllowed(options, target)) {
    console.log(`SIMULACION: se retiraría internalKit de ${docs.length} documento(s): ${docs.map((d) => d._id).join(', ')}`)
    console.log('Agregá --apply (y --confirm-production en producción) para ejecutar.')
    return
  }

  for (const doc of docs) {
    const before = await client.getDocument(doc._id)
    const fingerprintBefore = publicFingerprint(before)
    // ifRevisionID: si alguien editó el documento entre la lectura y el borrado, falla sin escribir.
    await client.patch(doc._id).ifRevisionId(before._rev).unset(['internalKit']).commit()
    const after = await client.getDocument(doc._id)
    if (after.internalKit !== undefined) throw new Error(`${doc._id}: internalKit sigue presente.`)
    if (publicFingerprint(after) !== fingerprintBefore) {
      throw new Error(`${doc._id}: cambió contenido público. Revisar con el respaldo de inmediato.`)
    }
    console.log(`- ${doc._id}: internalKit retirado; contenido público idéntico (hash ${fingerprintBefore.slice(0, 12)})`)
  }
  console.log(`Momento del retiro (para verificar el historial más adelante): ${new Date().toISOString()}`)
  await verify({})
}

async function anonymousCount(host, query) {
  const {projectId, dataset} = sanityTarget()
  const url = `https://${projectId}.${host}/v${API_VERSION}/data/query/${dataset}?query=${encodeURIComponent(query)}`
  const response = await fetch(url)
  if (!response.ok) return `HTTP ${response.status}`
  const body = await response.json()
  return body.result
}

async function verify(options = {}) {
  const {quiet} = options
  const {projectId, dataset} = sanityTarget()
  const checks = [
    ['API (sin CDN)', 'api.sanity.io', 'count(*[defined(internalKit)])'],
    ['API CDN', 'apicdn.sanity.io', 'count(*[defined(internalKit)])'],
    ['API: campos sueltos', 'api.sanity.io', 'count(*[defined(internalKit.contactPhone) || defined(internalKit.contactEmail) || defined(internalKit.shortPitch)])'],
  ]
  let exposed = 0
  for (const [label, host, query] of checks) {
    const result = await anonymousCount(host, query)
    if (result !== 0) exposed += 1
    console.log(`Anónimo · ${label}: ${result}`)
  }
  // Historial: el documento afectado, en un momento ANTERIOR al retiro (--before <ISO>).
  // Solo se informa si internalKit sigue presente (sí/no); nunca valores.
  const documentIds = String(options.doc || '').split(',').filter(Boolean)
  if (documentIds.length && options.before) {
    for (const documentId of documentIds) {
      const historyUrl = `https://${projectId}.api.sanity.io/v${API_VERSION}/data/history/${dataset}/documents/${encodeURIComponent(documentId)}?time=${encodeURIComponent(options.before)}`
      const response = await fetch(historyUrl)
      let present = false
      if (response.ok) {
        const body = await response.json()
        present = Boolean(body.documents?.[0]?.internalKit)
      }
      if (present) exposed += 1
      console.log(`Anónimo · historial de ${documentId} @ ${options.before}: HTTP ${response.status} · internalKit ${present ? 'PRESENTE' : 'ausente'}`)
    }
  } else if (!quiet) {
    console.log('Historial: no verificado (usar --doc <id> --before <ISO anterior al retiro>).')
  }
  if (!quiet) {
    console.log(exposed === 0 ? 'RESULTADO: sin exposición anónima.' : 'RESULTADO: todavía hay exposición anónima.')
    if (exposed) process.exitCode = 2
  }
}

async function preflight(options) {
  const client = sanityAuthClient()
  const docs = await loadExposedDocuments(client)
  for (const doc of docs) {
    const meta = await client.fetch('*[_id == $id][0]{_rev, _updatedAt}', {id: doc._id})
    console.log(`- ${doc._id} @ revisión ${meta._rev} · última escritura ${meta._updatedAt} · campos: ${filledFields(doc.internalKit).join(', ')}`)
  }
  if (options.backup) {
    const data = await readBackupFor(options.backup, sanityTarget())
    await assertDocumentsUnchanged(client, data.documents)
    console.log('Sin cambios desde el respaldo: las revisiones coinciden.')
  }
}

async function exportSupabase(options) {
  if (!options.out) throw new Error('Falta --out <archivo fuera del repo>.')
  const {data, error} = await supabaseAdminClient().from('band_press_kits').select('*')
  if (error) throw new Error(`No se pudo leer band_press_kits (${error.code || 'error'}).`)
  const {target, sha256} = await writeEncrypted(options.out, {
    createdAt: new Date().toISOString(),
    ...sanityTarget(),
    supabaseRows: data,
    documents: [],
  })
  console.log(`Respaldo cifrado de band_press_kits: ${data.length} fila(s) -> ${target}`)
  console.log(`SHA-256 del archivo: ${sha256}`)
}

const COMMANDS = {
  inventory,
  backup,
  'copy-to-supabase': copyToSupabase,
  unset,
  verify,
  preflight,
  'export-supabase': exportSupabase,
}

async function main() {
  const {command, options} = parseArgs(process.argv.slice(2))
  const handler = COMMANDS[command]
  if (!handler) {
    console.log(`Uso: node scripts/sec4-internal-kit.mjs <${Object.keys(COMMANDS).join('|')}> [opciones]`)
    process.exitCode = 1
    return
  }
  loadEnvFile(path.resolve(options['env-file'] || path.join(appRoot, '.env.local')))
  const {projectId, dataset} = sanityTarget()
  console.log(`Destino Sanity: proyecto ${projectId} · dataset ${dataset}`)
  await handler(options)
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isEntryPoint) main().catch((error) => {
  // Solo el mensaje: nunca el objeto completo (podría incluir datos o cabeceras).
  console.error(`ERROR: ${error instanceof Error ? error.message : 'desconocido'}`)
  process.exitCode = 1
})
