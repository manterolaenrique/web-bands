-- Rollback de 20261208120000_band_sync_state.sql (SEC-2a).
-- NO es una migracion: se ejecuta a mano y solo con autorizacion.
-- Quitar las columnas borra el estado de sincronizacion: por eso se bloquea si queda alguna banda pendiente.
-- Antes de revertir hay que reconciliar esas bandas (abrir el editor) o publicarlas a mano.

do $$
begin
  if exists (select 1 from public.bands where sanity_sync_pending) then
    raise exception 'Hay bandas pendientes de publicar en Sanity. Reconciliarlas antes de revertir.';
  end if;
end $$;

drop function if exists public.band_begin_identity_sync(uuid, text, text, public.band_status, timestamptz);

alter table public.bands
  drop column if exists sanity_sync_pending,
  drop column if exists sanity_sync_version;
