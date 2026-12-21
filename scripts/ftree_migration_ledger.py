#!/usr/bin/env python3
"""Append-only, hash-chained prospective migration evidence ledger.

This records future Sandbox execution events only. It cannot reconstruct or
certify historical Production migration order or prevent privileged tampering.
"""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from datetime import datetime, timezone
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
GENESIS = "0" * 64
HEX_256 = re.compile(r"^[0-9a-f]{64}$")
SECRET_PATTERNS = (
    re.compile(r"://[^/\s:@]+:[^/@\s]+@"),
    re.compile(r"\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+", re.I),
    re.compile(r"\bBearer\s+\S+", re.I),
)
REQUIRED = {
    "event_type", "migration_file", "migration_sha256", "environment",
    "database_name", "host", "port", "postgres_version", "invocation",
    "started_at", "completed_at", "exit_status", "transaction_outcome",
    "structural_validation", "functional_validation", "operator", "reviewer",
    "evidence_artifacts",
}


class LedgerError(ValueError):
    pass


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def inside_root(relative: str, *, must_exist: bool = True) -> Path:
    candidate = (ROOT / relative).resolve()
    if candidate == ROOT or ROOT not in candidate.parents:
        raise LedgerError(f"path must remain inside Sandbox: {relative}")
    if must_exist and not candidate.is_file():
        raise LedgerError(f"file not found inside Sandbox: {relative}")
    return candidate


def parse_timestamp(value: str, field: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, ValueError) as exc:
        raise LedgerError(f"{field} must be an ISO-8601 timestamp") from exc
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise LedgerError(f"{field} must include a UTC offset")
    return parsed


