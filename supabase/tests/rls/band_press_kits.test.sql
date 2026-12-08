-- Pruebas RLS de public.band_press_kits (SEC-4).
-- Solo para bases LOCALES o de staging: crea usuarios ficticios y hace ROLLBACK al final.
-- Uso: npm run test:rls   (ver apps/web/scripts/run-rls-tests.mjs)

begin;

-- Fixture: dos bandas y cuatro usuarios ficticios.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000a1', 'owner-a@example.test'),
  ('00000000-0000-4000-8000-0000000000a2', 'editor-a@example.test'),
  ('00000000-0000-4000-8000-0000000000a3', 'viewer-a@example.test'),
  ('00000000-0000-4000-8000-0000000000b1', 'owner-b@example.test');

insert into public.bands (id, slug, name, status, created_by) values
  ('00000000-0000-4000-8000-00000000aaaa', 'rls-banda-a', 'RLS Banda A', 'published', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-00000000bbbb', 'rls-banda-b', 'RLS Banda B', 'published', '00000000-0000-4000-8000-0000000000b1');

insert into public.band_memberships (band_id, user_id, role) values
  ('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-0000000000a1', 'owner'),
  ('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-0000000000a2', 'editor'),
  ('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-0000000000a3', 'viewer'),
  ('00000000-0000-4000-8000-00000000bbbb', '00000000-0000-4000-8000-0000000000b1', 'owner');

insert into public.band_press_kits (band_id, contact_phone, updated_by) values
  ('00000000-0000-4000-8000-00000000bbbb', 'privado-b', '00000000-0000-4000-8000-0000000000b1');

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

-- 1. Anonimo: sin privilegios sobre la tabla.
do $$
begin
  perform pg_temp.act_as(null);
  begin
    perform 1 from public.band_press_kits;
    raise exception 'FALLO 1: anon pudo leer band_press_kits';
  exception when insufficient_privilege then
    raise notice 'ok 1: anon no puede leer';
  end;
  reset role;
end;
$$;

-- 2. Editor de A crea el kit de A.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  insert into public.band_press_kits (band_id, short_pitch, contact_phone, updated_by)
  values ('00000000-0000-4000-8000-00000000aaaa', 'pitch A', 'privado-a', '00000000-0000-4000-8000-0000000000a2');
  raise notice 'ok 2: editor de A crea el kit de A';
  reset role;
end;
$$;

-- 3. Editor de A no ve el kit de B (aislamiento entre bandas).
do $$
declare visible int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  select count(*) into visible from public.band_press_kits;
  if visible <> 1 then raise exception 'FALLO 3: editor de A ve % filas (esperado 1)', visible; end if;
  select count(*) into visible from public.band_press_kits where band_id = '00000000-0000-4000-8000-00000000bbbb';
  if visible <> 0 then raise exception 'FALLO 3: editor de A ve el kit de B'; end if;
  raise notice 'ok 3: editor de A solo ve su banda';
  reset role;
end;
$$;

-- 4. Editor de A no puede crear ni modificar el kit de B.
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    insert into public.band_press_kits (band_id, updated_by)
    values ('00000000-0000-4000-8000-00000000bbbb', '00000000-0000-4000-8000-0000000000a2')
    on conflict (band_id) do update set contact_phone = 'pisado';
    raise exception 'FALLO 4: editor de A escribio el kit de B';
  exception when insufficient_privilege then
    raise notice 'ok 4a: upsert sobre B denegado';
  end;
  update public.band_press_kits set contact_phone = 'pisado'
  where band_id = '00000000-0000-4000-8000-00000000bbbb';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'FALLO 4b: update sobre B afecto % filas', affected; end if;
  raise notice 'ok 4b: update sobre B no afecta filas';
  reset role;
end;
$$;

-- 5. Editor de A no puede mover su kit a la banda B.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    update public.band_press_kits
    set band_id = '00000000-0000-4000-8000-00000000bbbb'
    where band_id = '00000000-0000-4000-8000-00000000aaaa';
    raise exception 'FALLO 5: el kit de A se movio a B';
  exception when insufficient_privilege or unique_violation then
    raise notice 'ok 5: no se puede reasignar band_id';
  end;
  reset role;
end;
$$;

-- 5b. Ni siendo editor de ambas bandas se puede mover un kit (band_id inmutable).
do $$
begin
  insert into public.band_memberships (band_id, user_id, role)
  values ('00000000-0000-4000-8000-00000000bbbb', '00000000-0000-4000-8000-0000000000a2', 'editor');
  delete from public.band_press_kits where band_id = '00000000-0000-4000-8000-00000000bbbb';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    update public.band_press_kits
    set band_id = '00000000-0000-4000-8000-00000000bbbb'
    where band_id = '00000000-0000-4000-8000-00000000aaaa';
    raise exception 'FALLO 5b: el kit se movio entre bandas del mismo editor';
  exception when insufficient_privilege then
    raise notice 'ok 5b: band_id inmutable';
  end;
  reset role;
  delete from public.band_memberships
  where band_id = '00000000-0000-4000-8000-00000000bbbb' and user_id = '00000000-0000-4000-8000-0000000000a2';
  insert into public.band_press_kits (band_id, contact_phone, updated_by)
  values ('00000000-0000-4000-8000-00000000bbbb', 'privado-b', '00000000-0000-4000-8000-0000000000b1');
end;
$$;

-- 5c. Las fechas no las controla el cliente.
do $$
declare created timestamptz;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  update public.band_press_kits set created_at = '2000-01-01', short_pitch = 'pitch A2'
  where band_id = '00000000-0000-4000-8000-00000000aaaa';
  reset role;
  select created_at into created from public.band_press_kits where band_id = '00000000-0000-4000-8000-00000000aaaa';
  if created < now() - interval '1 hour' then raise exception 'FALLO 5c: created_at manipulado'; end if;
  raise notice 'ok 5c: created_at protegido';
end;
$$;

-- 6. updated_by no se puede falsificar.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    update public.band_press_kits set updated_by = '00000000-0000-4000-8000-0000000000a1'
    where band_id = '00000000-0000-4000-8000-00000000aaaa';
    raise exception 'FALLO 6: updated_by falsificado';
  exception when insufficient_privilege then
    raise notice 'ok 6: updated_by debe ser el usuario actual';
  end;
  reset role;
end;
$$;

-- 7. Viewer de A no lee ni escribe.
do $$
declare visible int; affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a3');
  select count(*) into visible from public.band_press_kits;
  if visible <> 0 then raise exception 'FALLO 7: viewer ve % filas', visible; end if;
  update public.band_press_kits set short_pitch = 'x' where band_id = '00000000-0000-4000-8000-00000000aaaa';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'FALLO 7: viewer actualizo'; end if;
  raise notice 'ok 7: viewer sin acceso';
  reset role;
end;
$$;

-- 8. Nadie con rol authenticated puede borrar (solo cascada).
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a1');
  begin
    delete from public.band_press_kits where band_id = '00000000-0000-4000-8000-00000000aaaa';
    raise exception 'FALLO 8: owner pudo borrar';
  exception when insufficient_privilege then
    raise notice 'ok 8: delete denegado';
  end;
  reset role;
end;
$$;

-- 9. Owner de A lee el kit de A; el de B sigue intacto.
do $$
declare phone text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a1');
  select contact_phone into phone from public.band_press_kits where band_id = '00000000-0000-4000-8000-00000000aaaa';
  if phone is distinct from 'privado-a' then raise exception 'FALLO 9: owner no lee su kit'; end if;
  reset role;
  select contact_phone into phone from public.band_press_kits where band_id = '00000000-0000-4000-8000-00000000bbbb';
  if phone is distinct from 'privado-b' then raise exception 'FALLO 9: el kit de B fue modificado'; end if;
  raise notice 'ok 9: owner lee su kit y B no cambio';
end;
$$;

-- 10. Restricciones de datos.
do $$
begin
  begin
    insert into public.band_press_kits (band_id, key_links) values ('00000000-0000-4000-8000-00000000aaaa', '{}'::jsonb)
    on conflict (band_id) do update set key_links = excluded.key_links;
    raise exception 'FALLO 10: key_links acepto un objeto';
  exception when check_violation then
    raise notice 'ok 10: key_links debe ser un array';
  end;
end;
$$;

-- 11. La FK borra el kit en cascada con la banda.
-- (El borrado real de bandas hoy lo bloquea prevent_last_owner_change: ver FUNC-2.)
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.band_press_kits'::regclass and contype = 'f' and confdeltype = 'c'
  ) then
    raise exception 'FALLO 11: band_press_kits.band_id no es on delete cascade';
  end if;
  raise notice 'ok 11: FK con on delete cascade';
end;
$$;

rollback;
