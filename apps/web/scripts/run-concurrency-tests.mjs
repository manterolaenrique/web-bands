#!/usr/bin/env node
// Prueba de concurrencia del trigger de último owner (FUNC-2 / R-3).
// Dos transacciones simultáneas quitan CADA UNA a un owner distinto de la misma banda, que tiene dos owners.
// Debe pasar exactamente una: si ambas pasaran, la banda quedaría sin owner.
// Solo contra la base LOCAL del contenedor supabase_db_*. Nunca remota.
import {execFileSync, spawn} from 'node:child_process'

const BAND = 'c0c0c0c0-0000-4000-8000-00000000ba00'
const OWNER_1 = 'c0c0c0c0-0000-4000-8000-0000000000a1'
const OWNER_2 = 'c0c0c0c0-0000-4000-8000-0000000000a2'

function findLocalDbContainer() {
  const names = execFileSync('docker', ['ps', '--filter', 'name=supabase_db_', '--format', '{{.Names}}'], {
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .filter(Boolean)
  if (names.length !== 1) {
    throw new Error(`Se esperaba exactamente un contenedor local supabase_db_* y hay ${names.length}.`)
  }
  return names[0]
}

const container = findLocalDbContainer()
// Base local a usar. Por defecto la base de trabajo local; se puede apuntar a una base de validación
// (p. ej. WB_CONCURRENCY_DB=wb_validate_clean). Siempre dentro del contenedor local.
const database = process.env.WB_CONCURRENCY_DB || 'postgres'
if (!/^[a-z0-9_]+$/.test(database)) {
  throw new Error('WB_CONCURRENCY_DB debe ser un nombre de base simple.')
}

function runSql(sql) {
  return new Promise((resolve) => {
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-q', '-tA'])
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (code) => resolve({code, stdout, stderr}))
    child.stdin.end(sql)
  })
}

// Cada sesión: en una transacción, quita un owner; el bloqueo de la banda se mantiene hasta el COMMIT.
// Un bloqueo por último owner se captura y se marca como BLOCKED_BY_TRIGGER (esperado en una de las dos).
function session(removedUser) {
  return `
begin;
do $$
begin
  delete from public.band_memberships where band_id = '${BAND}' and user_id = '${removedUser}';
exception when raise_exception then
  if sqlerrm like '%at least one owner%' then
    raise notice 'BLOCKED_BY_TRIGGER';
  else
    raise;
  end if;
end $$;
select pg_sleep(1.5);
commit;
select 'SESSION_DONE';
`
}

const setup = `
insert into auth.users (id, email) values
  ('${OWNER_1}', 'conc-owner-1@example.test'),
  ('${OWNER_2}', 'conc-owner-2@example.test')
on conflict (id) do nothing;
insert into public.bands (id, slug, name, status, created_by) values
  ('${BAND}', 'conc-banda-prueba', 'Concurrencia Prueba', 'draft', '${OWNER_1}')
on conflict (id) do nothing;
insert into public.band_memberships (band_id, user_id, role) values
  ('${BAND}', '${OWNER_1}', 'owner'),
  ('${BAND}', '${OWNER_2}', 'owner')
on conflict (band_id, user_id) do update set role = 'owner';
`

const cleanup = `
delete from public.bands where id = '${BAND}';
delete from auth.users where id in ('${OWNER_1}', '${OWNER_2}');
`

async function main() {
  const failures = []
  const setupResult = await runSql(setup)
  if (setupResult.code !== 0) throw new Error(`setup: ${setupResult.stderr}`)

  try {
    const sessionA = runSql(session(OWNER_1))
    await new Promise((r) => setTimeout(r, 400)) // B empieza mientras A mantiene la transacción abierta
    const sessionB = runSql(session(OWNER_2))
    const [a, b] = await Promise.all([sessionA, sessionB])

    const blocked = [a, b].filter((r) => /BLOCKED_BY_TRIGGER/.test(r.stderr)).length
    const finished = [a, b].filter((r) => /SESSION_DONE/.test(r.stdout)).length
    if (a.code !== 0 || b.code !== 0) failures.push(`error inesperado: ${(a.stderr + b.stderr).trim()}`)
    if (blocked !== 1) failures.push(`se esperaba exactamente 1 sesión bloqueada por el trigger y hubo ${blocked}`)
    if (finished !== 2) failures.push(`ambas sesiones deberían terminar y terminaron ${finished}`)

    const count = await runSql(
      `select count(*) from public.band_memberships where band_id = '${BAND}' and role = 'owner';`
    )
    const owners = Number(count.stdout.trim())
    if (owners !== 1) failures.push(`la banda quedó con ${owners} owners (esperado 1)`)
    console.log(`owners tras la concurrencia: ${owners} · sesiones bloqueadas: ${blocked}`)
  } finally {
    await runSql(cleanup)
  }

  if (failures.length) {
    console.error('✗ concurrencia del último owner:\n- ' + failures.join('\n- '))
    process.exit(1)
  }
  console.log('✓ concurrencia del último owner: dos transacciones simultáneas no dejan la banda sin owner')
}

main().catch((error) => {
  console.error('✗', error.message)
  process.exit(1)
})
