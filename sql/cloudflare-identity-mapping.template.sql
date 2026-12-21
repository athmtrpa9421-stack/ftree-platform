-- TEMPLATE ONLY. Supabase-compatible private-schema design for review.
-- NOT EXECUTED against the original FTREE database or Production.
-- Run only against a named disposable/non-production database after DBA approval.
--
-- Supabase restricts custom table/function creation in its managed auth schema.
-- Keep FTREE mapping objects in a non-exposed private schema instead.
-- Assumes auth.users(id), anon, authenticated, service_role and ftree_app_login exist.
-- Never auto-link by email. Mapping rows require independent admin verification.

DO $role$
DECLARE
  existing_role record;
BEGIN
  SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb,
         rolreplication, rolbypassrls, rolinherit
    INTO existing_role
    FROM pg_roles
   WHERE rolname = 'ftree_identity_lookup_owner';

  IF NOT FOUND THEN
    CREATE ROLE ftree_identity_lookup_owner
      NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ELSIF existing_role.rolcanlogin OR existing_role.rolsuper
     OR existing_role.rolcreaterole OR existing_role.rolcreatedb
     OR existing_role.rolreplication OR existing_role.rolbypassrls
     OR existing_role.rolinherit THEN
    RAISE EXCEPTION 'Existing ftree_identity_lookup_owner has unsafe role attributes';
  END IF;
END
$role$;

CREATE SCHEMA IF NOT EXISTS ftree_private;
REVOKE ALL ON SCHEMA ftree_private FROM PUBLIC;
REVOKE ALL ON SCHEMA ftree_private FROM anon;
REVOKE ALL ON SCHEMA ftree_private FROM authenticated;
REVOKE ALL ON SCHEMA ftree_private FROM service_role;
REVOKE ALL ON SCHEMA ftree_private FROM ftree_app_login;

CREATE TABLE ftree_private.external_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('cloudflare_access', 'github')),
  issuer text NOT NULL CHECK (issuer ~ '^https://[^/?#]+$'),
  subject text NOT NULL CHECK (subject = btrim(subject) AND length(subject) BETWEEN 1 AND 512),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  CONSTRAINT external_identities_provider_issuer_subject_key UNIQUE (provider, issuer, subject),
  CONSTRAINT external_identities_provider_issuer_user_key UNIQUE (provider, issuer, user_id)
);

ALTER TABLE ftree_private.external_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE ftree_private.external_identities FORCE ROW LEVEL SECURITY;
CREATE POLICY external_identities_lookup_only
  ON ftree_private.external_identities
  FOR SELECT TO ftree_identity_lookup_owner USING (true);

REVOKE ALL ON TABLE ftree_private.external_identities FROM PUBLIC;
REVOKE ALL ON TABLE ftree_private.external_identities FROM anon;
REVOKE ALL ON TABLE ftree_private.external_identities FROM authenticated;
REVOKE ALL ON TABLE ftree_private.external_identities FROM service_role;
REVOKE ALL ON TABLE ftree_private.external_identities FROM ftree_app_login;

GRANT USAGE ON SCHEMA ftree_private TO ftree_identity_lookup_owner;
GRANT SELECT ON TABLE ftree_private.external_identities TO ftree_identity_lookup_owner;

CREATE OR REPLACE FUNCTION ftree_private.resolve_external_identity(
  p_provider text, p_issuer text, p_subject text
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT ei.user_id
  FROM ftree_private.external_identities AS ei
  WHERE ei.provider = p_provider
    AND ei.issuer = p_issuer
    AND ei.subject = p_subject
    AND ei.disabled_at IS NULL
  LIMIT 1;
$function$;

GRANT CREATE ON SCHEMA ftree_private TO ftree_identity_lookup_owner;
GRANT ftree_identity_lookup_owner TO postgres WITH INHERIT FALSE, SET TRUE;
ALTER FUNCTION ftree_private.resolve_external_identity(text, text, text)
  OWNER TO ftree_identity_lookup_owner;
REVOKE CREATE ON SCHEMA ftree_private FROM ftree_identity_lookup_owner;

-- Function ACLs are changed while acting as the actual function owner.
GRANT USAGE ON SCHEMA ftree_private TO ftree_app_login;
SET ROLE ftree_identity_lookup_owner;
REVOKE ALL ON FUNCTION ftree_private.resolve_external_identity(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION ftree_private.resolve_external_identity(text, text, text) FROM anon;
REVOKE ALL ON FUNCTION ftree_private.resolve_external_identity(text, text, text) FROM authenticated;
REVOKE ALL ON FUNCTION ftree_private.resolve_external_identity(text, text, text) FROM service_role;
REVOKE ALL ON FUNCTION ftree_private.resolve_external_identity(text, text, text) FROM ftree_app_login;
GRANT EXECUTE ON FUNCTION ftree_private.resolve_external_identity(text, text, text)
  TO ftree_app_login;
RESET ROLE;
REVOKE ftree_identity_lookup_owner FROM postgres;

-- No email matching, user creation, identity linking or unlinking is implemented here.
