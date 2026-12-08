-- Rollback de 20261207141000_rate_limit_grants.sql (SEC-6).
-- NO es una migracion: se ejecuta a mano y solo con autorizacion.
-- Efecto: vuelve a exponer consume_rate_limit a anon/authenticated (hallazgo SEC-6).
-- Restaura los grants por defecto de Supabase.

grant execute on function public.consume_rate_limit(text, text, integer, integer)
  to public, anon, authenticated, service_role;

grant all on table public.rate_limit_buckets to anon, authenticated, service_role;
