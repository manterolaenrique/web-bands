-- Rollback de 20261208100000_storage_paths_guard.sql (SEC-1).
-- NO es una migracion: se ejecuta a mano y solo con autorizacion.
-- Revierte solo las guardas; no modifica datos ni columnas.
-- Tras el rollback, las rutas de Storage vuelven a depender solo de la capa de servidor.

drop trigger if exists band_audio_playlists_storage_guard on public.band_audio_playlists;
drop function if exists public.band_audio_playlists_storage_guard();

drop trigger if exists band_private_assets_storage_guard on public.band_private_assets;
drop function if exists public.band_private_assets_storage_guard();

drop trigger if exists band_audio_tracks_storage_guard on public.band_audio_tracks;
drop function if exists public.band_audio_tracks_storage_guard();

drop function if exists public.band_storage_path_matches(uuid, text, text);
drop function if exists public.band_storage_path_is_safe(text);

-- SEC-1b: el índice band_private_assets_storage_path_key NO se elimina.
-- En las bases desde HEAD lo respalda la restricción unique de 20260817120000_band_press_assets.sql
-- (storage_path text not null unique); borrarlo falla y, si funcionara, quitaría la protección
-- contra duplicados. Revertir SEC-1 no debe reducir la unicidad.
