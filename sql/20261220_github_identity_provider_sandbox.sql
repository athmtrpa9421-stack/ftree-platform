-- Sandbox-only additive change: permit explicit GitHub identity tuples.
-- This does not create, link, or modify any identity mapping row.
BEGIN;

DO $guard$
BEGIN
  IF current_database() <> 'ftree_readiness_sandbox' OR inet_server_port() <> 55443 THEN
    RAISE EXCEPTION 'Refusing GitHub identity-provider change outside ftree_readiness_sandbox on port 55443';
  END IF;
  IF to_regclass('ftree_private.external_identities') IS NULL THEN
    RAISE EXCEPTION 'Expected ftree_private.external_identities table is missing';
  END IF;
END
$guard$;

ALTER TABLE ftree_private.external_identities
  DROP CONSTRAINT IF EXISTS external_identities_provider_check;

ALTER TABLE ftree_private.external_identities
  ADD CONSTRAINT external_identities_provider_check
  CHECK (provider IN ('cloudflare_access', 'github'));

COMMIT;
