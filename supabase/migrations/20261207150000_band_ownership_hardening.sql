-- SEC-3a, SEC-3b y SEC-3c (docs/audit/04-hallazgos.md).
-- Idempotente. Rollback manual: supabase/rollbacks/20261207150000_band_ownership_hardening.down.sql
--
-- PREFLIGHT obligatorio antes de aplicarla en un entorno remoto (solo lectura, devuelve un numero):
--   select count(*) from public.bands where sanity_document_id is distinct from 'banda-' || id::text;
-- Si el resultado no es 0, DETENERSE: hay bandas cuyo documento de Sanity no sigue el formato
-- 'banda-<id>' y el trigger de abajo las normalizaria en la proxima edicion.

-- ---------------------------------------------------------------------------
-- SEC-3c: sanity_document_id deja de ser un dato editable.
-- El servidor escribe en Sanity con un token; si un editor cambiaba esta columna por
-- PostgREST, el servidor escribia sobre el documento de OTRA banda. Ahora la columna
-- siempre vale 'banda-<id>' (la app tambien lo deriva del id y nunca la lee como destino).
-- ---------------------------------------------------------------------------

create or replace function public.bands_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.id is distinct from old.id then
    raise exception 'bands.id is immutable' using errcode = '42501';
  end if;

  new.sanity_document_id := 'banda-' || new.id::text;
  return new;
end;
$$;

revoke execute on function public.bands_guard() from public, anon, authenticated;

drop trigger if exists bands_guard on public.bands;
create trigger bands_guard
before insert or update on public.bands
for each row
execute function public.bands_guard();

-- ---------------------------------------------------------------------------
-- SEC-3a / SEC-3c: permisos por columna en public.bands.
-- authenticated solo puede escribir lo que la app escribe: nombre, slug, estado y fecha.
-- created_by deja de ser editable (era la llave de la escalada a owner via bootstrap).
-- ---------------------------------------------------------------------------

revoke insert, update on public.bands from anon, authenticated;
grant insert (name, slug, status, created_by) on public.bands to authenticated;
grant update (name, slug, status, updated_at) on public.bands to authenticated;

-- ---------------------------------------------------------------------------
-- SEC-3a: el "bootstrap" (el creador se agrega como owner) solo vale para una banda
-- que todavia no tiene ningun miembro. La comprobacion no puede depender de la RLS
-- (un creador expulsado no ve las membresias ajenas), por eso es SECURITY DEFINER.
-- ---------------------------------------------------------------------------

create or replace function public.band_has_members(target_band_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.band_memberships membership where membership.band_id = target_band_id
  );
$$;

revoke execute on function public.band_has_members(uuid) from public, anon;
grant execute on function public.band_has_members(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- SEC-3b: solo un owner asigna, modifica o quita el rol owner (igual que la app:
-- src/lib/bands/members.ts). Un admin gestiona solo filas que no son owner.
-- Vale tanto para membresias como para invitaciones (una invitacion owner aceptada
-- con otra cuenta era otra via de escalada).
-- ---------------------------------------------------------------------------

drop policy if exists "memberships_insert_manager_or_creator_owner" on public.band_memberships;
create policy "memberships_insert_manager_or_creator_owner"
on public.band_memberships for insert
to authenticated
with check (
  public.has_band_role(band_id, array['owner']::public.band_member_role[])
  or (
    role <> 'owner'
    and public.has_band_role(band_id, array['admin']::public.band_member_role[])
  )
  or (
    user_id = (select auth.uid())
    and role = 'owner'
    and exists (
      select 1
      from public.bands band
      where band.id = band_memberships.band_id
        and band.created_by = (select auth.uid())
    )
    and not public.band_has_members(band_id)
  )
);

drop policy if exists "memberships_update_managers" on public.band_memberships;
create policy "memberships_update_managers"
on public.band_memberships for update
to authenticated
using (
  public.has_band_role(band_id, array['owner']::public.band_member_role[])
  or (
    role <> 'owner'
    and public.has_band_role(band_id, array['admin']::public.band_member_role[])
  )
)
with check (
  public.has_band_role(band_id, array['owner']::public.band_member_role[])
  or (
    role <> 'owner'
    and public.has_band_role(band_id, array['admin']::public.band_member_role[])
  )
);

drop policy if exists "memberships_delete_managers" on public.band_memberships;
create policy "memberships_delete_managers"
on public.band_memberships for delete
to authenticated
using (
  public.has_band_role(band_id, array['owner']::public.band_member_role[])
  or (
    role <> 'owner'
    and public.has_band_role(band_id, array['admin']::public.band_member_role[])
  )
);

drop policy if exists "invites_insert_managers" on public.band_invites;
create policy "invites_insert_managers"
on public.band_invites for insert
to authenticated
with check (
  created_by = (select auth.uid())
  and (
    public.has_band_role(band_id, array['owner']::public.band_member_role[])
    or (
      role <> 'owner'
      and public.has_band_role(band_id, array['admin']::public.band_member_role[])
    )
  )
);

drop policy if exists "invites_update_managers" on public.band_invites;
create policy "invites_update_managers"
on public.band_invites for update
to authenticated
using (
  public.has_band_role(band_id, array['owner']::public.band_member_role[])
  or (
    role <> 'owner'
    and public.has_band_role(band_id, array['admin']::public.band_member_role[])
  )
)
with check (
  public.has_band_role(band_id, array['owner']::public.band_member_role[])
  or (
    role <> 'owner'
    and public.has_band_role(band_id, array['admin']::public.band_member_role[])
  )
);

drop policy if exists "invites_delete_managers" on public.band_invites;
create policy "invites_delete_managers"
on public.band_invites for delete
to authenticated
using (
  public.has_band_role(band_id, array['owner']::public.band_member_role[])
  or (
    role <> 'owner'
    and public.has_band_role(band_id, array['admin']::public.band_member_role[])
  )
);

-- ---------------------------------------------------------------------------
-- Revision de FUNC-2 (R-1): desde que el borrado en cascada funciona, un owner podia
-- borrar la banda entera por la API REST, y Storage quedaba huerfano. La app no tiene
-- ninguna ruta de borrado de bandas: se reserva a service_role.
-- ---------------------------------------------------------------------------

drop policy if exists "bands_delete_owners" on public.bands;
revoke delete on public.bands from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Revision de FUNC-2 (R-2, R-3): una membresia no se puede "mover" de banda ni de usuario
-- (eso vaciaba de owners una banda y creaba un owner en otra), y dos owners que se quitan
-- en paralelo no pueden dejar la banda sin owner (bloqueo de la fila de la banda).
-- ---------------------------------------------------------------------------

revoke update on public.band_memberships from anon, authenticated;
grant update (role) on public.band_memberships to authenticated;

create or replace function public.prevent_last_owner_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  remaining_owners integer;
begin
  if tg_op = 'UPDATE' and (new.band_id is distinct from old.band_id or new.user_id is distinct from old.user_id) then
    raise exception 'band_memberships.band_id and user_id are immutable' using errcode = '42501';
  end if;

  if old.role <> 'owner' then
    return coalesce(new, old);
  end if;

  if tg_op = 'UPDATE' and new.role = 'owner' then
    return new;
  end if;

  -- Serializa los cambios de owners de una misma banda. Si la banda ya no existe,
  -- el DELETE viene de la cascada de public.bands y se permite.
  perform 1 from public.bands band where band.id = old.band_id for update;
  if not found then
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

revoke execute on function public.prevent_last_owner_change() from public, anon, authenticated;
