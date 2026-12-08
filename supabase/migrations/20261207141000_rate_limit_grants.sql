-- SEC-6 (docs/audit/04-hallazgos.md): consume_rate_limit es SECURITY DEFINER y estaba
-- expuesta via PostgREST (/rest/v1/rpc/consume_rate_limit) a anon y authenticated:
-- cualquiera podia llenar o agotar los buckets de otros (p. ej. bloquear el login).
-- La app solo la invoca con el cliente admin (service_role) desde
-- apps/web/src/lib/server/rate-limit.ts, asi que se revoca a todos los demas.
-- Idempotente. Rollback manual: supabase/rollbacks/20261207141000_rate_limit_grants.down.sql

revoke execute on function public.consume_rate_limit(text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, text, integer, integer)
  to service_role;

-- La tabla ya tiene RLS sin politicas (nadie la ve por la API); ademas se quitan
-- los grants por defecto para que el acceso directo falle por privilegios.
revoke all on table public.rate_limit_buckets from anon, authenticated;
grant select, insert, update, delete on table public.rate_limit_buckets to service_role;
