-- PREFLIGHT de SEC-1 (solo lectura). Ejecutar ANTES de aplicar 20261208100000_storage_paths_guard.sql.
-- Cuenta filas que la migración rechazaría al volver a escribirse. No modifica datos.
-- Es autocontenido: NO usa las funciones band_storage_path_* (esas las crea la propia migración,
-- así que todavía no existen en el esquema previo). Las reglas replican exactamente las de la migración;
-- test de paridad: scripts de validación locales comparan estos conteos con las funciones tras aplicarla.
-- Resultado esperado: 0 en todas las filas. Si no es 0, NO aplicar: revisar esas filas con el owner.
-- No pegar en el repo ni en logs los valores devueltos por storage_path: solo los conteos.
begin read only;

select 'band_audio_tracks: ruta/bucket incumplen la forma canónica' as check_name,
       count(*) as rows_failing
  from public.band_audio_tracks t
 where t.storage_bucket is distinct from 'band-demos'
    or not (
      t.storage_path is not null
      and length(t.storage_path) between 1 and 512
      and t.storage_path ~ '^[!-~]+$'
      and position('\' in t.storage_path) = 0
      and position('%' in t.storage_path) = 0
      and position('//' in t.storage_path) = 0
      and position('..' in t.storage_path) = 0
      and left(t.storage_path, 1) <> '/'
      and right(t.storage_path, 1) <> '/'
      and t.storage_path ~ ('^' || t.band_id::text || '/[A-Za-z0-9_-]{1,64}/[a-z0-9_][a-z0-9_.-]{0,254}$')
    )
union all
select 'band_private_assets: ruta/bucket incumplen la forma canónica',
       count(*)
  from public.band_private_assets a
 where a.storage_bucket is distinct from 'band-press-assets'
    or not (
      a.storage_path is not null
      and length(a.storage_path) between 1 and 512
      and a.storage_path ~ '^[!-~]+$'
      and position('\' in a.storage_path) = 0
      and position('%' in a.storage_path) = 0
      and position('//' in a.storage_path) = 0
      and position('..' in a.storage_path) = 0
      and left(a.storage_path, 1) <> '/'
      and right(a.storage_path, 1) <> '/'
      and a.storage_path ~ ('^' || a.band_id::text || '/[A-Za-z0-9_-]{1,64}/[a-z0-9_][a-z0-9_.-]{0,254}$')
    )
union all
select 'band_audio_playlists: portada incumple la forma canónica',
       count(*)
  from public.band_audio_playlists p
 where p.cover_storage_path is not null
   and (
     p.cover_storage_bucket is distinct from 'band-demos'
     or not (
       length(p.cover_storage_path) between 1 and 512
       and p.cover_storage_path ~ '^[!-~]+$'
       and position('\' in p.cover_storage_path) = 0
       and position('%' in p.cover_storage_path) = 0
       and position('//' in p.cover_storage_path) = 0
       and position('..' in p.cover_storage_path) = 0
       and left(p.cover_storage_path, 1) <> '/'
       and right(p.cover_storage_path, 1) <> '/'
       and p.cover_storage_path ~ ('^' || p.band_id::text || '/playlists/[A-Za-z0-9_-]{1,64}/[a-z0-9_][a-z0-9_.-]{0,254}$')
     )
   )
union all
select 'band_private_assets: storage_path duplicado (SEC-1b; redundante con unique de HEAD)',
       count(*)
  from (
    select storage_path from public.band_private_assets
     group by storage_path having count(*) > 1
  ) dup;

rollback;
