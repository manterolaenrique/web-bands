-- Pruebas de SEC-3a/b/c (20261207150000_band_ownership_hardening.sql).
-- Solo para bases LOCALES o de staging: crea usuarios ficticios y hace ROLLBACK al final.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000003a1', 'own-owner@example.test'),
  ('00000000-0000-4000-8000-0000000003a2', 'own-admin@example.test'),
  ('00000000-0000-4000-8000-0000000003a3', 'own-editor@example.test'),
  ('00000000-0000-4000-8000-0000000003a4', 'own-viewer@example.test'),
  ('00000000-0000-4000-8000-0000000003a5', 'own-creator@example.test'),
  ('00000000-0000-4000-8000-0000000003a6', 'own-nuevo@example.test');

-- Banda A creada por a5, que despues fue expulsado.
insert into public.bands (id, slug, name, status, created_by) values
  ('00000000-0000-4000-8000-000000003aaa', 'own-banda-a', 'Own Banda A', 'published', '00000000-0000-4000-8000-0000000003a5'),
  ('00000000-0000-4000-8000-000000003bbb', 'own-banda-b', 'Own Banda B', 'published', '00000000-0000-4000-8000-0000000003a1');

insert into public.band_memberships (band_id, user_id, role) values
  ('00000000-0000-4000-8000-000000003aaa', '00000000-0000-4000-8000-0000000003a1', 'owner'),
  ('00000000-0000-4000-8000-000000003aaa', '00000000-0000-4000-8000-0000000003a2', 'admin'),
  ('00000000-0000-4000-8000-000000003aaa', '00000000-0000-4000-8000-0000000003a3', 'editor'),
  ('00000000-0000-4000-8000-000000003aaa', '00000000-0000-4000-8000-0000000003a4', 'viewer'),
  ('00000000-0000-4000-8000-000000003bbb', '00000000-0000-4000-8000-0000000003a1', 'owner');

