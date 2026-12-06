#!/data/data/com.termux/files/usr/bin/bash

set -Eeuo pipefail

cd "$HOME/FTREE"

TIMESTAMP=$(date +%Y%m%d_%H%M%S)
REPORT="reports/FTREE_AUDIT_${TIMESTAMP}.log"

mkdir -p reports

exec > >(tee "$REPORT") 2>&1

PASS=0
FAIL=0

trap 'rc=$?; echo; echo "===== MASTER EXECUTION STOPPED ====="; echo "Exit code: $rc"; echo "Report: $REPORT"; exit "$rc"' ERR

check() {
    local name="$1"
    shift

    if "$@"; then
        echo "[PASS] $name"
        PASS=$((PASS + 1))
    else
        echo "[FAIL] $name"
        FAIL=$((FAIL + 1))
        return 1
    fi
}

sql_count() {
    psql -X -A -t -v ON_ERROR_STOP=1 \
        -d ftree_test -c "$1" | tr -d '[:space:]'
}

echo "========================================"
echo "       FTREE MASTER AUTOMATION v1.0"
echo "========================================"
echo "Date: $(date)"
echo "Project: $PWD"
echo

echo "===== 01. ENVIRONMENT PREFLIGHT ====="

check "Git repository" git rev-parse --is-inside-work-tree
check "Python available" python --version
check "PostgreSQL client" psql --version
check "PostgreSQL server" pg_isready -d ftree_test
check "Schema SQL exists" test -f database/schema-design/initial-schema.sql
check "Static validator exists" test -f scripts/validate_schema.py
check "RLS isolation test exists" test -f scripts/test_rls_isolation.sql

echo
echo "===== 02. STATIC SCHEMA VALIDATION ====="

python scripts/validate_schema.py

echo
echo "===== 03. DATABASE CONNECTIVITY ====="

psql -X -v ON_ERROR_STOP=1 -d ftree_test -c "
SELECT
    current_database() AS database,
    current_user AS execution_user,
    version() AS postgres_version;
"

echo
echo "===== 04. DATABASE STRUCTURE AUDIT ====="

TABLES=$(sql_count "
SELECT count(*)
FROM pg_tables
WHERE schemaname = 'public';
")

POLICIES=$(sql_count "
SELECT count(*)
FROM pg_policies
WHERE schemaname = 'public';
")

FOREIGN_KEYS=$(sql_count "
SELECT count(*)
FROM pg_constraint
WHERE contype = 'f'
AND connamespace = 'public'::regnamespace;
")

CHECKS=$(sql_count "
SELECT count(*)
FROM pg_constraint
WHERE contype = 'c'
AND connamespace = 'public'::regnamespace;
")

echo "Tables: $TABLES"
echo "RLS Policies: $POLICIES"
echo "Foreign Keys: $FOREIGN_KEYS"
echo "Check Constraints: $CHECKS"

[[ "$TABLES" == "8" ]]
echo "[PASS] Eight expected database tables"

[[ "$POLICIES" == "32" ]]
echo "[PASS] Thirty-two RLS policies"

[[ "$FOREIGN_KEYS" == "15" ]]
echo "[PASS] Fifteen foreign key constraints"

[[ "$CHECKS" == "11" ]]
echo "[PASS] Eleven check constraints"

echo
echo "===== 05. RLS SECURITY AUDIT ====="

psql -X -v ON_ERROR_STOP=1 -d ftree_test -c "
SELECT
    c.relname AS table_name,
    c.relrowsecurity AS rls_enabled,
    c.relforcerowsecurity AS force_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
AND c.relkind = 'r'
ORDER BY c.relname;
"

RLS_COUNT=$(sql_count "
SELECT count(*)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
AND c.relkind = 'r'
AND c.relrowsecurity;
")

[[ "$RLS_COUNT" == "8" ]]
echo "[PASS] RLS enabled on all eight tables"

echo
echo "===== 06. ROLE SECURITY AUDIT ====="

psql -X -v ON_ERROR_STOP=1 -d ftree_test -c "
SELECT
    rolname,
    rolsuper,
    rolbypassrls,
    rolcanlogin
FROM pg_roles
WHERE rolname IN ('anon', 'authenticated');
"

psql -X -v ON_ERROR_STOP=1 -d ftree_test -c "
SELECT
    has_schema_privilege('anon','auth','USAGE')
        AS anon_auth_usage,
    has_function_privilege('anon','auth.uid()','EXECUTE')
        AS anon_uid_execute,
    has_schema_privilege('authenticated','auth','USAGE')
        AS authenticated_auth_usage,
    has_function_privilege('authenticated','auth.uid()','EXECUTE')
        AS authenticated_uid_execute;
"

ROLE_OK=$(sql_count "
SELECT count(*)
FROM pg_roles
WHERE rolname IN ('anon', 'authenticated')
AND NOT rolsuper
AND NOT rolbypassrls
AND NOT rolcanlogin;
")

[[ "$ROLE_OK" == "2" ]]
echo "[PASS] Both test roles are restricted"

ANON_OK=$(sql_count "
SELECT (
    NOT has_schema_privilege('anon','auth','USAGE')
    AND NOT has_function_privilege('anon','auth.uid()','EXECUTE')
)::int;
")

[[ "$ANON_OK" == "1" ]]
echo "[PASS] Anonymous Auth access restricted"

echo
echo "===== 07. RLS TWO-USER ISOLATION TEST ====="

psql -X -P pager=off \
    -v ON_ERROR_STOP=1 \
    -d ftree_test \
    -f scripts/test_rls_isolation.sql

echo "[PASS] Two-user RLS isolation test completed"

echo
echo "===== 08. GIT INTEGRITY ====="

git status --short
git log -1 --oneline

echo
echo "===== FINAL ENGINEERING REPORT ====="

echo "Project: FTREE"
echo "Tables: $TABLES"
echo "Policies: $POLICIES"
echo "Foreign Keys: $FOREIGN_KEYS"
echo "Check Constraints: $CHECKS"
echo "Static Validation: PASSED"
echo "RLS Isolation: PASSED"
echo
echo "PASS: $PASS"
echo "FAIL: $FAIL"
echo "Report: $REPORT"

echo
echo "MASTER AUTOMATION COMPLETED"
echo "Note: Local verification only."
echo "Not a production security certification."

