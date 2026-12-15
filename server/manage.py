"""Run locally on the server. Never expose this tool over HTTP."""
import argparse
import gzip
import os
import shutil
import sqlite3
import tempfile
from datetime import datetime, timezone
from contextlib import closing
from pathlib import Path

from .app import Repository
from .knowledge_sync import (
    UNINDEXED_LIBRARIES, IndexMismatch, index_knowledge_payload, update_knowledge_ready, write_knowledge_index,
)
from .preferences import read_master_key


def index_knowledge(repo):
    with repo.connection() as db:
        pending = db.execute(UNINDEXED_LIBRARIES).fetchall()
    indexed, skipped = 0, 0
    failed = []
    for user_id, key, version in pending:
        with repo.connection() as db:
            row = db.execute("SELECT payload, hash FROM documents WHERE user_id=? AND key=? AND version=?",
                             (user_id, key, version)).fetchone()
        if row is None:
            continue
        try:
            index = index_knowledge_payload(row["payload"])
        except (IndexMismatch, RecursionError):
            failed.append(key)
            continue
        with repo.connection(True) as db:
            current = db.execute("SELECT version FROM documents WHERE user_id=? AND key=?",
                                 (user_id, key)).fetchone()
            if current is None or current["version"] != version:
                continue
            write_knowledge_index(db, user_id, key, version, row["hash"], index)
        indexed += int(index["indexed"])
        skipped += int(not index["indexed"])
    print(f"Indexed: {indexed}; skipped (cannot split): {skipped}; failed: {len(failed)}")
    for key in failed:
        print(f"Failed key: {key!r}")
    if failed:
        raise SystemExit(1)
    with repo.connection(True) as db:
        update_knowledge_ready(db)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", default=os.environ.get("SYNC_DATA_DIR", "/var/lib/novel-sync"))
    sub = parser.add_subparsers(dest="command", required=True)
    invite = sub.add_parser("invite")
    invite.add_argument("--admin", action="store_true")
    invite.add_argument("--uses", type=int, default=1)
    backup = sub.add_parser("backup")
    backup.add_argument("--directory", required=True)
    sub.add_parser("index-knowledge")
    sub.add_parser("purge-deleting")
    args = parser.parse_args()
    os.umask(0o077)
    repo = Repository(args.data_dir)
    if args.command == "invite":
        if not 1 <= args.uses <= 20:
            parser.error("uses must be between 1 and 20")
        print(repo.invite("admin" if args.admin else "user", uses=args.uses))
    elif args.command == "index-knowledge":
        index_knowledge(repo)
    elif args.command == "purge-deleting":
        repo.purge_deleting()
    elif args.command == "backup":
        directory = Path(args.directory)
        directory.mkdir(parents=True, exist_ok=True)
        name = "sync-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + ".sqlite3.gz"
        with tempfile.TemporaryDirectory(dir=directory) as temporary:
            snapshot = Path(temporary) / "snapshot.sqlite3"
            with closing(sqlite3.connect(repo.path)) as source, closing(sqlite3.connect(snapshot)) as target:
                source.backup(target)
                if target.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise RuntimeError("Backup integrity check failed")
                master = read_master_key(repo.directory, target)
            pending = directory / (name + ".tmp")
            with snapshot.open("rb") as source, gzip.open(pending, "wb") as target:
                shutil.copyfileobj(source, target)
            # Publish the matching secret sidecar before marking SQLite ready.
            # The key never appears in console output or inside the database.
            if master is not None:
                key_pending = Path(temporary) / "preferences-key"
                key_pending.write_bytes(master)
                os.chmod(key_pending, 0o600)
                key_pending.replace(directory / (name + ".preferences-key"))
            with repo.connection(True):
                if repo.purged_accounts_path.exists():
                    purged_pending = Path(temporary) / repo.purged_accounts_path.name
                    shutil.copyfile(repo.purged_accounts_path, purged_pending)
                    purged_pending.replace(directory / (name + ".purged-accounts.txt"))
            pending.replace(directory / name)
        for old in sorted(directory.glob("sync-*.sqlite3.gz"))[:-3]:
            old.unlink()
            (directory / (old.name + ".preferences-key")).unlink(missing_ok=True)
            (directory / (old.name + ".purged-accounts.txt")).unlink(missing_ok=True)
        print(str(directory / name))


if __name__ == "__main__":
    main()
