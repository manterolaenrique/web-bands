-- Pruebas de privilegios de consume_rate_limit y rate_limit_buckets (SEC-6).
-- Solo para bases LOCALES o de staging: hace ROLLBACK al final.
-- Uso: node apps/web/scripts/run-rls-tests.mjs

begin;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000a1', 'user-a@example.test');

create or replace function pg_temp.act_as(user_id uuid) returns void language plpgsql as $$
begin
  if user_id is null then
    perform set_config('role', 'anon', true);
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  else
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  end if;
end;
$$;

create or replace function pg_temp.act_as_service_role() returns void language plpgsql as $$
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- 1. Anonimo no puede ejecutar consume_rate_limit (antes: /rest/v1/rpc abierto).
do $$
begin
  perform pg_temp.act_as(null);
  begin
    perform * from public.consume_rate_limit('auth.login', 'rls-test-key', 5, 300);
    raise exception 'FALLO 1: anon ejecuto consume_rate_limit';
  exception when insufficient_privilege then
    raise notice 'ok 1: anon sin EXECUTE';
  end;
  reset role;
end;
$$;

-- 2. Authenticated tampoco (la app solo la llama con service_role).
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a1');
  begin
    perform * from public.consume_rate_limit('auth.login', 'rls-test-key', 5, 300);
    raise exception 'FALLO 2: authenticated ejecuto consume_rate_limit';
  exception when insufficient_privilege then
    raise notice 'ok 2: authenticated sin EXECUTE';
  end;
  reset role;
end;
$$;

-- 3. PUBLIC no conserva EXECUTE (un rol nuevo no lo heredaria).
do $$
begin
  if exists (
    select 1
    from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
    where p.oid = 'public.consume_rate_limit(text, text, integer, integer)'::regprocedure
      and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
  ) then
    raise exception 'FALLO 3: PUBLIC conserva EXECUTE';
  end if;
  raise notice 'ok 3: PUBLIC sin EXECUTE';
end;
$$;

-- 4. service_role (cliente admin de lib/server/rate-limit.ts) sigue funcionando y limita.
do $$
declare result record; i int;
begin
  perform pg_temp.act_as_service_role();
  for i in 1..3 loop
    select * into result from public.consume_rate_limit('rls.test', 'rls-test-key', 2, 300);
  end loop;
  reset role;
  if result.allowed then raise exception 'FALLO 4: el tercer intento con max 2 fue permitido'; end if;
  if result.retry_after_seconds <= 0 then raise exception 'FALLO 4: retry_after_seconds invalido'; end if;
  raise notice 'ok 4: service_role consume y el limite bloquea';
end;
$$;

-- 5. anon y authenticated no acceden a la tabla de buckets.
do $$
begin
  perform pg_temp.act_as(null);
  begin
    perform 1 from public.rate_limit_buckets;
    raise exception 'FALLO 5a: anon leyo rate_limit_buckets';
  exception when insufficient_privilege then
    raise notice 'ok 5a: anon sin acceso a la tabla';
  end;
  reset role;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000000a1');
  begin
    delete from public.rate_limit_buckets;
    raise exception 'FALLO 5b: authenticated borro rate_limit_buckets';
  exception when insufficient_privilege then
    raise notice 'ok 5b: authenticated sin acceso a la tabla';
  end;
  reset role;
end;
$$;

rollback;
