-- FUNC-1 y FUNC-2 (docs/audit/04-hallazgos.md).
-- Idempotente: se puede volver a ejecutar sin efectos adicionales.
-- Rollback manual: supabase/rollbacks/20261207140000_func_rls_fixes.down.sql

-- ---------------------------------------------------------------------------
-- FUNC-1: reordenar los tracks de una playlist no persistia.
-- band_audio_playlist_tracks tenia politicas select/insert/delete pero no UPDATE,
-- asi que el PATCH .../tracks/order actualizaba 0 filas sin error.
-- La politica exige el mismo rol (owner/admin/editor) y la misma coherencia
-- playlist-track-banda que el insert. Ademas, el cliente solo puede modificar
-- sort_order: playlist_id y track_id quedan inmutables para authenticated.
-- ---------------------------------------------------------------------------

drop policy if exists "band_audio_playlist_tracks_update_editor" on public.band_audio_playlist_tracks;
create policy "band_audio_playlist_tracks_update_editor"
on public.band_audio_playlist_tracks
for update
to authenticated
using (
  exists (
    select 1
    from public.band_audio_playlists playlist
    join public.band_audio_tracks track
      on track.id = band_audio_playlist_tracks.track_id
     and track.band_id = playlist.band_id
    where playlist.id = band_audio_playlist_tracks.playlist_id
      and public.has_band_role(
        playlist.band_id,
        array['owner', 'admin', 'editor']::public.band_member_role[]
      )
  )
)
with check (
  exists (
    select 1
    from public.band_audio_playlists playlist
    join public.band_audio_tracks track
      on track.id = band_audio_playlist_tracks.track_id
     and track.band_id = playlist.band_id
    where playlist.id = band_audio_playlist_tracks.playlist_id
      and public.has_band_role(
        playlist.band_id,
        array['owner', 'admin', 'editor']::public.band_member_role[]
      )
  )
);

revoke update on public.band_audio_playlist_tracks from anon, authenticated;
grant update (sort_order) on public.band_audio_playlist_tracks to authenticated;

-- ---------------------------------------------------------------------------
-- FUNC-2: prevent_last_owner_change bloqueaba el borrado en cascada de las
-- membresias al borrar una banda (y por lo tanto cualquier borrado de banda).
-- Si la banda ya no existe, el DELETE viene de la cascada de public.bands y se
-- permite. Quitar o degradar manualmente al ultimo owner sigue fallando.
-- SECURITY DEFINER: la comprobacion de existencia y el conteo de owners no deben
-- depender de lo que la RLS deja ver al usuario que ejecuta el DELETE/UPDATE
-- (una banda invisible no debe confundirse con una banda borrada).
-- ---------------------------------------------------------------------------

create or replace function public.prevent_last_owner_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  remaining_owners integer;
begin
  if old.role <> 'owner' then
    return coalesce(new, old);
  end if;

  if tg_op = 'UPDATE' and new.role = 'owner' then
    return new;
  end if;

  if tg_op = 'DELETE' and not exists (
    select 1 from public.bands band where band.id = old.band_id
  ) then
    -- Borrado en cascada desde public.bands: la banda entera desaparece.
    return old;
  end if;

  select count(*)
    into remaining_owners
    from public.band_memberships membership
   where membership.band_id = old.band_id
     and membership.role = 'owner'
     and membership.user_id <> old.user_id;

  if remaining_owners = 0 then
    raise exception 'band must keep at least one owner';
  end if;

  return coalesce(new, old);
end;
$$;

-- Es una funcion de trigger: nadie necesita invocarla directamente.
revoke execute on function public.prevent_last_owner_change() from public, anon, authenticated;