create or replace function pg_temp.act_as(user_id uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
end;
$$;

-- 1. sanity_document_id siempre es 'banda-<id>' (trigger), aun escrito por un rol privilegiado.
do $$
declare doc text;
begin
  select sanity_document_id into doc from public.bands where id = '00000000-0000-4000-8000-000000003aaa';
  if doc is distinct from 'banda-00000000-0000-4000-8000-000000003aaa' then
    raise exception 'FALLO 1: insert no normalizo sanity_document_id';
  end if;
  update public.bands set sanity_document_id = 'banda-00000000-0000-4000-8000-000000003bbb'
  where id = '00000000-0000-4000-8000-000000003aaa';
  select sanity_document_id into doc from public.bands where id = '00000000-0000-4000-8000-000000003aaa';
  if doc is distinct from 'banda-00000000-0000-4000-8000-000000003aaa' then
    raise exception 'FALLO 1: update apunto a otro documento';
  end if;
  raise notice 'ok 1: sanity_document_id derivado del id';
end;
$$;

-- 2. Un editor no puede escribir sanity_document_id ni created_by (permisos por columna).
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a3');
  begin
    update public.bands set sanity_document_id = 'banda-x' where id = '00000000-0000-4000-8000-000000003aaa';
    raise exception 'FALLO 2a: editor escribio sanity_document_id';
  exception when insufficient_privilege then
    raise notice 'ok 2a: sanity_document_id no editable';
  end;
  begin
    update public.bands set created_by = '00000000-0000-4000-8000-0000000003a3' where id = '00000000-0000-4000-8000-000000003aaa';
    raise exception 'FALLO 2b: editor cambio created_by';
  exception when insufficient_privilege then
    raise notice 'ok 2b: created_by no editable';
  end;
  reset role;
end;
$$;

-- 3. El editor sigue pudiendo editar nombre, slug, estado y fecha.
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a3');
  update public.bands set name = 'Own Banda A2', slug = 'own-banda-a2', status = 'draft', updated_at = now()
  where id = '00000000-0000-4000-8000-000000003aaa';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'FALLO 3: el editor no pudo editar la banda (% filas)', affected; end if;
  raise notice 'ok 3: el editor edita los campos permitidos';
  reset role;
end;
$$;

-- 4. Un usuario no puede crear una banda eligiendo sanity_document_id.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a6');
  begin
    insert into public.bands (slug, name, status, created_by, sanity_document_id)
    values ('own-intrusa', 'Intrusa', 'draft', '00000000-0000-4000-8000-0000000003a6', 'banda-00000000-0000-4000-8000-000000003bbb');
    raise exception 'FALLO 4: insert con sanity_document_id permitido';
  exception when insufficient_privilege then
    raise notice 'ok 4: insert sin sanity_document_id';
  end;
  reset role;
end;
$$;

-- 5. Flujo de la app: crear banda y agregarse como owner (bootstrap) sigue funcionando.
do $$
declare new_band uuid := '00000000-0000-4000-8000-000000003ccc';
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a6');
  insert into public.bands (id, slug, name, status, created_by)
  values (new_band, 'own-nueva', 'Own Nueva', 'draft', '00000000-0000-4000-8000-0000000003a6');
  raise notice 'ok 5a: crear banda (sin id explicito la app usa el default)';
  reset role;
exception when insufficient_privilege then
  -- authenticated no tiene permiso sobre la columna id: se repite sin id, como la app.
  reset role;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a6');
  insert into public.bands (slug, name, status, created_by)
  values ('own-nueva', 'Own Nueva', 'draft', '00000000-0000-4000-8000-0000000003a6');
  reset role;
  raise notice 'ok 5a: crear banda sin id explicito';
end;
$$;

do $$
declare new_band uuid;
begin
  select id into new_band from public.bands where slug = 'own-nueva';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a6');
  insert into public.band_memberships (band_id, user_id, role)
  values (new_band, '00000000-0000-4000-8000-0000000003a6', 'owner');
  raise notice 'ok 5b: bootstrap del creador en una banda sin miembros';
  reset role;
end;
$$;

-- 6. SEC-3a: el creador expulsado no puede volver como owner (la banda ya tiene miembros).
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a5');
  begin
    insert into public.band_memberships (band_id, user_id, role)
    values ('00000000-0000-4000-8000-000000003aaa', '00000000-0000-4000-8000-0000000003a5', 'owner');
    raise exception 'FALLO 6: el creador expulsado se agrego como owner';
  exception when insufficient_privilege then
    raise notice 'ok 6: sin bootstrap en bandas con miembros';
  end;
  reset role;
end;
$$;

-- 7. SEC-3b: un admin no crea owners, no asciende a owner, no degrada ni quita owners.
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a2');
  begin
    insert into public.band_memberships (band_id, user_id, role)
    values ('00000000-0000-4000-8000-000000003aaa', '00000000-0000-4000-8000-0000000003a6', 'owner');
    raise exception 'FALLO 7a: admin agrego un owner';
  exception when insufficient_privilege then
    raise notice 'ok 7a: admin no agrega owners';
  end;
  begin
    update public.band_memberships set role = 'owner'
    where band_id = '00000000-0000-4000-8000-000000003aaa' and user_id = '00000000-0000-4000-8000-0000000003a2';
    raise exception 'FALLO 7b: admin se ascendio a owner';
  exception when insufficient_privilege then
    raise notice 'ok 7b: admin no asciende a owner';
  end;
  update public.band_memberships set role = 'viewer'
  where band_id = '00000000-0000-4000-8000-000000003aaa' and user_id = '00000000-0000-4000-8000-0000000003a1';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'FALLO 7c: admin degrado al owner'; end if;
  delete from public.band_memberships
  where band_id = '00000000-0000-4000-8000-000000003aaa' and user_id = '00000000-0000-4000-8000-0000000003a1';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'FALLO 7d: admin quito al owner'; end if;
  raise notice 'ok 7c: admin no toca filas owner';
  reset role;
end;
$$;

-- 8. Un admin sigue gestionando roles no owner (flujo legitimo).
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a2');
  update public.band_memberships set role = 'viewer'
  where band_id = '00000000-0000-4000-8000-000000003aaa' and user_id = '00000000-0000-4000-8000-0000000003a3';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'FALLO 8: admin no pudo cambiar un editor'; end if;
  raise notice 'ok 8: admin gestiona roles no owner';
  reset role;
end;
$$;

-- 9. Un owner puede asignar el rol owner.
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a1');
  update public.band_memberships set role = 'owner'
  where band_id = '00000000-0000-4000-8000-000000003aaa' and user_id = '00000000-0000-4000-8000-0000000003a2';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'FALLO 9: owner no pudo asignar owner'; end if;
  raise notice 'ok 9: owner asigna owner';
  reset role;
end;
$$;

-- 10. Invitaciones: un admin no invita como owner, pero si como editor.
do $$
begin
  update public.band_memberships set role = 'admin'
  where band_id = '00000000-0000-4000-8000-000000003aaa' and user_id = '00000000-0000-4000-8000-0000000003a2';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a2');
  begin
    insert into public.band_invites (band_id, email, role, created_by)
    values ('00000000-0000-4000-8000-000000003aaa', 'otra-cuenta@example.test', 'owner', '00000000-0000-4000-8000-0000000003a2');
    raise exception 'FALLO 10a: admin invito como owner';
  exception when insufficient_privilege then
    raise notice 'ok 10a: admin no invita owners';
  end;
  insert into public.band_invites (band_id, email, role, created_by)
  values ('00000000-0000-4000-8000-000000003aaa', 'otra-cuenta@example.test', 'editor', '00000000-0000-4000-8000-0000000003a2');
  begin
    update public.band_invites set role = 'owner'
    where band_id = '00000000-0000-4000-8000-000000003aaa' and email = 'otra-cuenta@example.test';
    raise exception 'FALLO 10b: admin convirtio una invitacion en owner';
  exception when insufficient_privilege then
    raise notice 'ok 10b: admin no sube invitaciones a owner';
  end;
  reset role;
end;
$$;

-- 11. R-2: una membresia no se puede mover de banda ni de usuario (ni con privilegios).
do $$
begin
  begin
    update public.band_memberships set band_id = '00000000-0000-4000-8000-000000003bbb'
    where band_id = '00000000-0000-4000-8000-000000003aaa' and user_id = '00000000-0000-4000-8000-0000000003a4';
    raise exception 'FALLO 11a: membresia movida de banda';
  exception when insufficient_privilege then
    raise notice 'ok 11a: band_id inmutable';
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a1');
  begin
    update public.band_memberships set user_id = '00000000-0000-4000-8000-0000000003a6'
    where band_id = '00000000-0000-4000-8000-000000003aaa' and user_id = '00000000-0000-4000-8000-0000000003a4';
    raise exception 'FALLO 11b: membresia reasignada a otro usuario';
  exception when insufficient_privilege then
    raise notice 'ok 11b: user_id inmutable';
  end;
  reset role;
end;
$$;

-- 12. R-1: un owner no borra bandas por la API.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000003a1');
  begin
    delete from public.bands where id = '00000000-0000-4000-8000-000000003bbb';
    raise exception 'FALLO 12: owner borro una banda por la API';
  exception when insufficient_privilege then
    raise notice 'ok 12: delete de bandas solo con service_role';
  end;
  reset role;
end;
$$;

rollback;
