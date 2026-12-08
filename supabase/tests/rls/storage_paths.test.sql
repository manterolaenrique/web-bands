-- Pruebas de las guardas de rutas de Storage (SEC-1, 20261208100000_storage_paths_guard.sql).
-- Solo para bases LOCALES o de staging: crea usuarios ficticios y hace ROLLBACK al final.
-- Uso: node apps/web/scripts/run-rls-tests.mjs (desde la raiz del repo).

begin;

-- Fixture: dos bandas y tres usuarios ficticios.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000a1', 'owner-a@example.test'),
  ('00000000-0000-4000-8000-0000000000a2', 'editor-a@example.test'),
  ('00000000-0000-4000-8000-0000000000b1', 'owner-b@example.test');

insert into public.bands (id, slug, name, status, created_by) values
  ('00000000-0000-4000-8000-00000000aaaa', 'sp-banda-a', 'SP Banda A', 'published', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-00000000bbbb', 'sp-banda-b', 'SP Banda B', 'published', '00000000-0000-4000-8000-0000000000b1');

insert into public.band_memberships (band_id, user_id, role) values
  ('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-0000000000a1', 'owner'),
  ('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-0000000000a2', 'editor'),
  ('00000000-0000-4000-8000-00000000bbbb', '00000000-0000-4000-8000-0000000000b1', 'owner');

-- Demo y activo de prensa de la banda B (objetos que A no debe tocar).
insert into public.band_audio_tracks (id, band_id, title, storage_path, original_file_name, mime_type, file_size_bytes, track_type, uploaded_by)
values (
  '00000000-0000-4000-8000-0000000000d1',
  '00000000-0000-4000-8000-00000000bbbb',
  'Demo B',
  '00000000-0000-4000-8000-00000000bbbb/00000000-0000-4000-8000-0000000000d1/demo-b.mp3',
  'demo-b.mp3',
  'audio/mpeg',
  100,
  'demo',
  '00000000-0000-4000-8000-0000000000b1'
);

insert into public.band_private_assets (id, band_id, kind, label, storage_path, original_file_name, mime_type, file_size_bytes, uploaded_by)
values (
  '00000000-0000-4000-8000-0000000000e1',
  '00000000-0000-4000-8000-00000000bbbb',
  'logo',
  'Logo B',
  '00000000-0000-4000-8000-00000000bbbb/00000000-0000-4000-8000-0000000000e1/logo-b.png',
  'logo-b.png',
  'image/png',
  100,
  '00000000-0000-4000-8000-0000000000b1'
);

-- Playlist propia de la banda A, sin portada.
insert into public.band_audio_playlists (id, band_id, title, created_by)
values (
  '00000000-0000-4000-8000-0000000000f1',
  '00000000-0000-4000-8000-00000000aaaa',
  'Playlist A',
  '00000000-0000-4000-8000-0000000000a1'
);

create or replace function pg_temp.act_as(user_id uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
end;
$$;

-- 1. Forma canonica: la funcion acepta rutas de la propia banda y rechaza el resto.
do $$
begin
  if not public.band_storage_path_matches('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-00000000aaaa/t1/demo.mp3', 'demo') then
    raise exception 'FALLO 1: ruta canonica rechazada';
  end if;
  if public.band_storage_path_matches('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-00000000bbbb/t1/demo.mp3', 'demo') then
    raise exception 'FALLO 1: ruta de otra banda aceptada';
  end if;
  if public.band_storage_path_matches('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-00000000aaaa/t1/../../x.mp3', 'demo') then
    raise exception 'FALLO 1: traversal aceptado';
  end if;
  if public.band_storage_path_matches('00000000-0000-4000-8000-00000000aaaa', '/00000000-0000-4000-8000-00000000aaaa/t1/demo.mp3', 'demo') then
    raise exception 'FALLO 1: ruta absoluta aceptada';
  end if;
  raise notice 'ok 1: forma canonica por banda';
end;
$$;

-- 2. Editor de A inserta un demo propio con ruta canonica.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  insert into public.band_audio_tracks (id, band_id, title, storage_path, original_file_name, mime_type, file_size_bytes, track_type, uploaded_by)
  values (
    '00000000-0000-4000-8000-0000000000a5',
    '00000000-0000-4000-8000-00000000aaaa',
    'Demo A',
    '00000000-0000-4000-8000-00000000aaaa/00000000-0000-4000-8000-0000000000a5/demo-a.mp3',
    'demo-a.mp3',
    'audio/mpeg',
    100,
    'demo',
    '00000000-0000-4000-8000-0000000000a2'
  );
  raise notice 'ok 2: demo propio con ruta canonica';
  reset role;
end;
$$;

-- 3-8. Insercion de demos con rutas no permitidas: todas deben fallar con check_violation.
do $$
declare
  bad_path text;
  bad_paths text[] := array[
    '00000000-0000-4000-8000-00000000bbbb/00000000-0000-4000-8000-0000000000d2/otro.mp3', -- banda B
    '00000000-0000-4000-8000-00000000aaaa/x/../../00000000-0000-4000-8000-00000000bbbb/y.mp3', -- traversal
    '00000000-0000-4000-8000-00000000aaaa/%2e%2e/00000000-0000-4000-8000-00000000bbbb/y.mp3', -- %2e%2e
    '00000000-0000-4000-8000-00000000aaaa\x\y.mp3', -- backslash
    '/00000000-0000-4000-8000-00000000aaaa/x/y.mp3', -- absoluta
    '00000000-0000-4000-8000-00000000aaaa/x//y.mp3' -- doble barra
  ];
  n int := 0;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  foreach bad_path in array bad_paths loop
    n := n + 1;
    begin
      insert into public.band_audio_tracks (band_id, title, storage_path, original_file_name, mime_type, file_size_bytes, track_type, uploaded_by)
      values ('00000000-0000-4000-8000-00000000aaaa', 'Malo', bad_path, 'x.mp3', 'audio/mpeg', 100, 'demo', '00000000-0000-4000-8000-0000000000a2');
      raise exception 'FALLO 3.%: insercion con ruta no permitida acepto %', n, bad_path;
    exception when check_violation then
      null;
    end;
  end loop;
  reset role;
  raise notice 'ok 3: rutas no permitidas rechazadas en INSERT (%)', n;
end;
$$;

-- 4. Insercion de demo con bucket de otra funcion: rechazada.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    insert into public.band_audio_tracks (band_id, title, storage_bucket, storage_path, original_file_name, mime_type, file_size_bytes, track_type, uploaded_by)
    values ('00000000-0000-4000-8000-00000000aaaa', 'Malo', 'band-press-assets',
            '00000000-0000-4000-8000-00000000aaaa/00000000-0000-4000-8000-0000000000a6/x.mp3',
            'x.mp3', 'audio/mpeg', 100, 'demo', '00000000-0000-4000-8000-0000000000a2');
    raise exception 'FALLO 4: bucket no permitido aceptado';
  exception when check_violation then
    raise notice 'ok 4: bucket incorrecto rechazado';
  end;
  reset role;
end;
$$;

-- 5. Editor de A no puede cambiar la ruta de su demo (ni hacia B).
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    update public.band_audio_tracks
    set storage_path = '00000000-0000-4000-8000-00000000bbbb/00000000-0000-4000-8000-0000000000d1/demo-b.mp3'
    where id = '00000000-0000-4000-8000-0000000000a5';
    raise exception 'FALLO 5: la ruta del demo de A se cambio a una de B';
  exception when check_violation then
    raise notice 'ok 5: ruta de demo inmutable';
  end;
  reset role;
end;
$$;

-- 6. Editor de A no ve ni modifica el demo de B (RLS: 0 filas afectadas).
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  update public.band_audio_tracks set storage_path = storage_path
  where id = '00000000-0000-4000-8000-0000000000d1';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'FALLO 6: editor de A modifico el demo de B'; end if;
  reset role;
  raise notice 'ok 6: demo de B intocable desde A';
end;
$$;

-- 7. Editor de A no puede mover su demo a la banda B.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    update public.band_audio_tracks set band_id = '00000000-0000-4000-8000-00000000bbbb'
    where id = '00000000-0000-4000-8000-0000000000a5';
    raise exception 'FALLO 7: el demo de A se movio a B';
  exception when insufficient_privilege or check_violation then
    raise notice 'ok 7: band_id de demo inmutable';
  end;
  reset role;
end;
$$;

-- 8. Cambios de titulo siguen permitidos (flujo normal de edicion).
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  update public.band_audio_tracks set title = 'Demo A editado'
  where id = '00000000-0000-4000-8000-0000000000a5';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'FALLO 8: la edicion normal de un demo fue bloqueada'; end if;
  reset role;
  raise notice 'ok 8: edicion de metadatos permitida';
end;
$$;

-- 9. Activos de prensa: A no puede registrar un activo con ruta de B.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    insert into public.band_private_assets (band_id, kind, label, storage_path, original_file_name, mime_type, file_size_bytes, uploaded_by)
    values ('00000000-0000-4000-8000-00000000aaaa', 'logo', 'Logo robado',
            '00000000-0000-4000-8000-00000000bbbb/00000000-0000-4000-8000-0000000000e1/logo-b.png',
            'logo-b.png', 'image/png', 100, '00000000-0000-4000-8000-0000000000a2');
    raise exception 'FALLO 9: activo de prensa con ruta de B aceptado';
  exception when check_violation then
    raise notice 'ok 9: activo con ruta de otra banda rechazado';
  end;
  reset role;
end;
$$;

-- 10. Activos de prensa: A puede registrar uno propio con ruta canonica.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  insert into public.band_private_assets (band_id, kind, label, storage_path, original_file_name, mime_type, file_size_bytes, uploaded_by)
  values ('00000000-0000-4000-8000-00000000aaaa', 'logo', 'Logo A',
          '00000000-0000-4000-8000-00000000aaaa/00000000-0000-4000-8000-0000000000e2/logo-a.png',
          'logo-a.png', 'image/png', 100, '00000000-0000-4000-8000-0000000000a2');
  raise notice 'ok 10: activo propio con ruta canonica';
  reset role;
end;
$$;

-- 11. Portada de playlist: A no puede apuntarla a un objeto de B.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    update public.band_audio_playlists
    set cover_storage_bucket = 'band-demos',
        cover_storage_path = '00000000-0000-4000-8000-00000000bbbb/playlists/00000000-0000-4000-8000-0000000000f1/cover.png'
    where id = '00000000-0000-4000-8000-0000000000f1';
    raise exception 'FALLO 11: portada con ruta de B aceptada';
  exception when check_violation then
    raise notice 'ok 11: portada con ruta de otra banda rechazada';
  end;
  reset role;
end;
$$;

-- 12. Portada de playlist con ruta canonica de la propia banda: permitida.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  update public.band_audio_playlists
  set cover_storage_bucket = 'band-demos',
      cover_storage_path = '00000000-0000-4000-8000-00000000aaaa/playlists/00000000-0000-4000-8000-0000000000f1/cover-1a2b3c4d.png'
  where id = '00000000-0000-4000-8000-0000000000f1';
  raise notice 'ok 12: portada canonica de la propia banda';
  reset role;
end;
$$;

rollback;
