"""Account-isolated sync. Credentials are accepted only in opaque encrypted envelopes."""
import hashlib
import ipaddress
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers
from server.knowledge_sync import (
    INDEX_SCHEMA, IndexMismatch, assemble_knowledge_payload, clear_expired_uploads,
    index_knowledge_payload, read_knowledge_part, update_knowledge_ready, write_knowledge_index,
)
from server.mailer import mailer_from_env
from server.preferences import mount_preferences

VERSION = "1.0.7"
MAX_BODY = 64 * 1024 * 1024
MAX_DOCUMENT = 50 * 1024 * 1024
MAX_ACCOUNT_UPLOADS = 256 * 1024**2
MAX_GLOBAL_UPLOADS = 4 * 1024**3
UPLOAD_SECONDS = 86400
DEFAULT_QUOTA = 100 * 1024 * 1024
SESSION_SECONDS = 30 * 86400
WEB_ORIGINS = ("https://mobish.cn", "https://app.mobish.cn")
MIN_PASSWORD_LENGTH = 6
PASSWORDS = PasswordHasher(time_cost=2, memory_cost=32768, parallelism=1)
DUMMY_PASSWORD = PASSWORDS.hash(secrets.token_urlsafe(32))


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def fail(status, detail):
    raise HTTPException(status_code=status, detail=detail)


def checked_text(body, name, minimum=1, maximum=200):
    value = body.get(name)
    if not isinstance(value, str) or not minimum <= len(value) <= maximum:
        fail(400, f"Invalid {name}")
    return value


