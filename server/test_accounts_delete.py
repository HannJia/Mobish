import gzip
import shutil
import time
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from server import accounts, app, manage
from server.test_accounts import PASSWORD, email_request, env
from server.test_accounts_web import (EMAIL, ME_PATH, NEW_PASSWORD, SESSIONS_PATH, browser,
                                      csrf_headers, device_login, verified_account, web_login)
from server.test_knowledge_parts import KEY, entry, library, post, upload
from server.test_preferences import save
from server.test_preferences_account_key import get_key, run_backup
from server.test_server import headers, payload, push, register

DELETE = "/v1/account/delete"
CANCEL = DELETE + "/cancel"


@pytest.mark.parametrize("via_web", [False, True])
def test_delete_preserves_current_session_and_can_be_cancelled(env, browser, verified_account, via_web):
    _, client, mailer = env
    device = headers(verified_account)
    csrf = csrf_headers(web_login(browser))
    other = headers(device_login(client, EMAIL).json())
    active, credential = (browser, csrf) if via_web else (client, device)
    denied = active.post(DELETE, headers=credential, json={"currentPassword": "wrong"})
    assert (denied.status_code, denied.json()) == (403, {"detail": "WRONG_PASSWORD"})

    mailer.fail = True
    result = active.post(DELETE, headers=credential, json={"currentPassword": PASSWORD})
    assert result.status_code == 200
    assert result.json()["status"] == "deleting"
    deadline = result.json()["deletionAt"]
    notice = mailer.messages[-1]
    assert notice[0] == EMAIL
    assert datetime.fromtimestamp(deadline / 1000, timezone.utc).strftime("%Y-%m-%d") in notice[2]
    assert "在软件里可以撤销" in notice[2]
    assert active.post(DELETE, headers=credential, json={"currentPassword": PASSWORD}).json() == {
        "detail": "INVALID_STATUS",
    }
    assert client.get(ME_PATH, headers=other).status_code == 401
    revoked = client.get(ME_PATH, headers=device) if via_web else browser.get(ME_PATH)
    assert revoked.status_code == 401
    sessions = active.get(SESSIONS_PATH, headers=credential).json()["sessions"]
    assert len(sessions) == 1 and sessions[0]["current"]
    state = active.get(ME_PATH, headers=credential).json()
    assert (state["status"], state["deleteAt"], state["canSync"]) == ("deleting", deadline, False)

    logged_in = device_login(client, EMAIL).json()
    assert logged_in["account"]["status"] == "deleting"
    assert client.post("/v1/auth/logout", headers=headers(logged_in)).status_code == 200
    assert active.post(CANCEL, headers=credential).json() == {"status": "active"}
    state = active.get(ME_PATH, headers=credential).json()
    assert (state["status"], state["deleteAt"], state["canSync"]) == ("active", None, True)
    assert active.post(CANCEL, headers=credential).json() == {"detail": "INVALID_STATUS"}


def test_deleting_account_is_read_only(env, browser, verified_account):
    _, client, mailer = env
    account = verified_account
    device = headers(account)
    assert push(client, account, library(entry()), key=KEY).status_code == 200
    assert save(client, account).status_code == 200
    key = get_key(client, account)
    client.post("/v1/account/password/forgot", json={"email": EMAIL})
    reset_code = mailer.code()
    assert client.post(DELETE, headers=device, json={"currentPassword": PASSWORD}).status_code == 200

    for route in ("/auth/me", "/sync/manifest", "/sync/preferences"):
        assert client.get("/v1" + route, headers=device).status_code == 200
    assert get_key(client, account) == key
    assert client.post("/v1/sync/pull", headers=device, json={"keys": [KEY]}).json()["records"]
    catalog = post(client, account, "catalog", version=1)
    assert catalog.status_code == 200
    assert post(client, account, "part", version=1, hash=catalog.json()["head"]["hash"]).status_code == 200

    for result in (
        push(client, account, None, version=1, key=KEY),
        save(client, account, version=1),
        post(client, account, "missing", baseVersion=1, hashes=[]),
        upload(client, account, b"part"),
        post(client, account, "commit"),
        email_request(client, account, "send", "new@example.com", "change", currentPassword=PASSWORD),
        email_request(client, account, "verify", "new@example.com", "change", code="000000"),
        client.post("/v1/admin/invites", headers=device, json={}),
        client.post("/v1/auth/password", headers=device, json={"currentPassword": PASSWORD, "password": NEW_PASSWORD}),
        client.post("/v1/auth/recover", json={"username": "author", "recoveryCode": account["recoveryCode"],
                                             "password": NEW_PASSWORD}),
        client.post("/v1/account/password/reset", json={"email": EMAIL, "code": reset_code, "password": NEW_PASSWORD}),
    ):
        assert (result.status_code, result.json()) == (403, {"detail": "ACCOUNT_DELETING"})
    sent = len(mailer.messages)
    forgotten = client.post("/v1/account/password/forgot", json={"email": EMAIL})
    assert (forgotten.status_code, forgotten.json(), len(mailer.messages)) == (202, {"accepted": True}, sent)

    csrf = csrf_headers(web_login(browser))
    assert browser.post("/v1/web/logout", headers=csrf).status_code == 200
    current = client.get(SESSIONS_PATH, headers=device).json()["sessions"][0]
    assert client.post(SESSIONS_PATH + "/revoke", headers=device, json={"sessionId": current["id"]}).status_code == 200