def canonical_bytes(record: dict) -> bytes:
    return json.dumps(
        record, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")


def validate_event(event: dict) -> dict:
    missing = sorted(REQUIRED - event.keys())
    if missing:
        raise LedgerError("missing required fields: " + ", ".join(missing))
    if event["event_type"] not in {"ledger_cutover", "forward_migration", "rollback"}:
        raise LedgerError("event_type must be ledger_cutover, forward_migration or rollback")
    if not str(event["environment"]).lower().startswith("sandbox"):
        raise LedgerError("only Sandbox environment events may be recorded")
    if event["host"] not in {"127.0.0.1", "localhost", "::1"}:
        raise LedgerError("ledger recorder accepts loopback database hosts only")
    if not isinstance(event["port"], int) or not 1 <= event["port"] <= 65535:
        raise LedgerError("port must be an integer from 1 to 65535")
    if not isinstance(event["exit_status"], int):
        raise LedgerError("exit_status must be an integer")
    if event["transaction_outcome"] not in {"COMMIT", "ROLLBACK", "UNKNOWN"}:
        raise LedgerError("invalid transaction_outcome")
    for field in ("structural_validation", "functional_validation"):
        if event[field] not in {"PASS", "FAIL", "NOT_RUN"}:
            raise LedgerError(f"invalid {field}")
    if not HEX_256.fullmatch(str(event["migration_sha256"])):
        raise LedgerError("migration_sha256 must be a lowercase SHA-256 digest")
    started = parse_timestamp(event["started_at"], "started_at")
    completed = parse_timestamp(event["completed_at"], "completed_at")
    if completed < started:
        raise LedgerError("completed_at must not precede started_at")
    invocation = str(event["invocation"])
    if not invocation.strip() or any(pattern.search(invocation) for pattern in SECRET_PATTERNS):
        raise LedgerError("invocation is empty or appears to contain a secret")
    for field in ("database_name", "postgres_version", "operator", "reviewer"):
        if not str(event[field]).strip():
            raise LedgerError(f"{field} must be non-empty")
    if event["operator"].strip() == event["reviewer"].strip():
        raise LedgerError("operator and independent reviewer must be different")
    migration = inside_root(str(event["migration_file"]))
    actual_migration_hash = sha256_file(migration)
    if actual_migration_hash != event["migration_sha256"]:
        raise LedgerError("migration file SHA-256 does not match supplied digest")
    if event["event_type"] == "rollback":
        paired = event.get("paired_forward_event_id")
        if not isinstance(paired, str) or not paired.strip():
            raise LedgerError("rollback event requires paired_forward_event_id")
    elif "paired_forward_event_id" in event:
        raise LedgerError("paired_forward_event_id is only valid for rollback events")
    if event["event_type"] == "ledger_cutover":
        if event["transaction_outcome"] != "UNKNOWN" or event["exit_status"] != 0:
            raise LedgerError("ledger_cutover must use UNKNOWN transaction outcome and exit_status 0")
        if event["structural_validation"] != "NOT_RUN" or event["functional_validation"] != "NOT_RUN":
            raise LedgerError("ledger_cutover validations must be NOT_RUN")
    artifacts = event["evidence_artifacts"]
    if not isinstance(artifacts, list) or not artifacts:
        raise LedgerError("at least one evidence artifact is required")
    if not isinstance(artifacts, list):
        raise LedgerError("evidence_artifacts must be a list")
    normalized_artifacts = []
    for artifact in artifacts:
        if not isinstance(artifact, dict) or set(artifact) != {"path", "sha256"}:
            raise LedgerError("each evidence artifact requires exactly path and sha256")
        if not HEX_256.fullmatch(str(artifact["sha256"])):
            raise LedgerError("evidence artifact sha256 must be a lowercase SHA-256 digest")
        artifact_path = inside_root(str(artifact["path"]))
        if sha256_file(artifact_path) != artifact["sha256"]:
            raise LedgerError(f"evidence artifact hash mismatch: {artifact['path']}")
        normalized_artifacts.append({"path": str(artifact["path"]), "sha256": artifact["sha256"]})
    event = dict(event)
    event["evidence_artifacts"] = normalized_artifacts
    return event


def event_hash(record: dict) -> str:
    unsigned = {key: value for key, value in record.items() if key != "event_hash"}
    return hashlib.sha256(canonical_bytes(unsigned)).hexdigest()


def verify_ledger(ledger: Path) -> dict:
    if not ledger.exists():
        return {"status": "PASS", "event_count": 0, "last_hash": GENESIS, "empty": True}
    previous = GENESIS
    count = 0
    forward_ids: set[str] = set()
    with ledger.open("r", encoding="utf-8") as stream:
        for line_number, line in enumerate(stream, start=1):
            if not line.strip():
                raise LedgerError(f"blank line at ledger line {line_number}")
            try:
                record = json.loads(line)
            except json.JSONDecodeError as exc:
                raise LedgerError(f"invalid JSON at ledger line {line_number}") from exc
            if count == 0 and record.get("event_type") != "ledger_cutover":
                raise LedgerError("first ledger event must be an approved ledger_cutover")
            if count > 0 and record.get("event_type") == "ledger_cutover":
                raise LedgerError("ledger_cutover can only be the first event")
            if record.get("previous_hash") != previous:
                raise LedgerError(f"hash-chain predecessor mismatch at line {line_number}")
            if record.get("event_hash") != event_hash(record):
                raise LedgerError(f"event hash mismatch at line {line_number}")
            event_fields = {key: value for key, value in record.items()
                            if key not in {"event_id", "recorded_at", "previous_hash", "event_hash"}}
            validate_event(event_fields)
            if record.get("event_type") == "rollback" and record.get("paired_forward_event_id") not in forward_ids:
                raise LedgerError(f"rollback forward-event reference is invalid at line {line_number}")
            if record.get("event_type") == "forward_migration":
                forward_ids.add(record.get("event_id"))
            previous = record["event_hash"]
            count += 1
    return {"status": "PASS", "event_count": count, "last_hash": previous, "empty": count == 0}


def append_event(ledger: Path, event_path: Path) -> dict:
    event = json.loads(event_path.read_text(encoding="utf-8"))
    event = validate_event(event)
    ledger.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(ledger, os.O_CREAT | os.O_RDWR | os.O_APPEND, 0o600)
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "r+", encoding="utf-8") as stream:
        fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
        current = verify_ledger(ledger)
        if current["event_count"] == 0 and event["event_type"] != "ledger_cutover":
            raise LedgerError("first ledger event must be an approved ledger_cutover")
        if current["event_count"] > 0 and event["event_type"] == "ledger_cutover":
            raise LedgerError("ledger_cutover can only be the first event")
        if event["event_type"] == "rollback":
            prior_records = [json.loads(line) for line in ledger.read_text(encoding="utf-8").splitlines()]
            forward_ids = {row["event_id"] for row in prior_records if row.get("event_type") == "forward_migration"}
            if event["paired_forward_event_id"] not in forward_ids:
                raise LedgerError("rollback must reference an existing forward_migration event_id")
        record = {
            **event,
            "event_id": str(uuid4()),
            "recorded_at": datetime.now(timezone.utc).isoformat(),
            "previous_hash": current["last_hash"],
        }
        record["event_hash"] = event_hash(record)
        stream.seek(0, os.SEEK_END)
        stream.write(json.dumps(record, sort_keys=True, ensure_ascii=False) + "\n")
        stream.flush()
        os.fsync(stream.fileno())
        fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
    return {"status": "APPENDED", "event_id": record["event_id"],
            "event_hash": record["event_hash"], "ledger": str(ledger.relative_to(ROOT))}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    append = sub.add_parser("append", help="append a validated future Sandbox event")
    append.add_argument("--ledger", required=True, help="ledger path relative to Sandbox")
    append.add_argument("--event", required=True, help="event JSON path relative to Sandbox")
    verify = sub.add_parser("verify", help="verify chain, migration and evidence hashes")
    verify.add_argument("--ledger", required=True, help="ledger path relative to Sandbox")
    args = parser.parse_args()
    try:
        ledger = inside_root(args.ledger, must_exist=False)
        if args.command == "append":
            event_path = inside_root(args.event)
            result = append_event(ledger, event_path)
        else:
            result = verify_ledger(ledger)
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0
    except (LedgerError, OSError, json.JSONDecodeError) as exc:
        print(json.dumps({"status": "FAIL", "error": str(exc)}, indent=2), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