class Repository:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path = self.directory / "sync.sqlite3"
        self.purged_accounts_path = self.directory / "purged-accounts.txt"
        with self.connection() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS users(
                  id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL,
                  password_hash TEXT NOT NULL, recovery_hash TEXT NOT NULL,
                  role TEXT NOT NULL, quota INTEGER NOT NULL, created REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS sessions(
                  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires REAL NOT NULL);
                CREATE INDEX IF NOT EXISTS session_user ON sessions(user_id);
                CREATE TABLE IF NOT EXISTS invites(
                  hash TEXT PRIMARY KEY, role TEXT NOT NULL, remaining INTEGER NOT NULL,
                  expires REAL NOT NULL, created_by TEXT, created REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS documents(
                  user_id TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL,
                  payload TEXT, hash TEXT, bytes INTEGER NOT NULL, updated REAL NOT NULL,
                  PRIMARY KEY(user_id,key));
                CREATE TABLE IF NOT EXISTS limits(
                  key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS account_preferences(
                  user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, payload TEXT NOT NULL,
                  hash TEXT NOT NULL, bytes INTEGER NOT NULL, updated REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS server_settings(
                  key TEXT PRIMARY KEY, value TEXT NOT NULL);
            """)
            db.executescript(INDEX_SCHEMA)
            db.execute("INSERT OR IGNORE INTO server_settings(key, value) VALUES('instance_id', ?)", (secrets.token_hex(16),))
            self.instance_id = db.execute("SELECT value FROM server_settings WHERE key='instance_id'").fetchone()["value"]
        self.migrate_accounts()
        with self.connection(True) as db:
            if self.purged_accounts_path.exists():
                with self.purged_accounts_path.open(encoding="ascii") as log:
                    for line in log:
                        user_id, _ = line.split()
                        user = db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
                        if user is not None:
                            self.purge_account_in(db, user)

    @staticmethod
    def purge_account_in(db, user):
        user_id = user["id"]
        # Removing knowledge_index cascades to knowledge_parts.
        for table in ("documents", "account_preferences", "knowledge_index", "knowledge_upload_parts",
                      "email_codes", "sessions", "web_sessions"):
            db.execute(f"DELETE FROM {table} WHERE user_id=?", (user_id,))
        db.execute("UPDATE invites SET remaining=0 WHERE created_by=?", (user_id,))

        prefixes = ("account:me:", "account:delete:", "account:delete-cancel:")
        keys = [prefix + user_id for prefix in (
            "invite:", "password:", "push:", "knowledge-upload:", "preferences:", "preferences-key:",
            "web:logout:", "account:sessions:", "account:revoke:", *prefixes,
        )]
        username_hash = digest(user["username"])
        keys.extend(("login-user:" + username_hash, "account:login:" + username_hash))
        if user["email"] is not None:
            email_hash = digest(user["email"])
            keys.extend(prefix + email_hash for prefix in (
                "account:login:", "account:register:email:", "account:email-send:",
                "account:email-send:cooldown:", "account:email-verify:", "account:forgot:",
                "account:reset:", *prefixes,
            ))
        db.executemany("DELETE FROM limits WHERE key=?", ((key,) for key in keys))
        db.execute("DELETE FROM users WHERE id=?", (user_id,))

    def purge_deleting(self):
        with self.connection(True) as db:
            now = time.time()
            users = db.execute("SELECT * FROM users WHERE status='deleting' AND delete_at<=?", (now,)).fetchall()
            if not users:
                return
            for user in users:
                self.purge_account_in(db, user)
            # Persist the deletion records before committing so a restored snapshot can be replayed.
            with self.purged_accounts_path.open("a", encoding="ascii") as log:
                log.writelines(f"{user['id']} {now}\n" for user in users)
                log.flush()
                os.fsync(log.fileno())
            if os.name != "nt":
                directory_fd = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(directory_fd)
                finally:
                    os.close(directory_fd)

    def migrate_accounts(self):
        with self.connection(True) as db:
            if db.execute("PRAGMA user_version").fetchone()[0] >= 1:
                return
            for statement in (
                "ALTER TABLE users ADD COLUMN email TEXT COLLATE NOCASE",
                "ALTER TABLE users ADD COLUMN email_verified_at REAL",
                "ALTER TABLE users ADD COLUMN email_required INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'",
                "ALTER TABLE users ADD COLUMN delete_at REAL",
                "ALTER TABLE users ADD COLUMN last_login_at REAL",
                "CREATE UNIQUE INDEX users_email ON users(email)",
                "ALTER TABLE sessions ADD COLUMN session_id TEXT",
                "ALTER TABLE sessions ADD COLUMN device_name TEXT",
                "ALTER TABLE sessions ADD COLUMN created REAL",
                "CREATE UNIQUE INDEX sessions_id ON sessions(session_id)",
                """CREATE TABLE email_codes(
                    user_id TEXT NOT NULL, purpose TEXT NOT NULL, email TEXT NOT NULL,
                    code_hash TEXT NOT NULL, expires REAL NOT NULL, attempts INTEGER NOT NULL,
                    created REAL NOT NULL, PRIMARY KEY(user_id,purpose))""",
                """CREATE TABLE web_sessions(
                    hash TEXT PRIMARY KEY, session_id TEXT UNIQUE NOT NULL, user_id TEXT NOT NULL,
                    csrf_hash TEXT NOT NULL, created REAL NOT NULL, expires REAL NOT NULL)""",
                "CREATE INDEX web_session_user ON web_sessions(user_id)",
            ):
                db.execute(statement)
            db.execute("UPDATE sessions SET session_id=lower(hex(randomblob(16))), created=expires-?",
                       (SESSION_SECONDS,))
            db.execute("PRAGMA user_version=1")

    @contextmanager
    def connection(self, transaction=False):
        db = sqlite3.connect(self.path, timeout=20, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA busy_timeout=20000")
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA synchronous=FULL")
            db.execute("PRAGMA foreign_keys=ON")
            if transaction:
                db.execute("BEGIN IMMEDIATE")
            yield db
            if transaction:
                db.execute("COMMIT")
        except BaseException:
            if transaction and db.in_transaction:
                db.execute("ROLLBACK")
            raise
        finally:
            db.close()

    def rate(self, key, count, seconds, detail="Too many requests; try later"):
        with self.connection(True) as db:
            self.rate_in(db, key, count, seconds, detail)

    @staticmethod
    def rate_in(db, key, count, seconds, detail):
        now = time.time()
        db.execute("DELETE FROM limits WHERE expires < ?", (now,))
        row = db.execute("SELECT * FROM limits WHERE key=?", (key,)).fetchone()
        if row and row["attempts"] >= count:
            fail(429, detail)
        db.execute("""INSERT INTO limits VALUES(?,1,?) ON CONFLICT(key)
                   DO UPDATE SET attempts=attempts+1""", (key, now + seconds))

    def invite(self, role="user", uses=1, days=7, creator=None):
        with self.connection(True) as db:
            return self.invite_in(db, role, uses, days, creator)

    @staticmethod
    def invite_in(db, role="user", uses=1, days=7, creator=None):
        code = secrets.token_urlsafe(24)
        db.execute("INSERT INTO invites VALUES(?,?,?,?,?,?)",
                   (digest(code), role, uses, time.time() + days * 86400, creator, time.time()))
        return code

    def session(self, db, user, device_name=None):
        now = time.time()
        db.execute("DELETE FROM sessions WHERE expires < ?", (now,))
        # Keep the most recent eight device sessions.
        older = db.execute("SELECT hash FROM sessions WHERE user_id=? ORDER BY expires DESC LIMIT -1 OFFSET 7",
                           (user["id"],)).fetchall()
        for row in older:
            db.execute("DELETE FROM sessions WHERE hash=?", (row["hash"],))
        token = secrets.token_urlsafe(40)
        db.execute("INSERT INTO sessions(hash,user_id,expires,session_id,device_name,created) VALUES(?,?,?,?,?,?)",
                   (digest(token), user["id"], now + SESSION_SECONDS, secrets.token_hex(16), device_name, now))
        return {"token": token, "expiresAt": int((now + SESSION_SECONDS) * 1000),
                "user": self.public_user(db, user)}

    @staticmethod
    def public_user(db, user):
        used = db.execute("SELECT COALESCE(SUM(bytes),0) FROM documents WHERE user_id=?", (user["id"],)).fetchone()[0]
        used += db.execute("SELECT COALESCE(SUM(bytes),0) FROM account_preferences WHERE user_id=?", (user["id"],)).fetchone()[0]
        return {"id": user["id"], "username": user["username"], "role": user["role"],
                "quotaBytes": user["quota"], "usedBytes": used}

    @staticmethod
    def revoke_password_credentials(db, user_id):
        db.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
        db.execute("DELETE FROM web_sessions WHERE user_id=?", (user_id,))
        db.execute("DELETE FROM email_codes WHERE user_id=? AND purpose='reset'", (user_id,))

    @staticmethod
    def require_active(user):
        if user["status"] == "deleting":
            fail(403, "ACCOUNT_DELETING")

    def sync_user(self, request, *, write=True):
        with self.connection() as db:
            return self.sync_user_in(db, request, write=write)

    def sync_user_in(self, db, request, *, write=True):
        user, _ = self.authenticate_in(db, request)
        if write:
            self.require_active(user)
        if user["email_required"] and user["email_verified_at"] is None:
            fail(403, "EMAIL_VERIFICATION_REQUIRED")
        return user

    def authenticate(self, request):
        with self.connection() as db:
            return self.authenticate_in(db, request)

    @staticmethod
    def authenticate_in(db, request):
        header = request.headers.get("authorization", "")
        if not header.startswith("Bearer ") or len(header) > 200:
            fail(401, "Sign in required")
        token_hash = digest(header[7:])
        user = db.execute("""SELECT users.*, sessions.session_id FROM sessions
                           JOIN users ON users.id=sessions.user_id
                           WHERE sessions.hash=? AND sessions.expires>?""", (token_hash, time.time())).fetchone()
        if not user:
            fail(401, "Session expired")
        return dict(user), token_hash


async def read_body(request, limit):
    if request.headers.get("content-encoding", "identity") != "identity":
        fail(415, "Compressed requests are not supported")
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > limit:
            fail(413, "Request too large")
    return data


async def body_json(request, invalid_json="Invalid JSON", invalid_object="Expected JSON object"):
    data = await read_body(request, MAX_BODY)
    try:
        body = json.loads(data)
    except (ValueError, RecursionError):
        fail(400, invalid_json)
    if not isinstance(body, dict):
        fail(400, invalid_object)
    return body


def remote_ip(request):
    host = request.client.host if request.client else "unknown"
    if host in ("127.0.0.1", "::1"):
        forwarded = request.headers.get("x-real-ip", "")
        try:
            return str(ipaddress.ip_address(forwarded))
        except ValueError:
            pass
    return host


def checked_key(key):
    if not isinstance(key, str) or not re.fullmatch(r"(novel|knowledge|inspiration):[^\x00-\x1f\x7f]{1,200}", key):
        fail(400, "Invalid document key")
    return key


def record(row, payload=True):
    result = {"key": row["key"], "version": row["version"], "hash": row["hash"],
              "bytes": row["bytes"], "updatedAt": int(row["updated"] * 1000)}
    if payload:
        result["payload"] = row["payload"]
    return result


def validate_document(key, payload):
    try:
        parsed = json.loads(payload)
    except (ValueError, RecursionError):
        fail(400, "Invalid document JSON")
    kind, identifier = key.split(":", 1)
    if not isinstance(parsed, dict) or parsed.get("kind") != kind:
        fail(400, "Document kind mismatch")
    entity = parsed.get(kind)
    if not isinstance(entity, dict) or entity.get("id") != identifier:
        fail(400, "Document ID mismatch")
    return parsed


def current_document(db, user_id, key):
    return db.execute("SELECT * FROM documents WHERE user_id=? AND key=?", (user_id, key)).fetchone()


def check_base_version(current, version):
    if (current["version"] if current else 0) != version:
        fail(409, "Document changed on another device")


def save_document(db, user, key, version, payload, hashed, size, now, current, index=None):
    count = db.execute("SELECT COUNT(*) FROM documents WHERE user_id=?", (user["id"],)).fetchone()[0]
    if not current and count >= 2000:
        fail(413, "Document count quota exceeded")
    used = db.execute("SELECT COALESCE(SUM(bytes),0) FROM documents WHERE user_id=?", (user["id"],)).fetchone()[0]
    used += db.execute("SELECT COALESCE(SUM(bytes),0) FROM account_preferences WHERE user_id=?", (user["id"],)).fetchone()[0]
    delta = size - (current["bytes"] if current else 0)
    if used + delta > user["quota"]:
        fail(413, "Account storage quota exceeded")
    total = db.execute("SELECT COALESCE(SUM(bytes),0) FROM documents").fetchone()[0]
    total += db.execute("SELECT COALESCE(SUM(bytes),0) FROM account_preferences").fetchone()[0]
    if total + delta > int(os.environ.get("SYNC_GLOBAL_QUOTA", str(12 * 1024**3))):
        fail(507, "Server storage quota reached")
    next_version = version + 1
    db.execute("""INSERT INTO documents VALUES(?,?,?,?,?,?,?)
                ON CONFLICT(user_id,key) DO UPDATE SET
                version=excluded.version,payload=excluded.payload,hash=excluded.hash,
                bytes=excluded.bytes,updated=excluded.updated""",
               (user["id"], key, next_version, payload, hashed, size, now))
    if key.startswith("knowledge:"):
        write_knowledge_index(db, user["id"], key, next_version, hashed, index)
    return current_document(db, user["id"], key)


def sync_features(db):
    features = ["inspiration", "change-password", "preferences-v1", "preferences-account-key-v1"]
    if db.execute("SELECT 1 FROM server_settings WHERE key='knowledge_parts_ready' AND value='1'").fetchone():
        features.append("knowledge-parts-v1")
    return features


def checked_knowledge_key(value):
    key = checked_key(value)
    if not key.startswith("knowledge:"):
        fail(400, "Invalid knowledge key")
    return key


def checked_version(body, field):
    version = body.get(field)
    if type(version) is not int or version < 0:
        fail(400, "Invalid base version" if field == "baseVersion" else "Invalid version")
    return version


def checked_hash(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        fail(400, "Invalid hash")
    return value


def checked_hashes(value, limit=None):
    if not isinstance(value, list) or (limit is not None and len(value) > limit):
        fail(400, "Invalid hash list")
    return [checked_hash(item) for item in value]


def knowledge_head(db, user_id, key, version):
    row = db.execute("""SELECT d.version, d.payload IS NULL AS deleted, i.full_hash, i."indexed", i.metadata
                        FROM documents d LEFT JOIN knowledge_index i
                        ON (i.user_id, i.knowledge_key, i.version) = (d.user_id, d.key, d.version)
                        WHERE d.user_id=? AND d.key=?""", (user_id, key)).fetchone()
    if row is None:
        fail(404, "Knowledge library not found")
    if row["version"] != version:
        fail(409, "Document changed on another device")
    if row["deleted"]:
        fail(404, "Knowledge library not found")
    if not row["indexed"]:
        fail(409, "Knowledge library is not indexed")
    return row


def available_knowledge_parts(db, user_id, key):
    current = db.execute("""SELECT p.hash, p.offset, p.bytes FROM knowledge_parts p JOIN documents d
                            ON (p.user_id, p.knowledge_key, p.version) = (d.user_id, d.key, d.version)
                            WHERE p.user_id=? AND p.knowledge_key=? AND d.payload IS NOT NULL""",
                         (user_id, key))
    staged = db.execute("""SELECT hash, bytes FROM knowledge_upload_parts
                           WHERE user_id=? AND knowledge_key=? AND expires>?""",
                        (user_id, key, time.time()))
    return {row["hash"]: row for row in current}, {row["hash"]: row for row in staged}


def index_for_write(payload):
    try:
        return index_knowledge_payload(payload)
    except IndexMismatch:
        fail(500, "Knowledge payload did not round-trip")


def index_for_legacy_push(payload):
    # Released clients must keep writing whatever they could write before: an unsplittable
    # library is stored without parts, and new clients fall back to a full pull for it.
    try:
        return index_knowledge_payload(payload)
    except IndexMismatch:
        return {"indexed": False}


class SyncCORS:
    def __init__(self, app):
        methods = ["GET", "POST", "PUT"]
        headers = ["Authorization", "Content-Type"]
        self.web = CORSMiddleware(app, allow_origins=WEB_ORIGINS, allow_methods=methods,
                                  allow_headers=[*headers, "X-CSRF-Token"], allow_credentials=True)
        self.desktop = CORSMiddleware(app, allow_origins=[
            "null",
            "http://localhost:5173", "http://127.0.0.1:5173",
            "http://localhost:5174", "http://127.0.0.1:5174",
            "http://localhost:5180", "http://127.0.0.1:5180",
        ], allow_methods=methods, allow_headers=headers)

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and Headers(scope=scope).get("origin") in WEB_ORIGINS:
            await self.web(scope, receive, send)
        else:
            await self.desktop(scope, receive, send)


def create_app(data_dir=None, mailer=None):
    from server.accounts import mount_accounts

    repo = Repository(data_dir or os.environ.get("SYNC_DATA_DIR", "/var/lib/novel-sync"))
    with repo.connection(True) as db:
        clear_expired_uploads(db, time.time())
        update_knowledge_ready(db)
    app = FastAPI(title="Novel Writer Sync", version=VERSION, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.repo = repo
    app.add_middleware(SyncCORS)

    @app.middleware("http")
    async def security_headers(request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.get("/v1/health")
    def health():
        with repo.connection() as db:
            return {"ok": True, "version": VERSION, "protocol": 1, "instanceId": repo.instance_id,
                    "features": sync_features(db) + ["email-account-v1", "web-session-v1", "session-management-v1",
                                                     "account-deletion-v1"]}

    @app.post("/v1/auth/register")
    async def register(request: Request):
        repo.rate("register:" + remote_ip(request), 10, 3600)
        body = await body_json(request)
        username = checked_text(body, "username", 3, 32).lower()
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,31}", username):
            fail(400, "Username must use 3-32 letters, numbers, underscores or hyphens")
        password = checked_text(body, "password", MIN_PASSWORD_LENGTH, 256)
        invitation = checked_text(body, "invite", 10, 100)
        with repo.connection() as db:
            invite = db.execute("SELECT * FROM invites WHERE hash=? AND remaining>0 AND expires>?",
                                (digest(invitation), time.time())).fetchone()
        if not invite:
            fail(403, "Invalid or expired invitation")
        hashed = PASSWORDS.hash(password)
        recovery = secrets.token_urlsafe(32)
        with repo.connection(True) as db:
            if db.execute("SELECT COUNT(*) FROM users").fetchone()[0] >= int(os.environ.get("SYNC_MAX_USERS", "300")):
                fail(503, "Registration capacity reached")
            invite = db.execute("SELECT * FROM invites WHERE hash=? AND remaining>0 AND expires>?",
                                (digest(invitation), time.time())).fetchone()
            if not invite:
                fail(403, "Invalid or expired invitation")
            if db.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
                fail(409, "Username already exists")
            uid = secrets.token_hex(16)
            db.execute("INSERT INTO users(id,username,password_hash,recovery_hash,role,quota,created) VALUES(?,?,?,?,?,?,?)",
                       (uid, username, hashed, digest(recovery), invite["role"], DEFAULT_QUOTA, time.time()))
            db.execute("UPDATE invites SET remaining=remaining-1 WHERE hash=?", (digest(invitation),))
            user = db.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
            return {**repo.session(db, user), "recoveryCode": recovery}

    @app.post("/v1/auth/login")
    async def login(request: Request):
        repo.rate("login-ip:" + remote_ip(request), 30, 900)
        body = await body_json(request)
        username = checked_text(body, "username", 3, 32).lower()
        password = checked_text(body, "password", 1, 256)
        repo.rate("login-user:" + digest(username), 30, 900)
        with repo.connection() as db:
            user = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
        try:
            PASSWORDS.verify(user["password_hash"] if user else DUMMY_PASSWORD, password)
        except VerificationError:
            fail(401, "Incorrect username or password")
        if not user:
            fail(401, "Incorrect username or password")
        with repo.connection(True) as db:
            # A simultaneous reset must invalidate an in-flight login.
            current = db.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
            if not current or current["password_hash"] != user["password_hash"]:
                fail(401, "Please sign in again")
            return repo.session(db, current)

    @app.post("/v1/auth/logout")
    def logout(request: Request):
        _, token_hash = repo.authenticate(request)
        with repo.connection(True) as db:
            db.execute("DELETE FROM sessions WHERE hash=?", (token_hash,))
        return {"ok": True}

    @app.get("/v1/auth/me")
    def me(request: Request):
        user, _ = repo.authenticate(request)
        with repo.connection() as db:
            return repo.public_user(db, user)

    @app.post("/v1/auth/recover")
    async def recover(request: Request):
        repo.rate("recover:" + remote_ip(request), 5, 3600)
        body = await body_json(request)
        username = checked_text(body, "username", 3, 32).lower()
        code = checked_text(body, "recoveryCode", 10, 100)
        password = checked_text(body, "password", MIN_PASSWORD_LENGTH, 256)
        hashed = PASSWORDS.hash(password)
        next_code = secrets.token_urlsafe(32)
        with repo.connection(True) as db:
            user = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
            if not user or not secrets.compare_digest(user["recovery_hash"], digest(code)):
                fail(403, "Invalid recovery details")
            repo.require_active(user)
            db.execute("UPDATE users SET password_hash=?,recovery_hash=? WHERE id=?",
                       (hashed, digest(next_code), user["id"]))
            repo.revoke_password_credentials(db, user["id"])
        return {"ok": True, "recoveryCode": next_code}

    @app.post("/v1/admin/invites")
    async def invitations(request: Request):
        user, _ = repo.authenticate(request)
        repo.require_active(user)
        if user["role"] != "admin":
            fail(403, "Administrator required")
        repo.rate("invite:" + user["id"], 30, 3600)
        body = await body_json(request)
        uses = body.get("uses", 1)
        if type(uses) is not int or not 1 <= uses <= 20:
            fail(400, "Invalid invitation uses")
        with repo.connection(True) as db:
            user, _ = repo.authenticate_in(db, request)
            repo.require_active(user)
            code = repo.invite_in(db, uses=uses, creator=user["id"])
        return {"code": code, "uses": uses, "expiresInDays": 7}

    @app.post("/v1/auth/password")
    async def change_password(request: Request):
        user, token_hash = repo.authenticate(request)
        repo.require_active(user)
        repo.rate("password:" + user["id"], 10, 900)
        body = await body_json(request)
        current_password = checked_text(body, "currentPassword", 1, 256)
        new_password = checked_text(body, "password", MIN_PASSWORD_LENGTH, 256)
        try:
            PASSWORDS.verify(user["password_hash"], current_password)
        except VerificationError:
            fail(403, "Current password is incorrect")
        if new_password == current_password:
            fail(400, "New password must be different")
        hashed = PASSWORDS.hash(new_password)
        with repo.connection(True) as db:
            current = db.execute("SELECT password_hash,status FROM users WHERE id=?", (user["id"],)).fetchone()
            valid_session = db.execute("SELECT 1 FROM sessions WHERE hash=? AND expires>?",
                                       (token_hash, time.time())).fetchone()
            if not current or current["password_hash"] != user["password_hash"] or not valid_session:
                fail(401, "Please sign in again")
            repo.require_active(current)
            db.execute("UPDATE users SET password_hash=? WHERE id=?", (hashed, user["id"]))
            repo.revoke_password_credentials(db, user["id"])
        return {"ok": True}

    @app.get("/v1/sync/manifest")
    def manifest(request: Request):
        user, _ = repo.authenticate(request)
        with repo.connection() as db:
            rows = db.execute("SELECT key,version,hash,bytes,updated FROM documents WHERE user_id=? ORDER BY key",
                              (user["id"],)).fetchall()
            features = sync_features(db)
        include_inspiration = request.query_params.get("include") == "inspiration"
        return {"protocol": 1, "features": features,
                "records": [record(row, False) for row in rows if include_inspiration or not row["key"].startswith("inspiration:")]}

    @app.post("/v1/sync/pull")
    async def pull(request: Request):
        user, _ = repo.authenticate(request)
        body = await body_json(request)
        keys = body.get("keys")
        if not isinstance(keys, list) or not 1 <= len(keys) <= 20:
            fail(400, "Request 1-20 document keys")
        results, total = [], 0
        with repo.connection() as db:
            for key in dict.fromkeys(checked_key(key) for key in keys):
                row = db.execute("SELECT * FROM documents WHERE user_id=? AND key=?", (user["id"], key)).fetchone()
                if row:
                    total += row["bytes"]
                    if total > MAX_BODY:
                        fail(413, "Pull fewer documents per request")
                    results.append(record(row))
        return {"records": results}

    @app.post("/v1/sync/push")
    async def push(request: Request):
        user = repo.sync_user(request)
        repo.rate("push:" + user["id"], 600, 3600)
        body = await body_json(request)
        key = checked_key(body.get("key"))
        version = checked_version(body, "baseVersion")
        payload = body.get("payload")
        if payload is not None and not isinstance(payload, str):
            fail(400, "Invalid document payload")
        try:
            size = len(payload.encode("utf-8")) if payload is not None else 0
        except UnicodeError:
            fail(400, "Invalid Unicode")
        if size > MAX_DOCUMENT:
            fail(413, "Document exceeds 50 MiB")
        if payload is not None:
            validate_document(key, payload)
        hashed = digest(payload) if payload is not None else None
        now = time.time()
        with repo.connection(True) as db:
            user = repo.sync_user_in(db, request)
            current = current_document(db, user["id"], key)
            if current and current["hash"] == hashed:
                return {"record": record(current)}
            check_base_version(current, version)
            index = index_for_legacy_push(payload) if key.startswith("knowledge:") and payload is not None else None
            row = save_document(db, user, key, version, payload, hashed, size, now, current, index)
            return {"record": record(row)}

    @app.post("/v1/knowledge/catalog")
    async def catalog(request: Request):
        user, _ = repo.authenticate(request)
        body = await body_json(request)
        key = checked_knowledge_key(body.get("key"))
        version = checked_version(body, "version")
        with repo.connection() as db:
            db.execute("BEGIN")
            head = knowledge_head(db, user["id"], key, version)
            rows = db.execute("""SELECT position, hash, bytes, metadata FROM knowledge_parts
                                 WHERE user_id=? AND knowledge_key=? AND version=? ORDER BY position""",
                              (user["id"], key, version)).fetchall()
        head_part, tail_part, *entries = rows
        result = {"key": key, "version": version, "fullHash": head["full_hash"], **json.loads(head["metadata"]),
                  "head": {"hash": head_part["hash"], "bytes": head_part["bytes"]},
                  "tail": {"hash": tail_part["hash"], "bytes": tail_part["bytes"]},
                  "entries": [{**json.loads(row["metadata"]), "hash": row["hash"],
                               "partBytes": row["bytes"], "order": row["position"]} for row in entries]}
        return Response(json.dumps(result), media_type="application/json")

    @app.post("/v1/knowledge/part")
    async def part(request: Request):
        user, _ = repo.authenticate(request)
        body = await body_json(request)
        key = checked_knowledge_key(body.get("key"))
        version = checked_version(body, "version")
        hashed = checked_hash(body.get("hash"))
        with repo.connection() as db:
            db.execute("BEGIN")
            knowledge_head(db, user["id"], key, version)
            part_row = db.execute("""SELECT offset, bytes FROM knowledge_parts
                                     WHERE user_id=? AND knowledge_key=? AND version=? AND hash=? LIMIT 1""",
                                  (user["id"], key, version, hashed)).fetchone()
            if part_row is None:
                fail(404, "Knowledge part not found")
            payload = current_document(db, user["id"], key)["payload"].encode("utf-8")
        return Response(read_knowledge_part(payload, part_row), media_type="application/octet-stream")

    @app.post("/v1/knowledge/missing")
    async def missing(request: Request):
        repo.sync_user(request)
        body = await body_json(request)
        key = checked_knowledge_key(body.get("key"))
        checked_version(body, "baseVersion")
        hashes = checked_hashes(body.get("hashes"), 5000)
        with repo.connection() as db:
            db.execute("BEGIN")
            user = repo.sync_user_in(db, request)
            current, staged = available_knowledge_parts(db, user["id"], key)
        return {"missing": [hashed for hashed in dict.fromkeys(hashes) if hashed not in current and hashed not in staged]}

    @app.put("/v1/knowledge/upload-part")
    async def upload_part(request: Request):
        user = repo.sync_user(request)
        repo.rate("knowledge-upload:" + user["id"], 5000, 3600)
        key = checked_knowledge_key(request.query_params.get("key"))
        hashed = checked_hash(request.query_params.get("hash"))
        data = await read_body(request, MAX_DOCUMENT)
        if hashlib.sha256(data).hexdigest() != hashed:
            fail(400, "Knowledge part hash mismatch")
        with repo.connection(True) as db:
            user = repo.sync_user_in(db, request)
            now = time.time()
            clear_expired_uploads(db, now)
            existing = db.execute("""SELECT bytes FROM knowledge_upload_parts
                                     WHERE user_id=? AND knowledge_key=? AND hash=?""",
                                  (user["id"], key, hashed)).fetchone()
            if existing:
                return {"hash": hashed, "bytes": existing["bytes"]}
            used = db.execute("SELECT COALESCE(SUM(bytes),0) FROM knowledge_upload_parts WHERE user_id=?",
                              (user["id"],)).fetchone()[0]
            total = db.execute("SELECT COALESCE(SUM(bytes),0) FROM knowledge_upload_parts").fetchone()[0]
            if used + len(data) <= MAX_ACCOUNT_UPLOADS and total + len(data) <= MAX_GLOBAL_UPLOADS:
                db.execute("INSERT INTO knowledge_upload_parts VALUES(?,?,?,?,?,?)",
                           (user["id"], key, hashed, data, len(data), now + UPLOAD_SECONDS))
                return {"hash": hashed, "bytes": len(data)}
        fail(413, "Knowledge upload storage quota exceeded")

    @app.post("/v1/knowledge/commit")
    async def commit(request: Request):
        user = repo.sync_user(request)
        repo.rate("push:" + user["id"], 600, 3600)
        body = await body_json(request)
        key = checked_knowledge_key(body.get("key"))
        version = checked_version(body, "baseVersion")
        full_hash = checked_hash(body.get("fullHash"))
        entries = checked_hashes(body.get("parts"))
        hashes = [checked_hash(body.get("head")), *entries, checked_hash(body.get("tail"))]
        with repo.connection(True) as db:
            user = repo.sync_user_in(db, request)
            current = current_document(db, user["id"], key)
            if current and current["hash"] == full_hash:
                return {"record": record(current, False)}
            check_base_version(current, version)
            published, staged = available_knowledge_parts(db, user["id"], key)
            available = {**staged, **published}
            missing_hashes = [hashed for hashed in dict.fromkeys(hashes) if hashed not in available]
            if missing_hashes:
                return JSONResponse({"detail": "Knowledge parts are missing", "missing": missing_hashes}, status_code=409)
            size = sum(available[hashed]["bytes"] for hashed in hashes) + max(0, len(entries) - 1)
            if size > MAX_DOCUMENT:
                fail(413, "Document exceeds 50 MiB")
            previous = current["payload"].encode("utf-8") if published else b""
            fragments = []
            for hashed in hashes:
                if hashed in published:
                    fragments.append(read_knowledge_part(previous, published[hashed]))
                else:
                    fragments.append(db.execute("""SELECT payload FROM knowledge_upload_parts
                                                   WHERE user_id=? AND knowledge_key=? AND hash=?""",
                                                (user["id"], key, hashed)).fetchone()["payload"])
            try:
                payload = assemble_knowledge_payload(fragments[0], fragments[1:-1], fragments[-1])
            except UnicodeDecodeError:
                fail(400, "Invalid Unicode")
            if digest(payload) != full_hash:
                fail(400, "Document hash mismatch")
            parsed = validate_document(key, payload)
            items = parsed["knowledge"].get("entries")
            if parsed.get("schemaVersion") != 3 or not isinstance(items, list):
                fail(400, "Expected V3 knowledge document")
            ids = set()
            for item in items:
                entry_id = item.get("id") if isinstance(item, dict) else None
                if not isinstance(entry_id, str) or not entry_id or entry_id in ids:
                    fail(400, "Invalid or duplicate knowledge entry ID")
                ids.add(entry_id)
            index = index_for_write(payload)
            if not index["indexed"] or [item["hash"] for item in
                                       [index["head"], *index["entries"], index["tail"]]] != hashes:
                fail(400, "Invalid knowledge part boundaries")
            row = save_document(db, user, key, version, payload, full_hash, size, time.time(), current, index)
            db.executemany("DELETE FROM knowledge_upload_parts WHERE user_id=? AND knowledge_key=? AND hash=?",
                           ((user["id"], key, hashed) for hashed in staged.keys() & set(hashes)))
            return {"record": record(row, False)}

    mount_preferences(app, repo, body_json, fail, digest)
    mount_accounts(app, repo, mailer_from_env() if mailer is None else mailer)
    return app
