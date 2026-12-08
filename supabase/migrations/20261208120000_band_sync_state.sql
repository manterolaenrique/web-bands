-- SEC-2a (opcion B, docs/audit/12): estado de sincronizacion de la identidad de la banda Supabase -> Sanity.
-- Supabase es la fuente de verdad de nombre, slug y estado. Un guardado reserva el slug en Supabase,
-- incrementa sanity_sync_version y marca sanity_sync_pending; despues publica en Sanity con esa version.
-- Si Sanity falla NO se revierte Supabase: la fila queda pendiente y se reconcilia (server/bands).
-- Sin backfill: las filas existentes quedan con version 0 y pending false.

alter table public.bands
  add column if not exists sanity_sync_version integer not null default 0 check (sanity_sync_version >= 0),
  add column if not exists sanity_sync_pending boolean not null default false;

-- Estas columnas no son editables por el usuario: solo las tocan la funcion de abajo o el servidor (service role).
revoke update (sanity_sync_version, sanity_sync_pending) on public.bands from anon, authenticated;

-- Escritura atomica de la identidad: comprueba rol en la propia base (no solo en la app),
-- reserva el slug (indice unico) e incrementa la version en una sola sentencia.
create or replace function public.band_begin_identity_sync(
  target_band_id uuid,
  new_name text,
  new_slug text,
  new_status public.band_status,
  synced_at timestamptz
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_version integer;
begin
  if not public.has_band_role(target_band_id, array['owner', 'admin', 'editor']::public.band_member_role[]) then
    raise exception 'band identity sync not allowed' using errcode = '42501';
  end if;

  update public.bands as band
     set name = new_name,
         slug = new_slug,
         status = new_status,
         updated_at = synced_at,
         sanity_sync_version = band.sanity_sync_version + 1,
         sanity_sync_pending = true
   where band.id = target_band_id
  returning band.sanity_sync_version into next_version;

  if next_version is null then
    raise exception 'band not found' using errcode = 'P0002';
  end if;

  return next_version;
end;
$$;

revoke all on function public.band_begin_identity_sync(uuid, text, text, public.band_status, timestamptz) from public, anon;
grant execute on function public.band_begin_identity_sync(uuid, text, text, public.band_status, timestamptz) to authenticated, service_role;
