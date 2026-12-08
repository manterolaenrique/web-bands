-- SEC-1: guardas de rutas de Supabase Storage en la base de datos.
--
-- Contexto: el cliente admin (service role) salta RLS y firma/borra objetos usando
-- storage_bucket / storage_path de las filas. Un editor con acceso directo a PostgREST
-- podia cambiar esas columnas para apuntar a objetos de otra banda.
--
-- Esta migracion NO cambia datos existentes ni migraciones aplicadas. Solo anade:
--   * una validacion de forma en INSERT y en cualquier cambio de storage_path;
--   * storage_path inmutable en band_audio_tracks (ningun flujo lo modifica);
--   * band_id inmutable en las tres tablas (el prefijo de la ruta depende de el).
-- Las filas antiguas que no cambien sus columnas de Storage siguen funcionando.
-- Idempotente: se puede volver a ejecutar.

-- Forma segura: ASCII imprimible, sin `\`, `%`, `//`, `..`, ni barra inicial o final.
create or replace function public.band_storage_path_is_safe(target_path text)
returns boolean
language sql
immutable
as $$
  select target_path is not null
    and length(target_path) between 1 and 512
    and target_path ~ '^[!-~]+$'
    and position('\' in target_path) = 0
    and position('%' in target_path) = 0
    and position('//' in target_path) = 0
    and position('..' in target_path) = 0
    and left(target_path, 1) <> '/'
    and right(target_path, 1) <> '/'
$$;

-- Forma canonica por tipo, anclada al bandId de la fila:
--   demo / press-asset : {bandId}/{id}/{nombre}
--   playlist-cover     : {bandId}/playlists/{id}/{nombre}
create or replace function public.band_storage_path_matches(
  target_band_id uuid,
  target_path text,
  kind text
)
returns boolean
language sql
immutable
as $$
  select public.band_storage_path_is_safe(target_path)
    and case kind
      when 'demo' then target_path ~ ('^' || target_band_id::text || '/[A-Za-z0-9_-]{1,64}/[a-z0-9_][a-z0-9_.-]{0,254}$')
      when 'press-asset' then target_path ~ ('^' || target_band_id::text || '/[A-Za-z0-9_-]{1,64}/[a-z0-9_][a-z0-9_.-]{0,254}$')
      when 'playlist-cover' then target_path ~ ('^' || target_band_id::text || '/playlists/[A-Za-z0-9_-]{1,64}/[a-z0-9_][a-z0-9_.-]{0,254}$')
      else false
    end
$$;

-- band_audio_tracks ---------------------------------------------------------
create or replace function public.band_audio_tracks_storage_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.band_id is distinct from old.band_id then
    raise exception 'band_audio_tracks.band_id es inmutable' using errcode = 'check_violation';
  end if;

  if new.storage_bucket is distinct from 'band-demos' then
    raise exception 'storage_bucket no permitido para demos' using errcode = 'check_violation';
  end if;

  if tg_op = 'UPDATE' and (
    new.storage_path is distinct from old.storage_path
    or new.storage_bucket is distinct from old.storage_bucket
  ) then
    raise exception 'storage_path de un demo es inmutable' using errcode = 'check_violation';
  end if;

  if tg_op = 'INSERT' and not public.band_storage_path_matches(new.band_id, new.storage_path, 'demo') then
    raise exception 'storage_path no pertenece a la banda' using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists band_audio_tracks_storage_guard on public.band_audio_tracks;
create trigger band_audio_tracks_storage_guard
before insert or update on public.band_audio_tracks
for each row execute function public.band_audio_tracks_storage_guard();

-- band_private_assets -------------------------------------------------------
create or replace function public.band_private_assets_storage_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.band_id is distinct from old.band_id then
    raise exception 'band_private_assets.band_id es inmutable' using errcode = 'check_violation';
  end if;

  if new.storage_bucket is distinct from 'band-press-assets' then
    raise exception 'storage_bucket no permitido para activos de prensa' using errcode = 'check_violation';
  end if;

  if (tg_op = 'INSERT' or new.storage_path is distinct from old.storage_path)
    and not public.band_storage_path_matches(new.band_id, new.storage_path, 'press-asset') then
    raise exception 'storage_path no pertenece a la banda' using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists band_private_assets_storage_guard on public.band_private_assets;
create trigger band_private_assets_storage_guard
before insert or update on public.band_private_assets
for each row execute function public.band_private_assets_storage_guard();

-- band_audio_playlists (portada) -------------------------------------------
create or replace function public.band_audio_playlists_storage_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.band_id is distinct from old.band_id then
    raise exception 'band_audio_playlists.band_id es inmutable' using errcode = 'check_violation';
  end if;

  if new.cover_storage_path is null then
    return new;
  end if;

  if new.cover_storage_bucket is distinct from 'band-demos' then
    raise exception 'cover_storage_bucket no permitido' using errcode = 'check_violation';
  end if;

  if (tg_op = 'INSERT' or new.cover_storage_path is distinct from old.cover_storage_path)
    and not public.band_storage_path_matches(new.band_id, new.cover_storage_path, 'playlist-cover') then
    raise exception 'cover_storage_path no pertenece a la banda' using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists band_audio_playlists_storage_guard on public.band_audio_playlists;
create trigger band_audio_playlists_storage_guard
before insert or update on public.band_audio_playlists
for each row execute function public.band_audio_playlists_storage_guard();

-- SEC-1b: dos activos del press kit no pueden apuntar al mismo objeto de Storage.
-- Si el preflight (supabase/checks/preflight-storage-paths.sql) encuentra duplicados, NO aplicar.
create unique index if not exists band_private_assets_storage_path_key
  on public.band_private_assets (storage_path);
