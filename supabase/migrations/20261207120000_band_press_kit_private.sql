-- SEC-4: los datos privados del press kit salen del dataset publico de Sanity.
-- Supabase pasa a ser la unica fuente de verdad de internalKit, con RLS por banda.
-- Rollback: supabase/rollbacks/20261207120000_band_press_kit_private.down.sql

create table if not exists public.band_press_kits (
  band_id uuid primary key references public.bands (id) on delete cascade,
  short_pitch text check (char_length(short_pitch) <= 2000),
  bio_short text check (char_length(bio_short) <= 1200),
  bio_long text check (char_length(bio_long) <= 6000),
  share_notes text check (char_length(share_notes) <= 3000),
  contact_name text check (char_length(contact_name) <= 2000),
  contact_email text check (char_length(contact_email) <= 320),
  contact_phone text check (char_length(contact_phone) <= 2000),
  booking_notes text check (char_length(booking_notes) <= 2000),
  key_links jsonb not null default '[]'::jsonb
    check (jsonb_typeof(key_links) = 'array' and jsonb_array_length(key_links) <= 30),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

comment on table public.band_press_kits is
  'Press kit privado por banda (antes internalKit en Sanity). Solo owner/admin/editor de la banda.';

create index if not exists band_press_kits_updated_by_idx
  on public.band_press_kits (updated_by);

-- band_id es inmutable y las fechas las fija la base (no el cliente).
create or replace function public.band_press_kits_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
  else
    if new.band_id is distinct from old.band_id then
      raise exception 'band_press_kits.band_id is immutable' using errcode = '42501';
    end if;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.band_press_kits_guard() from public, anon, authenticated;

drop trigger if exists band_press_kits_guard on public.band_press_kits;
create trigger band_press_kits_guard
before insert or update on public.band_press_kits
for each row execute function public.band_press_kits_guard();

alter table public.band_press_kits enable row level security;

-- Privilegios minimos: anon no tiene acceso; authenticated no puede borrar
-- (el borrado ocurre solo en cascada al eliminar la banda).
revoke all on table public.band_press_kits from public, anon, authenticated;
grant select, insert, update on table public.band_press_kits to authenticated;
grant all on table public.band_press_kits to service_role;

drop policy if exists "band_press_kits_select_editor" on public.band_press_kits;
create policy "band_press_kits_select_editor"
on public.band_press_kits
for select
to authenticated
using (
  public.has_band_role(
    band_id,
    array['owner', 'admin', 'editor']::public.band_member_role[]
  )
);

drop policy if exists "band_press_kits_insert_editor" on public.band_press_kits;
create policy "band_press_kits_insert_editor"
on public.band_press_kits
for insert
to authenticated
with check (
  updated_by = (select auth.uid())
  and public.has_band_role(
    band_id,
    array['owner', 'admin', 'editor']::public.band_member_role[]
  )
);

drop policy if exists "band_press_kits_update_editor" on public.band_press_kits;
create policy "band_press_kits_update_editor"
on public.band_press_kits
for update
to authenticated
using (
  public.has_band_role(
    band_id,
    array['owner', 'admin', 'editor']::public.band_member_role[]
  )
)
with check (
  updated_by = (select auth.uid())
  and public.has_band_role(
    band_id,
    array['owner', 'admin', 'editor']::public.band_member_role[]
  )
);
