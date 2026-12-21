#!/usr/bin/env python3
"""Unit tests for the prospective FTREE migration ledger."""
from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("ftree_migration_ledger.py")
SPEC = importlib.util.spec_from_file_location("ftree_migration_ledger", SCRIPT)
ledger_module = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(ledger_module)


class MigrationLedgerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        ledger_module.ROOT = self.root
        (self.root / "supabase/migrations").mkdir(parents=True)
        (self.root / "docs").mkdir()
        (self.root / "evidence").mkdir()
        self.migration = self.root / "supabase/migrations/0001_test.sql"
        self.migration.write_text("select 1;\n", encoding="utf-8")
        self.rollback = self.root / "supabase/migrations/0001_test_rollback.sql"
        self.rollback.write_text("select 2;\n", encoding="utf-8")
        self.baseline = self.root / "docs/approved-baseline.md"
        self.baseline.write_text("synthetic approved sandbox baseline\n", encoding="utf-8")
        self.evidence = self.root / "evidence/test.log"
        self.evidence.write_text("sandbox migration test passed\n", encoding="utf-8")
        self.ledger = self.root / "docs/migration-ledger.jsonl"
        self.event_path = self.root / "event.json"
        self.event = {
            "event_type": "ledger_cutover",
            "migration_file": "docs/approved-baseline.md",
            "migration_sha256": self.digest(self.baseline),
            "environment": "sandbox-disposable-test",
            "database_name": "ftree_ledger_test",
            "host": "127.0.0.1",
            "port": 55439,
            "postgres_version": "PostgreSQL 18.7",
            "invocation": "approved synthetic test ledger cutover; no SQL executed",
            "started_at": "2026-12-21T02:00:00+00:00",
            "completed_at": "2026-12-21T02:00:00+00:00",
            "exit_status": 0,
            "transaction_outcome": "UNKNOWN",
            "structural_validation": "NOT_RUN",
            "functional_validation": "NOT_RUN",
            "operator": "synthetic-test-operator",
            "reviewer": "synthetic-test-reviewer",
            "evidence_artifacts": [{
                "path": "evidence/test.log",
                "sha256": self.digest(self.evidence)
            }]
        }

    def tearDown(self):
        self.temp.cleanup()

    @staticmethod
    def digest(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def write_event(self):
        self.event_path.write_text(json.dumps(self.event), encoding="utf-8")

    def append_cutover(self):
        self.write_event()
        return ledger_module.append_event(self.ledger, self.event_path)

    def set_forward_event(self):
        self.event.update({
            "event_type": "forward_migration",
            "migration_file": "supabase/migrations/0001_test.sql",
            "migration_sha256": self.digest(self.migration),
            "invocation": "psql -v ON_ERROR_STOP=1 -f supabase/migrations/0001_test.sql",
            "started_at": "2026-12-21T02:01:00+00:00",
            "completed_at": "2026-12-21T02:01:01+00:00",
            "transaction_outcome": "COMMIT",
            "structural_validation": "PASS",
            "functional_validation": "PASS"
        })

    def test_cutover_must_be_first_then_forward_event_chains(self):
        self.append_cutover()
        self.set_forward_event()
        self.write_event()
        result = ledger_module.append_event(self.ledger, self.event_path)
        self.assertEqual(result["status"], "APPENDED")
        verified = ledger_module.verify_ledger(self.ledger)
        self.assertEqual(verified["status"], "PASS")
        self.assertEqual(verified["event_count"], 2)
        rows = [json.loads(line) for line in self.ledger.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(rows[0]["event_type"], "ledger_cutover")
        self.assertEqual(rows[0]["previous_hash"], ledger_module.GENESIS)
        self.assertEqual(rows[1]["event_type"], "forward_migration")
        self.assertEqual(rows[1]["previous_hash"], rows[0]["event_hash"])
        self.assertEqual(rows[1]["event_hash"], ledger_module.event_hash(rows[1]))

    def test_rejects_forward_event_before_approved_cutover(self):
        self.set_forward_event()
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "first ledger event"):
            ledger_module.append_event(self.ledger, self.event_path)

    def test_rejects_a_second_cutover(self):
        self.append_cutover()
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "only be the first"):
            ledger_module.append_event(self.ledger, self.event_path)

    def test_detects_tampered_ledger_line(self):
        self.append_cutover()
        row = json.loads(self.ledger.read_text(encoding="utf-8"))
        row["operator"] = "tampered"
        self.ledger.write_text(json.dumps(row) + "\n", encoding="utf-8")
        with self.assertRaisesRegex(ledger_module.LedgerError, "event hash mismatch"):
            ledger_module.verify_ledger(self.ledger)

    def test_detects_baseline_artifact_change(self):
        self.append_cutover()
        self.baseline.write_text("changed baseline\n", encoding="utf-8")
        with self.assertRaisesRegex(ledger_module.LedgerError, "SHA-256"):
            ledger_module.verify_ledger(self.ledger)

    def test_rollback_must_reference_a_prior_forward_event(self):
        self.append_cutover()
        self.set_forward_event()
        self.write_event()
        forward_result = ledger_module.append_event(self.ledger, self.event_path)
        self.event.update({
            "event_type": "rollback",
            "migration_file": "supabase/migrations/0001_test_rollback.sql",
            "migration_sha256": self.digest(self.rollback),
            "invocation": "psql -v ON_ERROR_STOP=1 -f supabase/migrations/0001_test_rollback.sql",
            "started_at": "2026-12-21T02:02:00+00:00",
            "completed_at": "2026-12-21T02:02:01+00:00",
            "transaction_outcome": "COMMIT",
            "structural_validation": "PASS",
            "functional_validation": "PASS",
            "paired_forward_event_id": "unknown-forward-event"
        })
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "existing forward_migration"):
            ledger_module.append_event(self.ledger, self.event_path)
        self.event["paired_forward_event_id"] = forward_result["event_id"]
        self.write_event()
        ledger_module.append_event(self.ledger, self.event_path)
        verified = ledger_module.verify_ledger(self.ledger)
        self.assertEqual(verified["status"], "PASS")
        self.assertEqual(verified["event_count"], 3)

    def test_rejects_non_sandbox_and_remote_database_targets(self):
        self.event["environment"] = "production"
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "only Sandbox"):
            ledger_module.append_event(self.ledger, self.event_path)
        self.event["environment"] = "sandbox-test"
        self.event["host"] = "db.example.com"
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "loopback"):
            ledger_module.append_event(self.ledger, self.event_path)

    def test_rejects_secret_bearing_invocation(self):
        self.event["invocation"] = "psql postgresql://admin:supersecret@127.0.0.1/db"
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "contain a secret"):
            ledger_module.append_event(self.ledger, self.event_path)

    def test_requires_independent_reviewer_and_evidence_artifact(self):
        self.event["reviewer"] = self.event["operator"]
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "must be different"):
            ledger_module.append_event(self.ledger, self.event_path)
        self.event["reviewer"] = "synthetic-test-reviewer"
        self.event["evidence_artifacts"] = []
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "at least one evidence"):
            ledger_module.append_event(self.ledger, self.event_path)

    def test_verifier_rejects_ledger_without_first_cutover_even_if_rehashed(self):
        self.set_forward_event()
        self.write_event()
        self.ledger.parent.mkdir(parents=True, exist_ok=True)
        row = dict(self.event)
        row.update({"event_id": "synthetic-event", "recorded_at": "2026-12-21T02:00:00+00:00",
                    "previous_hash": ledger_module.GENESIS})
        row["event_hash"] = ledger_module.event_hash(row)
        self.ledger.write_text(json.dumps(row) + "\n", encoding="utf-8")
        with self.assertRaisesRegex(ledger_module.LedgerError, "first ledger event"):
            ledger_module.verify_ledger(self.ledger)

    def test_rejects_migration_hash_mismatch_and_unoffset_timestamps(self):
        self.set_forward_event()
        self.event["migration_sha256"] = "0" * 64
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "SHA-256"):
            ledger_module.append_event(self.ledger, self.event_path)
        self.event["migration_sha256"] = self.digest(self.migration)
        self.event["started_at"] = "2026-12-21T02:00:00"
        self.write_event()
        with self.assertRaisesRegex(ledger_module.LedgerError, "UTC offset"):
            ledger_module.append_event(self.ledger, self.event_path)


if __name__ == "__main__":
    unittest.main(verbosity=2)
