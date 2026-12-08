-- Pruebas de prevent_last_owner_change y el borrado de bandas (FUNC-2).
-- Solo para bases LOCALES o de staging: crea usuarios ficticios y hace ROLLBACK al final.
-- Uso: node apps/web/scripts/run-rls-tests.mjs

begin;

-- Fixture: banda A (owner + admin + editor), banda B (un owner), banda C (para borrar como postgres).
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000a1', 'owner-a@example.test'),
  ('00000000-0000-4000-8000-0000000000a2', 'admin-a@example.test'),
  ('00000000-0000-4000-8000-0000000000a3', 'editor-a@example.test'),
  ('00000000-0000-4000-8000-0000000000b1', 'owner-b@example.test'),
  ('00000000-0000-4000-8000-0000000000c1', 'owner-c@example.test');

insert into public.bands (id, slug, name, status, created_by) values
  ('00000000-0000-4000-8000-00000000aaaa', 'rls-banda-a', 'RLS Banda A', 'published', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-00000000bbbb', 'rls-banda-b', 'RLS Banda B', 'published', '00000000-0000-4000-8000-0000000000b1'),
  ('00000000-0000-4000-8000-00000000cccc', 'rls-banda-c', 'RLS Banda C', 'draft', '00000000-0000-4000-8000-0000000000c1');

insert into public.band_memberships (band_id, user_id, role) values
  ('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-0000000000a1', 'owner'),
  ('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-0000000000a2', 'admin'),
  ('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-0000000000a3', 'editor'),
  ('00000000-0000-4000-8000-00000000bbbb', '00000000-0000-4000-8000-0000000000b1', 'owner'),
  ('00000000-0000-4000-8000-00000000cccc', '00000000-0000-4000-8000-0000000000c1', 'owner');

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

-- 1. Admin de A no puede quitar al ultimo owner.
-- Desde SEC-3b la RLS ya ni le muestra la fila owner al admin (0 filas); si la viera, el trigger la protege.
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    delete from public.band_memberships
    where band_id = '00000000-0000-4000-8000-00000000aaaa' and user_id = '00000000-0000-4000-8000-0000000000a1';
    get diagnostics affected = row_count;
    if affected <> 0 then raise exception 'FALLO 1: se quito al ultimo owner'; end if;
    raise notice 'ok 1: quitar al ultimo owner no afecta filas';
  exception when raise_exception then
    if sqlerrm not like '%band must keep at least one owner%' then raise; end if;
    raise notice 'ok 1: quitar al ultimo owner falla';
  end;
  reset role;
end;
$$;

-- 2. El owner no puede degradarse a si mismo siendo el ultimo owner.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a1');
  begin
    update public.band_memberships set role = 'admin'
    where band_id = '00000000-0000-4000-8000-00000000aaaa' and user_id = '00000000-0000-4000-8000-0000000000a1';
    raise exception 'FALLO 2: se degrado al ultimo owner';
  exception when raise_exception then
    if sqlerrm not like '%band must keep at least one owner%' then raise; end if;
    raise notice 'ok 2: degradar al ultimo owner falla';
  end;
  reset role;
end;
$$;

-- 3. Ni siquiera postgres (sin RLS) puede quitar al ultimo owner de una banda existente.
do $$
begin
  begin
    delete from public.band_memberships
    where band_id = '00000000-0000-4000-8000-00000000bbbb' and user_id = '00000000-0000-4000-8000-0000000000b1';
    raise exception 'FALLO 3: postgres quito al ultimo owner de B';
  exception when raise_exception then
    if sqlerrm not like '%band must keep at least one owner%' then raise; end if;
    raise notice 'ok 3: el trigger protege tambien fuera de la RLS';
  end;
end;
$$;

-- 4. Con dos owners, se puede quitar uno (el trigger no es demasiado estricto).
do $$
declare affected int;
begin
  insert into public.band_memberships (band_id, user_id, role)
  values ('00000000-0000-4000-8000-00000000bbbb', '00000000-0000-4000-8000-0000000000c1', 'owner');
  delete from public.band_memberships
  where band_id = '00000000-0000-4000-8000-00000000bbbb' and user_id = '00000000-0000-4000-8000-0000000000c1';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'FALLO 4: no se pudo quitar un owner no unico'; end if;
  raise notice 'ok 4: quitar un owner que no es el ultimo funciona';
end;
$$;

-- 5. Desde SEC-3 (R-1) nadie con rol authenticated borra bandas por la API: solo service_role.
-- (La app no tiene ruta de borrado; sin esto, quien escalara a owner podia borrar la banda.)
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a1');
  begin
    delete from public.bands where id = '00000000-0000-4000-8000-00000000aaaa';
    raise exception 'FALLO 5: el owner borro la banda por la API';
  exception when insufficient_privilege then
    raise notice 'ok 5: borrar bandas por la API esta denegado';
  end;
  reset role;
end;
$$;

-- 5b. Borrado administrativo de una banda con varios miembros: la cascada elimina todas las membresias.
do $$
declare remaining int;
begin
  delete from public.bands where id = '00000000-0000-4000-8000-00000000aaaa';
  select count(*) into remaining from public.band_memberships where band_id = '00000000-0000-4000-8000-00000000aaaa';
  if remaining <> 0 then raise exception 'FALLO 5b: quedaron % membresias', remaining; end if;
  raise notice 'ok 5b: borrar una banda con owner deja 0 membresias';
end;
$$;

-- 6. Borrado administrativo (postgres / service_role) de una banda con un unico owner.
do $$
declare remaining int;
begin
  delete from public.bands where id = '00000000-0000-4000-8000-00000000cccc';
  select count(*) into remaining from public.band_memberships where band_id = '00000000-0000-4000-8000-00000000cccc';
  if remaining <> 0 then raise exception 'FALLO 6: quedaron % membresias de C', remaining; end if;
  raise notice 'ok 6: borrado administrativo de banda con owner funciona';
end;
$$;

-- 7. Un editor no puede borrar la banda.
do $$
declare affected int;
begin
  insert into public.band_memberships (band_id, user_id, role)
  values ('00000000-0000-4000-8000-00000000bbbb', '00000000-0000-4000-8000-0000000000a3', 'editor');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a3');
  begin
    delete from public.bands where id = '00000000-0000-4000-8000-00000000bbbb';
    get diagnostics affected = row_count;
    if affected <> 0 then raise exception 'FALLO 7: un editor borro la banda B'; end if;
  exception when insufficient_privilege then
    null;
  end;
  reset role;
  if not exists (
    select 1 from public.band_memberships
    where band_id = '00000000-0000-4000-8000-00000000bbbb' and role = 'owner'
  ) then
    raise exception 'FALLO 7: la banda B perdio su owner';
  end if;
  raise notice 'ok 7: editor no borra la banda y B conserva su owner';
end;
$$;

-- 8. La funcion de trigger no es invocable por los roles de la API.
do $$
begin
  if has_function_privilege('anon', 'public.prevent_last_owner_change()', 'execute')
     or has_function_privilege('authenticated', 'public.prevent_last_owner_change()', 'execute') then
    raise exception 'FALLO 8: anon/authenticated pueden ejecutar prevent_last_owner_change';
  end if;
  raise notice 'ok 8: prevent_last_owner_change sin EXECUTE para anon/authenticated';
end;
$$;

rollback;
