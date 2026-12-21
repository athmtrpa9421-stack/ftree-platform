# FTREE Cloudflare Worker / Access / Hyperdrive adapter

## Scope and safety

This is an isolated sandbox adapter. It is not deployed and it has not connected
to a Cloudflare account or any PostgreSQL database. No Cloudflare API token,
Access audience, Hyperdrive ID, database URL, or production credential is stored.

The root FTREE repository and production database are outside this directory and
must remain untouched.

## Components

- src/cloudflare/worker.ts: minimal Fetch API Worker adapter with /health/live
  and a private /api/admin/session route.
- src/cloudflare/access.ts: validates Cloudflare Access application JWTs using
  the team's remote JWKS and checks RS256 signature, issuer, audience, expiry,
  token type, and a non-empty subject.
- src/cloudflare/hyperdrive.ts: opens one pg.Client per transaction using the
  Hyperdrive connection string. Hyperdrive owns the regional connection pool.
- src/db/tenant.ts: the existing RLS transaction logic now accepts a minimal
  transaction-client interface, allowing either the Node pg.Pool or the
  Hyperdrive adapter to use the same BEGIN, SET LOCAL ROLE, identity check,
  COMMIT / ROLLBACK logic.

## Critical identity boundary

Cloudflare Access protects private/admin routes. Its sub and user_uuid values
are external Cloudflare identities; they are not automatically FTREE user_id
values. The admin session route therefore does not open a database connection
and does not pass Access identities to withUserTransaction.

Before any Access user can read or write tenant data, FTREE needs an explicit,
verified identity mapping from (issuer, external subject) to an internal FTREE
UUID, or a separately designed public-user OIDC flow. Email matching alone is
not a sufficient identity proof.

## Hyperdrive and database boundary

Hyperdrive is a connection-pooling layer, not a hosted PostgreSQL database.
The template intentionally leaves the Hyperdrive binding commented out. The
adapter is tested with a fake pg.Client; it is not tested against a live
database. A real endpoint must be reachable from Cloudflare and must use a
dedicated least-privilege login with no superuser or BYPASSRLS rights.

The RLS transaction wrapper expects the existing authenticated role and
auth.uid() function. Do not assume a generic PostgreSQL database has these
objects. Do not run schema changes, provision roles, or connect this adapter to
the production database as part of this sandbox work.

## Local checks

From the sandbox root:
- npm run typecheck
- npm test

infra/cloudflare/wrangler.example.toml is a review template only. It is not
named wrangler.toml, has placeholder team/audience values, and contains no
Hyperdrive resource ID. Do not copy it to a deployment configuration or deploy
without a separate explicit approval.


## External identity to FTREE user mapping (sandbox implementation)

The Cloudflare Access adapter now requires a second, explicit mapping step after JWT verification:

1. Verify the Access JWT signature, issuer, audience, expiry, algorithm and application token type.
2. Use the exact tuple `(provider, issuer, subject)` to call the narrowly granted `ftree_private.resolve_external_identity(...)` database function through Hyperdrive.
3. Return the internal FTREE UUID only when an administrator-approved mapping exists.
4. Return 403 for a valid external identity with no mapping; return 503 when the mapping store is absent or unavailable.

Email and Cloudflare's `user_uuid` are never used as an automatic link key. No self-service linking or account provisioning is implemented.

The proposed schema/function is in `sql/cloudflare-identity-mapping.template.sql`. It references the existing `auth.users(id)` UUID. The app login receives EXECUTE on the resolver function only; it receives no direct table privileges. The function is SECURITY DEFINER and must be created/owned by a trusted database owner after independent SQL/security review.

The SQL template was executed only against the synthetic disposable PostgreSQL cluster under the sandbox. Database-level active, disabled and unknown mapping behavior, direct table-access denial, function-only app access and the restricted function owner were verified. The original local FTREE database was not connected or modified. No real Cloudflare account or Hyperdrive binding exists, so Cloudflare-to-PostgreSQL end-to-end integration remains unverified.


## RLS-backed identity endpoint

The Worker now exposes `GET /api/v1/me` as a sandbox implementation of the complete identity boundary:

- Verify Cloudflare Access JWT.
- Resolve the exact external identity mapping.
- Open the Hyperdrive transaction pool.
- Run the existing `withUserTransaction` DAL using the mapped internal UUID.
- Verify `SET LOCAL ROLE authenticated`, the expected non-superuser/non-BYPASSRLS login role, and `auth.uid()` equality before returning the user identity.

The expected login role is supplied by the Worker `DATABASE_LOGIN_ROLE` variable (default `ftree_app_login`). The Node backend continues to pass its configured role explicitly into the same DAL. The shared DAL no longer imports Node environment configuration, keeping the Cloudflare Worker import path independent of dotenv/process environment.

This path is covered by fake-based tests, including missing Hyperdrive and failed RLS-context checks. No real Hyperdrive connection has been made.

## Disposable PostgreSQL identity-mapping verification

The identity mapping SQL template has now been executed only against the sandbox's synthetic disposable PostgreSQL cluster. Its resolver function is owned by a dedicated NOLOGIN/NOINHERIT/NOSUPERUSER/NOBYPASSRLS role with SELECT on the mapping table only. The application login has EXECUTE on the resolver but no direct table SELECT/INSERT. Active, disabled and unknown mapping cases, privilege boundaries and function-owner attributes passed 7/7 real PostgreSQL assertions.

Repeatable fixture: `test/fixtures/postgres-identity-mapping-fixture.sql`. Verifier: `scripts/verify-postgres-identity-mapping.ts`. Command: `npm run test:postgres:identity`. The test fixture creates a synthetic `auth.users`; it does not establish compatibility with the original FTREE auth schema. Cloudflare JWT verification and Hyperdrive were not live-connected.

## Supabase schema compatibility correction — 2026-12-20

Supabase-managed `auth` schema restrictions prohibit placing custom FTREE mapping tables/functions there. The sandbox implementation now uses non-exposed `ftree_private` objects. The mapping table has FORCE RLS with a SELECT-only policy for the dedicated restricted resolver owner. The app login has only schema USAGE and resolver EXECUTE; direct table access is denied.

The corrected design passed the disposable PostgreSQL identity test (7/7) and the full API integration test, including the Cloudflare Worker harness path. No live Cloudflare, Hyperdrive, Supabase schema, original database, or Production resource was changed by this work.

## Supabase Sandbox deployment verification — 2026-12-20

The private identity schema was applied and verified in the non-production ftree-development Supabase Sandbox only. The resolver's SECURITY DEFINER ACLs were changed while SET ROLE was the actual restricted function owner; PUBLIC, anon, authenticated and service_role have no EXECUTE. The app login has schema USAGE and resolver EXECUTE only, remains NOLOGIN, and has no direct mapping-table SELECT/INSERT. No Auth users or mapping rows were created. Cloudflare Access and Hyperdrive remain unprovisioned and untested live.
