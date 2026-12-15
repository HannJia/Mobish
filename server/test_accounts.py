import base64
import hmac
import re
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

import pytest
from fastapi.testclient import TestClient

from server.app import DEFAULT_QUOTA, SESSION_SECONDS, create_app, digest
from server.knowledge_sync import INDEX_SCHEMA
from server.preferences import master_verifier
from server.test_server import headers, payload, register

PASSWORD = "test-password-123"


class FakeMailer:
    def __init__(self):
        self.messages = []
        self.fail = False

    def __call__(self, recipient, subject, body):
        self.messages.append((recipient, subject, body))
        if self.fail:
            raise OSError("SMTP unavailable")

    def code(self):
        return re.search(r"[0-9]{6}", self.messages[-1][2])[0]


@pytest.fixture
def env(tmp_path):
    mailer = FakeMailer()
    app = create_app(tmp_path, mailer=mailer)
    with TestClient(app) as client:
        yield app.state.repo, client, mailer


def register_email(repo, client, username, email, invite=None):
    return client.post("/v1/account/register", json={"username": username, "email": email,
                       "password": PASSWORD, "invite": invite or repo.invite(), "deviceName": "Laptop"})


def email_request(client, account, action, email, purpose="verify", **fields):
    return client.post("/v1/account/email/" + action, headers=headers(account),
                       json={"email": email, "purpose": purpose, **fields})


