-- DISPOSABLE IDENTITY-MAPPING FIXTURE ONLY.
-- The guard prevents applying this destructive reset to any other database.
DO $$
BEGIN
  IF current_database() <> 'ftree_sandbox_it' OR inet_server_port() <> 55439 THEN
    RAISE EXCEPTION 'Refusing identity fixture outside ftree_sandbox_it on port 55439';
  END IF;
END
$$;

-- Remove only legacy synthetic auth-schema objects from this disposable DB.
DROP FUNCTION IF EXISTS auth.resolve_external_identity(text, text, text);
DROP TABLE IF EXISTS auth.external_identities;
REVOKE ALL ON SCHEMA auth FROM ftree_identity_lookup_owner;
DROP SCHEMA IF EXISTS ftree_private CASCADE;
-- The global role is reused across disposable test databases; do not drop it.

\ir postgres-rls-tenant-fixture.sql
\ir ../../sql/cloudflare-identity-mapping.template.sql

INSERT INTO auth.users(id)
VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
ON CONFLICT DO NOTHING;

INSERT INTO ftree_private.external_identities(provider, issuer, subject, user_id)
VALUES (
  'cloudflare_access',
  'https://team.example.cloudflareaccess.com',
  'external-subject-123',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
);

INSERT INTO ftree_private.external_identities(provider, issuer, subject, user_id)
VALUES (
  'github',
  'https://github.com',
  '1234567',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
);

INSERT INTO ftree_private.external_identities(provider, issuer, subject, user_id, disabled_at)
VALUES (
  'cloudflare_access',
  'https://team.example.cloudflareaccess.com',
  'disabled-subject-456',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  now()
);