def run_purge(monkeypatch, repo):
    monkeypatch.setattr("sys.argv", ["server.manage", "--data-dir", str(repo.directory), "purge-deleting"])
    manage.main()


def test_cancel_fails_at_deadline_even_before_purge(env, monkeypatch):
    repo, client, mailer = env
    user = register((repo, client))
    device = headers(user)
    now = int(time.time())
    clock = SimpleNamespace(time=lambda: now)
    monkeypatch.setattr(accounts, "time", clock)
    monkeypatch.setattr(app, "time", clock)
    result = client.post(DELETE, headers=device, json={"currentPassword": PASSWORD})
    assert result.json()["deletionAt"] == (now + 7 * 86400) * 1000
    assert not mailer.messages
    now += 7 * 86400 - 1
    run_purge(monkeypatch, repo)
    assert client.get(ME_PATH, headers=device).json()["status"] == "deleting"
    for _ in range(2):
        now += 1
        result = client.post(CANCEL, headers=device)
        assert (result.status_code, result.json()) == (410, {"detail": "DELETE_EXPIRED"})


def test_purge_and_restore_are_account_isolated(env, browser, tmp_path, monkeypatch):
    repo, client, _ = env
    removed = register((repo, client), "author", "admin")
    kept = register((repo, client), "other", "admin")
    invitations = []
    for user in (removed, kept):
        assert push(client, user, payload()).status_code == 200
        assert push(client, user, None, 1).status_code == 200
        assert push(client, user, library(entry()), key=KEY).status_code == 200
        assert upload(client, user, b"staged").status_code == 200
        assert save(client, user).status_code == 200
        assert email_request(client, user, "send", user["user"]["username"] + "@example.com", "bind",
                             currentPassword=PASSWORD).status_code == 202
        result = client.post("/v1/admin/invites", headers=headers(user), json={"uses": 2})
        invitations.append(app.digest(result.json()["code"]))
    kept_key = get_key(client, kept)
    web_login(browser)
    backups = tmp_path / "backups"
    run_backup(monkeypatch, repo, backups)
    old = next(backups.glob("sync-*.sqlite3.gz"))
    restored_dir = tmp_path / "restored"
    restored_dir.mkdir()
    with gzip.open(old, "rb") as source, (restored_dir / "sync.sqlite3").open("wb") as target:
        shutil.copyfileobj(source, target)
    shutil.copyfile(backups / (old.name + ".preferences-key"), restored_dir / "preferences-master.key")

    assert client.post(DELETE, headers=headers(removed), json={"currentPassword": PASSWORD}).status_code == 200
    web_login(browser)
    removed_id, kept_id = (user["user"]["id"] for user in (removed, kept))
    with repo.connection(True) as db:
        db.execute("UPDATE users SET delete_at=0 WHERE id=?", (removed_id,))
    start = time.time()
    run_purge(monkeypatch, repo)
    log = tmp_path / "purged-accounts.txt"
    first_entry = log.read_bytes()
    user_id, timestamp = first_entry.decode("ascii").split()
    assert user_id == removed_id and start <= float(timestamp) <= time.time()
    run_purge(monkeypatch, repo)
    assert log.read_bytes() == first_entry
    for _ in range(4):
        run_backup(monkeypatch, repo, backups)
    sidecars = list(backups.glob("*.purged-accounts.txt"))
    assert len(sidecars) == 3 and all(path.read_bytes() == first_entry for path in sidecars)
    shutil.copyfile(log, restored_dir / log.name)

    with TestClient(app.create_app(restored_dir)) as restored:
        assert restored.get(ME_PATH, headers=headers(removed)).status_code == 401
        assert get_key(restored, kept) == kept_key
        for current_repo in (repo, restored.app.state.repo):
            with current_repo.connection() as db:
                for table in ("users", "documents", "account_preferences", "knowledge_index", "knowledge_parts",
                              "knowledge_upload_parts", "email_codes", "sessions", "web_sessions"):
                    column = "id" if table == "users" else "user_id"
                    assert not db.execute(f"SELECT 1 FROM {table} WHERE {column}=?", (removed_id,)).fetchone()
                    if table != "web_sessions":
                        assert db.execute(f"SELECT 1 FROM {table} WHERE {column}=?", (kept_id,)).fetchone()
                for uid, expected in ((removed_id, False), (kept_id, True)):
                    assert bool(db.execute("SELECT 1 FROM limits WHERE key=?", ("push:" + uid,)).fetchone()) == expected
                assert [db.execute("SELECT remaining FROM invites WHERE hash=?", (code,)).fetchone()[0]
                        for code in invitations] == [0, 2]
    assert (restored_dir / log.name).read_bytes() == first_entry
