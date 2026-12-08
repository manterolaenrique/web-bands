-- Rollback de 20261207120000_band_press_kit_private.sql (SEC-4).
-- NO es una migracion: se ejecuta a mano y solo con autorizacion.
-- ANTES de ejecutarlo, exportar la tabla (contiene datos privados) a un respaldo
-- cifrado fuera del repositorio:
--   node apps/web/scripts/sec4-internal-kit.mjs export-supabase --out <ruta-fuera-del-repo>
-- Despues del rollback el Centro de prensa queda sin datos (falla cerrado, 503).
-- PROHIBIDO volver a escribir internalKit en Sanity: el dataset es publico (SEC-4).
-- Para recuperar los datos, volver a aplicar la migracion y usar
-- `sec4-internal-kit.mjs copy-to-supabase` con el respaldo cifrado.
--
-- GUARDA (revision de rollback): si la tabla tiene filas, el rollback se CANCELA.
-- Borrar la tabla perderia datos privados escritos despues de la migracion (no existen en Sanity).
-- Solo continua si el operador confirma, en la misma sesion, que el respaldo cifrado fue exportado
-- y verificado:  set local wb.sec4_rollback_confirm = 'respaldo-verificado';
-- Ejecutar con psql -1 (una transaccion): si algo falla, no queda nada a medias.

do $$
declare
  kit_rows bigint;
begin
  select count(*) into kit_rows from public.band_press_kits;

  if kit_rows > 0 and coalesce(current_setting('wb.sec4_rollback_confirm', true), '') <> 'respaldo-verificado' then
    raise exception 'band_press_kits tiene % filas. Rollback cancelado: exportar y verificar el respaldo cifrado y confirmar con wb.sec4_rollback_confirm.', kit_rows
      using errcode = 'check_violation';
  end if;
end $$;

drop policy if exists "band_press_kits_update_editor" on public.band_press_kits;
drop policy if exists "band_press_kits_insert_editor" on public.band_press_kits;
drop policy if exists "band_press_kits_select_editor" on public.band_press_kits;
drop trigger if exists band_press_kits_guard on public.band_press_kits;
drop table if exists public.band_press_kits;
drop function if exists public.band_press_kits_guard();
