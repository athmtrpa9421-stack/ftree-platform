-- TEMPLATE ONLY. Reviewed against the local FTREE catalog; NOT EXECUTED.
-- Run only by the database owner/administrator in the intended target environment.
-- First create a login role without a password, then set its password interactively
-- with psql's \\password ftree_app_login (do not put a password in this file or shell history).

CREATE ROLE ftree_app_login
  LOGIN
  NOINHERIT
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOREPLICATION
  NOBYPASSRLS;

-- Membership permits SET ROLE authenticated. NOINHERIT avoids inheriting table grants
-- before the application transaction explicitly switches to authenticated.
GRANT authenticated TO ftree_app_login;

-- Restrict database-level connection rights to the intended database.
-- Replace ftree_database_name with the actual target database name before running.
GRANT CONNECT ON DATABASE ftree_database_name TO ftree_app_login;

-- The application login role is not a schema owner and receives no direct table grants.
-- Existing authenticated grants and RLS policies remain the policy authority after SET ROLE.
