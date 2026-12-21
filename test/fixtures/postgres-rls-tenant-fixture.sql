-- DISPOSABLE TEST FIXTURE ONLY. Never apply to original or production databases.
-- Guard both database name and port before creating roles or objects.
DO $$
BEGIN
  IF current_database() <> 'ftree_sandbox_it' OR inet_server_port() <> 55439 THEN
    RAISE EXCEPTION 'Refusing fixture: expected ftree_sandbox_it on TCP port 55439';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOBYPASSRLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'CREATE ROLE service_role NOLOGIN NOSUPERUSER BYPASSRLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ftree_app_login') THEN
    EXECUTE 'CREATE ROLE ftree_app_login LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ftree_super_login') THEN
    EXECUTE 'CREATE ROLE ftree_super_login LOGIN SUPERUSER';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ftree_bypass_login') THEN
    EXECUTE 'CREATE ROLE ftree_bypass_login LOGIN NOINHERIT NOSUPERUSER BYPASSRLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ftree_inherit_login') THEN
    EXECUTE 'CREATE ROLE ftree_inherit_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS';
  END IF;
END
$$;

ALTER ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
ALTER ROLE authenticated NOLOGIN NOSUPERUSER NOBYPASSRLS;
ALTER ROLE ftree_app_login LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER ROLE ftree_super_login LOGIN SUPERUSER;
ALTER ROLE ftree_bypass_login LOGIN NOINHERIT NOSUPERUSER BYPASSRLS;
ALTER ROLE ftree_inherit_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS;

GRANT authenticated TO ftree_app_login, ftree_super_login, ftree_bypass_login, ftree_inherit_login;
GRANT CONNECT ON DATABASE ftree_sandbox_it TO ftree_app_login, ftree_super_login, ftree_bypass_login, ftree_inherit_login;

CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
INSERT INTO auth.users(id)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $function$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$function$;

REVOKE ALL ON FUNCTION auth.uid() FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;

CREATE TABLE IF NOT EXISTS public.tenant_records (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  note text NOT NULL
);

ALTER TABLE public.tenant_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_records_owner_policy ON public.tenant_records;
CREATE POLICY tenant_records_owner_policy ON public.tenant_records
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

REVOKE ALL ON public.tenant_records FROM PUBLIC, ftree_app_login;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT ON public.tenant_records TO authenticated;

INSERT INTO public.tenant_records (id, user_id, note) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'tenant A row'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'tenant B row')
ON CONFLICT (id) DO UPDATE
SET user_id = EXCLUDED.user_id, note = EXCLUDED.note;
