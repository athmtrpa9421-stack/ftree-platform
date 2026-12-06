from pathlib import Path
import re
import sys

sql_path = Path("database/schema-design/initial-schema.sql")
sql = sql_path.read_text(encoding="utf-8")
errors = []
checks = []

expected_tables = [
    "domains",
    "technologies",
    "research_sources",
    "technical_claims",
    "evidence_records",
    "experiments",
    "experiment_runs",
    "architecture_decisions",
]

for table in expected_tables:
    pattern = rf"create\s+table\s+public\.{table}\s*\("
    ok = bool(re.search(pattern, sql, re.I))
    checks.append((f"Table: {table}", ok))

    if not ok:
        errors.append(f"Missing table: {table}")

for table in expected_tables:
    match = re.search(
        rf"create\s+table\s+public\.{table}\s*\((.*?)\n\);",
        sql,
        re.I | re.S,
    )
    ok = bool(match and re.search(r"\buser_id\b", match.group(1), re.I))
    checks.append((f"Owner column: {table}", ok))

    if not ok:
        errors.append(f"Missing user_id: {table}")

rls_checks = {
    "RLS enabled dynamically": "enable row level security",
    "Anonymous access revoked": "revoke all on table",
    "Authenticated grants": "grant select, insert, update, delete",
    "SELECT ownership policy": "for select to authenticated using",
    "INSERT ownership policy": "for insert to authenticated with check",
    "UPDATE USING policy": "for update to authenticated using",
    "UPDATE WITH CHECK policy": "with check ((select auth.uid()) = user_id)",
    "DELETE ownership policy": "for delete to authenticated using",
}

for name, phrase in rls_checks.items():
    ok = phrase.lower() in sql.lower()
    checks.append((name, ok))
    if not ok:
        errors.append(f"Missing security rule: {name}")

fk_count = len(re.findall(r"foreign key\s*\(", sql, re.I))
checks.append(("Composite foreign keys present", fk_count >= 7))

if fk_count < 7:
    errors.append("Expected at least 7 composite foreign key constraints")

print("===== FTREE SCHEMA STATIC VALIDATION =====")

for name, ok in checks:
    print(f"[{'PASS' if ok else 'FAIL'}] {name}")

print(f"\nChecks: {sum(ok for _, ok in checks)}/{len(checks)}")
print(f"Foreign key constraints: {fk_count}")

if errors:
    print("\nISSUES:")
    for error in errors:
        print("-", error)
    sys.exit(1)

print("\nSTATIC VALIDATION PASSED")
print("Note: This does not replace PostgreSQL execution or RLS security tests.")