def test_migrate_legacy_database(tmp_path):
    uid, token, instance_id = "old-user", "old-token", "1" * 32
    now = time.time()
    expires = now + SESSION_SECONDS
    text = payload()
    master = b"m" * 32
    master_path = tmp_path / "preferences-master.key"
    master_path.write_bytes(master)
    expected_key = base64.b64encode(hmac.digest(master, b"mojian-preferences-user-key:v1:" + uid.encode(), "sha256")).decode()
    with closing(sqlite3.connect(tmp_path / "sync.sqlite3")) as db:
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
        """ + INDEX_SCHEMA)
        db.execute("INSERT INTO users VALUES(?,?,?,?,?,?,?)",
                   (uid, "author", "old-password-hash", "old-recovery-hash", "user", DEFAULT_QUOTA, now))
        db.execute("INSERT INTO sessions VALUES(?,?,?)", (digest(token), uid, expires))
        db.execute("INSERT INTO documents VALUES(?,?,?,?,?,?,?)",
                   (uid, "novel:book", 3, text, digest(text), len(text), now))
        db.executemany("INSERT INTO server_settings VALUES(?,?)",
                       [("instance_id", instance_id), ("preferences_master_verifier", master_verifier(master))])
        db.commit()

    auth = headers({"token": token})
    session_ids = []
    for _ in range(2):
        app = create_app(tmp_path)
        with TestClient(app) as client, app.state.repo.connection() as db:
            assert client.get("/v1/health").json()["instanceId"] == instance_id
            account = client.get("/v1/account/me", headers=auth).json()
            assert account["user"]["id"] == uid and account["canSync"] and not account["emailRequired"]
            pulled = client.post("/v1/sync/pull", headers=auth, json={"keys": ["novel:book"]}).json()["records"][0]
            assert (pulled["version"], pulled["payload"]) == (3, text)
            assert client.get("/v1/sync/preferences/key", headers=auth).json()["key"] == expected_key
            row = db.execute("SELECT hash,expires,session_id,created FROM sessions").fetchone()
            assert (row["hash"], row["expires"], row["created"]) == (digest(token), expires, now)
            session_ids.append(row["session_id"])
    assert session_ids[0] and session_ids[0] == session_ids[1]
    assert master_path.read_bytes() == master


def test_registration_keeps_account_when_mail_fails_and_spends_invite_once(env):
    repo, client, mailer = env
    mailer.fail = True
    invite = repo.invite("admin")
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda name: register_email(repo, client, name, name + "@example.com", invite),
                                  ["alice", "bobby"]))
    created, denied = sorted(responses, key=lambda result: result.status_code)
    assert created.status_code == 201
    assert denied.status_code == 403 and denied.json()["detail"] == "INVALID_INVITE"
    account = created.json()
    assert account["user"]["role"] == "admin" and account["recoveryCode"] and account["mailSent"] is False
    assert account["account"] == {"email": None, "emailVerified": False, "emailRequired": True,
                                  "status": "active", "deleteAt": None, "canSync": False}
    assert len(mailer.messages) == 1
    with repo.connection() as db:
        assert db.execute("SELECT remaining FROM invites").fetchone()[0] == 0
        assert db.execute("SELECT device_name FROM sessions").fetchone()[0] == "Laptop"
        assert db.execute("SELECT count(*) FROM email_codes").fetchone()[0] == 0


def test_code_expiry_attempt_limit_resend_and_concurrent_consumption(env):
    repo, client, mailer = env
    email = "author@example.com"
    account = register_email(repo, client, "author", email).json()
    with repo.connection(True) as db:
        db.execute("UPDATE email_codes SET expires=0")
    assert email_request(client, account, "verify", email, code=mailer.code()).status_code == 403

    assert email_request(client, account, "send", email).status_code == 202
    code = mailer.code()
    wrong = "111111" if code != "111111" else "222222"
    for _ in range(5):
        response = email_request(client, account, "verify", email, code=wrong)
        assert response.status_code == 403 and response.json()["detail"] == "INVALID_CODE"
    with repo.connection(True) as db:
        assert db.execute("SELECT attempts FROM email_codes").fetchone()[0] == 5
        db.execute("UPDATE limits SET expires=0 WHERE key LIKE 'account:email-send:cooldown:%'")
    assert email_request(client, account, "verify", email, code=code).status_code == 403

    assert email_request(client, account, "send", email).status_code == 202
    assert email_request(client, account, "verify", email, code=code).status_code == 403
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: email_request(client, account, "verify", email, code=mailer.code()), range(2)))
    assert sorted(result.status_code for result in results) == [200, 403]


def test_email_reserved_only_after_verification_and_is_case_insensitive(env):
    repo, client, mailer = env
    first = register_email(repo, client, "alice", "OWNER@example.com")
    first_code = mailer.code()
    second = register_email(repo, client, "bobby", "owner@EXAMPLE.COM")
    second_code = mailer.code()
    assert first.status_code == second.status_code == 201
    assert first.json()["mailSent"] and second.json()["account"]["email"] is None

    verified = email_request(client, first.json(), "verify", "Owner@Example.COM", code=first_code)
    assert verified.status_code == 200 and verified.json()["email"] == "owner@example.com"
    conflict = email_request(client, second.json(), "verify", "owner@example.com", code=second_code)
    assert conflict.status_code == 409 and conflict.json()["detail"] == "EMAIL_IN_USE"


def test_binding_and_change_keep_old_email_until_verified_and_notify_it(env):
    repo, client, mailer = env
    account = register((repo, client))
    old, new = "author@example.com", "next@example.com"
    wrong = email_request(client, account, "send", old, "bind", currentPassword="wrong")
    assert wrong.status_code == 403 and wrong.json()["detail"] == "WRONG_PASSWORD"
    assert email_request(client, account, "send", old, "bind", currentPassword=PASSWORD).status_code == 202
    assert email_request(client, account, "verify", old, "bind", code=mailer.code()).status_code == 200

    assert email_request(client, account, "send", new, "change", currentPassword=PASSWORD).status_code == 202
    current = client.get("/v1/account/me", headers=headers(account)).json()
    assert current["email"] == old and current["emailVerified"]
    mailer.fail = True
    changed = email_request(client, account, "verify", new, "change", code=mailer.code())
    assert changed.status_code == 200 and changed.json()["email"] == new
    assert mailer.messages[-1][0] == old and "n***@example.com" in mailer.messages[-1][2]


def test_mail_unavailable_without_smtp(tmp_path, monkeypatch):
    monkeypatch.delenv("SYNC_SMTP_HOST", raising=False)
    app = create_app(tmp_path)
    with TestClient(app) as client:
        created = register_email(app.state.repo, client, "author", "author@example.com")
        assert created.status_code == 201 and created.json()["mailSent"] is False
        response = email_request(client, created.json(), "send", "author@example.com")
        assert response.status_code == 503 and response.json()["detail"] == "MAIL_UNAVAILABLE"
