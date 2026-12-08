#!/usr/bin/env node
// Ejecuta las pruebas RLS de supabase/tests/rls/*.sql contra la base LOCAL de Supabase
// (contenedor Docker creado por `npx supabase db start`). Nunca se conecta a una base remota.
// Cada archivo corre dentro de una transaccion que termina en ROLLBACK.
import {execFileSync, spawnSync} from 'node:child_process'
import {readdirSync, readFileSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const testsDir = path.join(repoRoot, 'supabase', 'tests', 'rls')
const migrationsDir = path.join(repoRoot, 'supabase', 'migrations')

function findLocalDbContainer() {
  const output = execFileSync('docker', ['ps', '--filter', 'name=supabase_db_', '--format', '{{.Names}}'], {
    encoding: 'utf8',
  }).trim()
  const names = output.split(/\r?\n/).filter(Boolean)
  if (names.length !== 1) {
    throw new Error(
      `Se esperaba exactamente un contenedor local supabase_db_* y hay ${names.length}. Ejecutá "npx supabase db start".`
    )
  }
  return names[0]
}

function psql(container, sql) {
  return spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], {
    input: sql,
    encoding: 'utf8',
  })
}

function applyPendingMigrations(container) {
  const applied = new Set(
    execFileSync(
      'docker',
      ['exec', container, 'psql', '-U', 'postgres', '-tAc', 'select version from supabase_migrations.schema_migrations'],
      {encoding: 'utf8'}
    )
      .split(/\r?\n/)
      .filter(Boolean)
  )

  for (const file of readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort()) {
    const version = file.split('_')[0]
    if (applied.has(version)) continue
    const sql = `${readFileSync(path.join(migrationsDir, file), 'utf8')}
insert into supabase_migrations.schema_migrations (version, name) values ('${version}', '${file.replace(/'/g, '')}')
on conflict do nothing;`
    const result = psql(container, sql)
    if (result.status !== 0) {
      throw new Error(`Fallo la migracion local ${file}:\n${result.stderr}`)
    }
    console.log(`migracion local aplicada: ${file}`)
  }
}

const container = findLocalDbContainer()
applyPendingMigrations(container)

let failures = 0
for (const file of readdirSync(testsDir).filter((name) => name.endsWith('.test.sql')).sort()) {
  const result = psql(container, readFileSync(path.join(testsDir, file), 'utf8'))
  const oks = (result.stderr.match(/NOTICE:\s+ok /g) || []).length
  if (result.status !== 0) {
    failures += 1
    const failure = result.stderr.split(/\r?\n/).find((line) => line.includes('ERROR')) || result.stderr
    console.error(`✗ ${file}: ${failure.trim()}`)
  } else {
    console.log(`✓ ${file}: ${oks} comprobaciones`)
  }
}

process.exit(failures ? 1 : 0)
