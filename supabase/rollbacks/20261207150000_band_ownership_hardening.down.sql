-- Rollback de 20261207150000_band_ownership_hardening.sql (SEC-3a/b/c).
-- NO es una migracion: se ejecuta a mano y solo con autorizacion.
-- ATENCION: restaura las politicas anteriores, que permiten la escalada a owner (SEC-3a/b).
-- La app sigue derivando el documento de Sanity del id de la banda (SEC-3c en codigo),
-- asi que el rollback no reabre la escritura sobre documentos ajenos mientras la app nueva este desplegada.

drop trigger if exists bands_guard on public.bands;
drop function if exists public.bands_guard();

revoke insert (name, slug, status, created_by) on public.bands from authenticated;
revoke update (name, slug, status, updated_at) on public.bands from authenticated;
grant insert, update on public.bands to anon, authenticated;

drop policy if exists "memberships_insert_manager_or_creator_owner" on public.band_memberships;
create policy "memberships_insert_manager_or_creator_owner"
on public.band_memberships for insert
to authenticated
with check (
  public.has_band_role(band_id, array['owner', 'admin']::public.band_member_role[])
  or (
    user_id = auth.uid()
    and role = 'owner'
    and exists (
      select 1
      from public.bands band
      where band.id = public.band_memberships.band_id
        and band.created_by = auth.uid()
    )
  )
);

drop policy if exists "memberships_update_managers" on public.band_memberships;
create policy "memberships_update_managers"
on public.band_memberships for update
to authenticated
using (public.has_band_role(band_id, array['owner', 'admin']::public.band_member_role[]))
with check (public.has_band_role(band_id, array['owner', 'admin']::public.band_member_role[]));

drop policy if exists "memberships_delete_managers" on public.band_memberships;
create policy "memberships_delete_managers"
on public.band_memberships for delete
to authenticated
using (public.has_band_role(band_id, array['owner', 'admin']::public.band_member_role[]));

drop policy if exists "invites_insert_managers" on public.band_invites;
create policy "invites_insert_managers"
on public.band_invites for insert
to authenticated
with check (
  created_by = auth.uid()
  and public.has_band_role(band_id, array['owner', 'admin']::public.band_member_role[])
);

drop policy if exists "invites_update_managers" on public.band_invites;
create policy "invites_update_managers"
on public.band_invites for update
to authenticated
using (public.has_band_role(band_id, array['owner', 'admin']::public.band_member_role[]))
with check (public.has_band_role(band_id, array['owner', 'admin']::public.band_member_role[]));

drop policy if exists "invites_delete_managers" on public.band_invites;
create policy "invites_delete_managers"
on public.band_invites for delete
to authenticated
using (public.has_band_role(band_id, array['owner', 'admin']::public.band_member_role[]));

drop function if exists public.band_has_members(uuid);

-- R-1: borrado de bandas por owners (estado de 20260524144500).
grant delete on public.bands to anon, authenticated;
drop policy if exists "bands_delete_owners" on public.bands;
create policy "bands_delete_owners"
on public.bands for delete
to authenticated
using (public.has_band_role(id, array['owner']::public.band_member_role[]));

-- R-2: permisos de update de membresias (estado anterior).
revoke update (role) on public.band_memberships from authenticated;
grant update on public.band_memberships to anon, authenticated;
-- prevent_last_owner_change: para volver a la version de FUNC-2 re-ejecutar su bloque
-- de 20261207140000_func_rls_fixes.sql (la version nueva es compatible y mas estricta).
