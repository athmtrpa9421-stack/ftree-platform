# FTREE Backend Sandbox

This directory contains the isolated FTREE backend and browser-first PWA implementation used for development and verification.

## Release status

This is a **sandbox development build**, not a production release. Local unit tests and disposable PostgreSQL integration tests do not certify the original FTREE database, a hosted identity provider, live Cloudflare resources, production backup recovery, or operational readiness.

## Requirements

- Node.js 20 or newer.
- npm.
- Python 3 for the migration-ledger test suite.
- PostgreSQL client/server tools only when running the disposable PostgreSQL integration drill.

## Local setup

1. Install dependencies with npm ci.
2. Copy .env.example to .env.
3. Configure only the required values in the local .env file or an approved secret store.
4. Start the local API with npm run dev.

Never commit .env, OAuth client secrets, session secrets, database credentials, private keys, tokens, or real identity mappings. The example file intentionally leaves secret values blank.

The application database connection must use a dedicated least-privilege login. Do not use a superuser or a BYPASSRLS role for application traffic.

## Verification commands

- npm run typecheck — TypeScript static checking.
- npm test — unit and security tests using isolated/mocked dependencies.
- npm run test:migration-ledger — migration-ledger policy tests.
- npm run test:postgres:full-api — full API integration against a disposable local PostgreSQL cluster only.
- npm run smoke:health — loopback-only HTTP smoke checks for the local API.

The full API integration wrapper verifies that its PostgreSQL data directory resolves beneath this repository's .tmp/ directory, binds only to 127.0.0.1, and checks the exact database and port before running. It refuses to create a database or use a path outside the repository. Provision a disposable test cluster before using this command; never point it at the original or production database.

The health smoke test expects a locally running API at http://127.0.0.1:3100 by default. It is not a real GitHub OAuth browser-login test.

## Cloudflare and identity

The Cloudflare files under infra/cloudflare/ are templates and design notes. A local Worker/Hyperdrive adapter test does not prove that a Worker, Access application, or Hyperdrive configuration exists in a Cloudflare account. Do not deploy templates or provision live resources without a separately approved non-production target and owner approval.

GitHub Actions OIDC verification is separate from end-user GitHub OAuth login. Neither a passing OIDC workflow nor mocked OAuth tests establish that real user login is activated.

## Database changes

SQL and migration templates in this branch are for review and isolated sandbox work. They are not authorization to run migrations against the original FTREE database or any production system. Historical migration execution order must be established from immutable records; do not infer it from filenames, schema state, or sandbox replays.

## GitHub Actions

Pushes to sandbox branches run two separate workflows: static project checks plus backend typecheck/unit/migration-ledger/dependency-audit checks, and a separate GitHub Actions OIDC sandbox verification. The OIDC workflow tests workload identity for CI; it does not activate end-user OAuth login or authorize deployment.
