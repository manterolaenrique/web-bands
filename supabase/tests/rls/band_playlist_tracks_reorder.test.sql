-- Pruebas RLS del reordenamiento de tracks de playlists (FUNC-1).
-- Solo para bases LOCALES o de staging: crea usuarios ficticios y hace ROLLBACK al final.
-- Uso: node apps/web/scripts/run-rls-tests.mjs

begin;

-- Fixture: dos bandas, cuatro usuarios, una playlist con dos tracks por banda.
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

insert into public.band_audio_tracks
  (id, band_id, title, storage_path, original_file_name, mime_type, file_size_bytes, track_type, uploaded_by)
values
  ('00000000-0000-4000-8000-0000000a0001', '00000000-0000-4000-8000-00000000aaaa', 'A1',
   '00000000-0000-4000-8000-00000000aaaa/00000000-0000-4000-8000-0000000a0001/a1.mp3', 'a1.mp3', 'audio/mpeg', 100, 'demo', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-0000000a0002', '00000000-0000-4000-8000-00000000aaaa', 'A2',
   '00000000-0000-4000-8000-00000000aaaa/00000000-0000-4000-8000-0000000a0002/a2.mp3', 'a2.mp3', 'audio/mpeg', 100, 'demo', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-0000000b0001', '00000000-0000-4000-8000-00000000bbbb', 'B1',
   '00000000-0000-4000-8000-00000000bbbb/00000000-0000-4000-8000-0000000b0001/b1.mp3', 'b1.mp3', 'audio/mpeg', 100, 'demo', '00000000-0000-4000-8000-0000000000b1'),
  ('00000000-0000-4000-8000-0000000b0002', '00000000-0000-4000-8000-00000000bbbb', 'B2',
   '00000000-0000-4000-8000-00000000bbbb/00000000-0000-4000-8000-0000000b0002/b2.mp3', 'b2.mp3', 'audio/mpeg', 100, 'demo', '00000000-0000-4000-8000-0000000000b1');

insert into public.band_audio_playlists (id, band_id, title, created_by) values
  ('00000000-0000-4000-8000-00000000a0a0', '00000000-0000-4000-8000-00000000aaaa', 'Playlist A', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-00000000a0a1', '00000000-0000-4000-8000-00000000aaaa', 'Playlist A2', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-00000000b0b0', '00000000-0000-4000-8000-00000000bbbb', 'Playlist B', '00000000-0000-4000-8000-0000000000b1');

insert into public.band_audio_playlist_tracks (playlist_id, track_id, sort_order) values
  ('00000000-0000-4000-8000-00000000a0a0', '00000000-0000-4000-8000-0000000a0001', 1),
  ('00000000-0000-4000-8000-00000000a0a0', '00000000-0000-4000-8000-0000000a0002', 2),
  ('00000000-0000-4000-8000-00000000b0b0', '00000000-0000-4000-8000-0000000b0001', 1),
  ('00000000-0000-4000-8000-00000000b0b0', '00000000-0000-4000-8000-0000000b0002', 2);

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

-- 1. Editor de A reordena la playlist de A (lo que hace el PATCH .../tracks/order).
do $$
declare affected int; total int := 0;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  update public.band_audio_playlist_tracks set sort_order = 1
  where playlist_id = '00000000-0000-4000-8000-00000000a0a0' and track_id = '00000000-0000-4000-8000-0000000a0002';
  get diagnostics affected = row_count; total := total + affected;
  update public.band_audio_playlist_tracks set sort_order = 2
  where playlist_id = '00000000-0000-4000-8000-00000000a0a0' and track_id = '00000000-0000-4000-8000-0000000a0001';
  get diagnostics affected = row_count; total := total + affected;
  if total <> 2 then raise exception 'FALLO 1: el editor reordeno % filas (esperado 2)', total; end if;
  raise notice 'ok 1: editor de A reordena su playlist';
  reset role;
end;
$$;

-- 2. El nuevo orden persiste.
do $$
declare first_track uuid;
begin
  select track_id into first_track from public.band_audio_playlist_tracks
  where playlist_id = '00000000-0000-4000-8000-00000000a0a0'
  order by sort_order asc limit 1;
  if first_track is distinct from '00000000-0000-4000-8000-0000000a0002' then
    raise exception 'FALLO 2: el orden no persistio (primero %)', first_track;
  end if;
  raise notice 'ok 2: el orden persiste';
end;
$$;

-- 3. Owner de A tambien puede reordenar.
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a1');
  update public.band_audio_playlist_tracks set sort_order = 5
  where playlist_id = '00000000-0000-4000-8000-00000000a0a0' and track_id = '00000000-0000-4000-8000-0000000a0001';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'FALLO 3: owner reordeno % filas', affected; end if;
  raise notice 'ok 3: owner de A reordena';
  reset role;
end;
$$;

-- 4. Viewer de A no puede reordenar.
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a3');
  update public.band_audio_playlist_tracks set sort_order = 9
  where playlist_id = '00000000-0000-4000-8000-00000000a0a0';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'FALLO 4: viewer reordeno % filas', affected; end if;
  raise notice 'ok 4: viewer no reordena';
  reset role;
end;
$$;

-- 5. Editor de A no puede reordenar la playlist de B.
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  update public.band_audio_playlist_tracks set sort_order = 9
  where playlist_id = '00000000-0000-4000-8000-00000000b0b0';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'FALLO 5: editor de A reordeno % filas de B', affected; end if;
  reset role;
  if exists (
    select 1 from public.band_audio_playlist_tracks
    where playlist_id = '00000000-0000-4000-8000-00000000b0b0' and sort_order = 9
  ) then
    raise exception 'FALLO 5: la playlist de B cambio';
  end if;
  raise notice 'ok 5: editor de A no toca la playlist de B';
end;
$$;

-- 6. Owner de B (otra banda) no puede reordenar la playlist de A.
do $$
declare affected int;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000b1');
  update public.band_audio_playlist_tracks set sort_order = 9
  where playlist_id = '00000000-0000-4000-8000-00000000a0a0';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'FALLO 6: owner de B reordeno % filas de A', affected; end if;
  raise notice 'ok 6: owner de B no toca la playlist de A';
  reset role;
end;
$$;

-- 7. Solo sort_order es editable: no se puede mover un item a otra playlist ni cambiar el track.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a2');
  begin
    update public.band_audio_playlist_tracks set playlist_id = '00000000-0000-4000-8000-00000000a0a1'
    where playlist_id = '00000000-0000-4000-8000-00000000a0a0' and track_id = '00000000-0000-4000-8000-0000000a0001';
    raise exception 'FALLO 7a: el editor movio un item a otra playlist';
  exception when insufficient_privilege then
    raise notice 'ok 7a: playlist_id inmutable';
  end;
  begin
    update public.band_audio_playlist_tracks set track_id = '00000000-0000-4000-8000-0000000b0001'
    where playlist_id = '00000000-0000-4000-8000-00000000a0a0' and track_id = '00000000-0000-4000-8000-0000000a0001';
    raise exception 'FALLO 7b: el editor cambio el track de un item';
  exception when insufficient_privilege then
    raise notice 'ok 7b: track_id inmutable';
  end;
  reset role;
end;
$$;

-- 8. Anonimo no puede actualizar.
do $$
begin
  perform pg_temp.act_as(null);
  begin
    update public.band_audio_playlist_tracks set sort_order = 9;
    raise exception 'FALLO 8: anon pudo actualizar';
  exception when insufficient_privilege then
    raise notice 'ok 8: anon sin privilegio de update';
  end;
  reset role;
end;
$$;

rollback;
