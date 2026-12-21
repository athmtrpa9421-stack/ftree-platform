# FTREE self-hosted OIDC — Keycloak (isolated development template)

This directory is a **local-development template only**. It does not start automatically, change the original FTREE repository, or connect to any FTREE PostgreSQL database.

## Zero-budget boundary

Keycloak is open-source software, but self-hosting is not automatically cost-free. A $0/month setup requires an already-owned computer/server that can remain available, plus its existing internet/power connection. Do not deploy to a paid cloud service for this plan. The current Termux device has no Java or Docker detected, so this Compose template cannot be run on that device as-is.

## Local development only

1. Install Docker Engine and the Compose plugin on an existing computer you control.
2. Copy `.env.keycloak.example` to `.env.keycloak` in this directory.
3. Replace both placeholder passwords with unique local development values. Do not commit `.env.keycloak`.
4. From this directory, run `docker compose --env-file .env.keycloak -f compose.yaml up -d`.
5. Open `http://localhost:8080` on that same computer and sign in to the development admin console.
6. The `ftree` realm is imported from `realm/ftree-realm.json`.

The compose file deliberately uses `start-dev`, HTTP, and a loopback-only port binding. It is **not production-safe** and must not be exposed to the internet. Keycloak's official documentation explicitly warns against using development mode in production: https://www.keycloak.org/server/containers

## FTREE backend OIDC settings for local testing

The imported realm uses:

- Issuer: `http://localhost:8080/realms/ftree`
- JWKS: `http://localhost:8080/realms/ftree/protocol/openid-connect/certs`
- API audience: `ftree-api`
- Web client: `ftree-web`
- API resource client: `ftree-api`

Set these values only in a local copy of the backend `.env` while testing from the same host. The existing backend permits HTTP JWKS only for localhost in non-production; production requires HTTPS.

## Important identity/schema compatibility gate

The current FTREE sandbox verifier expects the JWT `sub` to be a UUID and passes that UUID into the existing PostgreSQL `auth.uid()` context. Keycloak subjects are UUID-shaped, but a Keycloak-generated user ID is **not automatically the same UUID** as an existing FTREE row's `user_id`.

Before connecting any database, choose and verify one explicit identity strategy:

- For a brand-new account, provision the same UUID as the FTREE identity and Keycloak user ID; or
- Add a separately reviewed issuer-plus-subject-to-FTREE-UUID mapping layer in the sandbox, backed by an approved identity mapping store.

Never assume matching email addresses prove identity. Never accept an FTREE UUID from a browser request or unverified token claim. No mapping table or production schema change is included here.

## Production requirements — not implemented here

A production Keycloak deployment needs a stable HTTPS hostname, production mode, persistent supported database, TLS termination, trusted reverse-proxy configuration, restricted admin endpoints, backups, updates, monitoring, and a recovery plan. See:

- https://www.keycloak.org/server/containers
- https://www.keycloak.org/server/hostname
- https://www.keycloak.org/server/reverseproxy

Do not copy the development Compose settings into production. The Keycloak database in this template is a separate local identity-provider database; it is not the FTREE application database.

## Current verification status

- Realm JSON syntax can be checked locally without starting a server.
- Actual Keycloak startup, browser login, OIDC discovery, and token verification have **not** been run because Docker is unavailable in the current Termux environment.
- Existing Fastify OIDC/JWKS verifier remains provider-neutral; no database URL, credentials, or production issuer have been configured.
