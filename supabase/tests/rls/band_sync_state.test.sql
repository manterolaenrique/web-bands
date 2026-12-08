-- Pruebas del estado de sincronizacion de identidad (SEC-2a, 20261208120000_band_sync_state.sql).
-- Solo para bases LOCALES o de staging: crea usuarios ficticios y hace ROLLBACK al final.
-- Uso: node apps/web/scripts/run-rls-tests.mjs

begin;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000d1', 'owner-sync@example.test'),
  ('00000000-0000-4000-8000-0000000000d2', 'editor-sync@example.test'),
  ('00000000-0000-4000-8000-0000000000d3', 'viewer-sync@example.test'),
  ('00000000-0000-4000-8000-0000000000d4', 'outsider-sync@example.test');

insert into public.bands (id, slug, name, status, created_by) values
  ('00000000-0000-4000-8000-00000000dd01', 'sync-banda', 'Sync Banda', 'draft', '00000000-0000-4000-8000-0000000000d1'),
  ('00000000-0000-4000-8000-00000000dd02', 'sync-otra', 'Sync Otra', 'draft', '00000000-0000-4000-8000-0000000000d4');

insert into public.band_memberships (band_id, user_id, role) values
  ('00000000-0000-4000-8000-00000000dd01', '00000000-0000-4000-8000-0000000000d1', 'owner'),
  ('00000000-0000-4000-8000-00000000dd01', '00000000-0000-4000-8000-0000000000d2', 'editor'),
  ('00000000-0000-4000-8000-00000000dd01', '00000000-0000-4000-8000-0000000000d3', 'viewer'),
  ('00000000-0000-4000-8000-00000000dd02', '00000000-0000-4000-8000-0000000000d4', 'owner');

create or replace function pg_temp.act_as(user_id uuid) returns void language plpgsql as $$
begin
  if user_id is null then
    perform set_config('role', 'anon', true);
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  else
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  end if;
end;
$$;

-- 1. El usuario no puede escribir las columnas de sincronizacion directamente.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000d2');
  begin
    update public.bands set sanity_sync_pending = false where id = '00000000-0000-4000-8000-00000000dd01';
    raise exception 'FALLO 1a: el editor cambio sanity_sync_pending';
  exception when insufficient_privilege then
    raise notice 'ok 1a: editor no puede tocar sanity_sync_pending';
  end;
  begin
    update public.bands set sanity_sync_version = 99 where id = '00000000-0000-4000-8000-00000000dd01';
    raise exception 'FALLO 1b: el editor cambio sanity_sync_version';
  exception when insufficient_privilege then
    raise notice 'ok 1b: editor no puede tocar sanity_sync_version';
  end;
  reset role;
end;
$$;

-- 2. El owner reserva la identidad: version 1 y pendiente.
do $$
declare v integer; pending boolean;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000d1');
  v := public.band_begin_identity_sync('00000000-0000-4000-8000-00000000dd01', 'Sync Banda 2', 'sync-banda-2', 'published', now());
  reset role;
  select sanity_sync_pending into pending from public.bands where id = '00000000-0000-4000-8000-00000000dd01';
  if v <> 1 or pending is not true then
    raise exception 'FALLO 2: version % pending % (esperado 1 y true)', v, pending;
  end if;
  raise notice 'ok 2: owner reserva identidad con version 1 y pendiente';
end;
$$;

-- 3. Un editor de la misma banda reserva otra version: la version sube (no se reutiliza).
do $$
declare v integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000d2');
  v := public.band_begin_identity_sync('00000000-0000-4000-8000-00000000dd01', 'Sync Banda 3', 'sync-banda-3', 'published', now());
  reset role;
  if v <> 2 then raise exception 'FALLO 3: version % (esperado 2)', v; end if;
  raise notice 'ok 3: la version incrementa con cada reserva';
end;
$$;

-- 4. Viewer no puede reservar identidad.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000d3');
  begin
    perform public.band_begin_identity_sync('00000000-0000-4000-8000-00000000dd01', 'X', 'x-viewer', 'draft', now());
    raise exception 'FALLO 4: el viewer reservo identidad';
  exception when insufficient_privilege then
    raise notice 'ok 4: viewer no puede reservar identidad';
  end;
  reset role;
end;
$$;

-- 5. Usuario de otra banda no puede reservar identidad de esta banda.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000d4');
  begin
    perform public.band_begin_identity_sync('00000000-0000-4000-8000-00000000dd01', 'X', 'x-ajena', 'draft', now());
    raise exception 'FALLO 5: un externo reservo identidad ajena';
  exception when insufficient_privilege then
    raise notice 'ok 5: externo no puede reservar identidad ajena';
  end;
  reset role;
end;
$$;

-- 6. Slug ya usado por otra banda: conflicto unico, sin cambios en la fila.
do $$
declare before_version integer; after_version integer;
begin
  select sanity_sync_version into before_version from public.bands where id = '00000000-0000-4000-8000-00000000dd01';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000d1');
  begin
    perform public.band_begin_identity_sync('00000000-0000-4000-8000-00000000dd01', 'Choque', 'sync-otra', 'draft', now());
    raise exception 'FALLO 6: se acepto un slug ya usado';
  exception when unique_violation then
    null;
  end;
  reset role;
  select sanity_sync_version into after_version from public.bands where id = '00000000-0000-4000-8000-00000000dd01';
  if after_version <> before_version then raise exception 'FALLO 6: la version cambio tras el conflicto'; end if;
  raise notice 'ok 6: slug duplicado rechazado sin cambiar la version';
end;
$$;

-- 7. Anonimo no puede ejecutar la funcion.
do $$
begin
  perform pg_temp.act_as(null);
  begin
    perform public.band_begin_identity_sync('00000000-0000-4000-8000-00000000dd01', 'X', 'x-anon', 'draft', now());
    raise exception 'FALLO 7: anon ejecuto la funcion';
  exception when insufficient_privilege then
    raise notice 'ok 7: anon sin permiso de ejecucion';
  end;
  reset role;
end;
$$;

rollback;
