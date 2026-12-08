-- Rollback de 20261207140000_func_rls_fixes.sql (FUNC-1 y FUNC-2).
-- NO es una migracion: se ejecuta a mano y solo con autorizacion.
-- Efectos: vuelve a romper el reordenamiento de playlists (FUNC-1) y el borrado de
-- bandas con owner (FUNC-2). No borra datos.

-- FUNC-1: quitar la politica UPDATE y restaurar los grants por defecto de Supabase.
drop policy if exists "band_audio_playlist_tracks_update_editor" on public.band_audio_playlist_tracks;
revoke update (sort_order) on public.band_audio_playlist_tracks from authenticated;
grant update on public.band_audio_playlist_tracks to anon, authenticated;

-- FUNC-2: version original de 20260525170500_team_management_hardening.sql
-- (SECURITY INVOKER, sin excepcion para el borrado en cascada).
create or replace function public.prevent_last_owner_change()
returns trigger
language plpgsql
security invoker
set search_path = public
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

grant execute on function public.prevent_last_owner_change() to public, anon, authenticated;
