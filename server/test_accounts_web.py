import pytest
from fastapi.testclient import TestClient

from server.app import digest
from server.test_accounts import PASSWORD, email_request, env, register_email
from server.test_preferences import save
from server.test_server import headers, payload, push, register

EMAIL = "author@example.com"
ORIGIN = {"Origin": "https://mobish.cn"}
BASE_URL = "https://api.mobish.cn"
SESSION_COOKIE = "__Host-mobish_session"
LOGIN_PATH = "/v1/web/login"
CSRF_PATH = "/v1/web/csrf"
SESSIONS_PATH = "/v1/account/sessions"
ME_PATH = "/v1/account/me"
FORGOT_PATH = "/v1/account/password/forgot"
RESET_PATH = "/v1/account/password/reset"
CREDENTIALS = {"identifier": "author", "password": PASSWORD}
NEW_PASSWORD = "new-test-password"


@pytest.fixture
def browser(env):
    _, client, _ = env
    with TestClient(client.app, base_url=BASE_URL, headers=ORIGIN) as web:
        yield web


@pytest.fixture
def verified_account(env):
    repo, client, mailer = env
    account = register_email(repo, client, "author", EMAIL).json()
    assert email_request(client, account, "verify", EMAIL, code=mailer.code()).status_code == 200
    return account


def device_login(client, identifier, password=PASSWORD):
    return client.post("/v1/account/login", json={
        "identifier": identifier, "password": password, "deviceName": "Desktop",
    })


def csrf_headers(response):
    assert response.status_code == 200
    return {"X-CSRF-Token": response.json()["csrfToken"]}


def web_login(browser):
    response = browser.post(LOGIN_PATH, json=CREDENTIALS, headers=csrf_headers(browser.get(CSRF_PATH)))
    assert response.status_code == 200
    assert "token" not in response.json()
    return response


def test_device_login_by_username_and_verified_email(env):
    repo, client, mailer = env
    account = register_email(repo, client, "author", EMAIL).json()
    denied = device_login(client, EMAIL)
    assert (denied.status_code, denied.json()) == (401, {"detail": "INVALID_CREDENTIALS"})
    login = device_login(client, "AUTHOR")
    assert login.status_code == 200 and not login.json()["account"]["canSync"]
    assert email_request(client, account, "verify", EMAIL, code=mailer.code()).status_code == 200
    login = device_login(client, "Author@Example.COM")
    assert login.status_code == 200 and login.json()["account"]["canSync"]
    assert login.json()["user"]["id"] == account["user"]["id"]
    with repo.connection() as db:
        assert db.execute("SELECT last_login_at FROM users").fetchone()[0] > 0
        session = db.execute("SELECT device_name FROM sessions WHERE hash=?", (digest(login.json()["token"]),))
        assert session.fetchone()[0] == "Desktop"


def test_forgot_has_same_response_for_all_addresses(env, verified_account):
    repo, client, mailer = env
    pending = "pending@example.com"
    register_email(repo, client, "pending", pending)
    mailer.messages.clear()
    for email in (EMAIL, "missing@example.com", pending):
        response = client.post(FORGOT_PATH, json={"email": email})
        assert (response.status_code, response.json()) == (202, {"accepted": True})
    assert [message[0] for message in mailer.messages] == [EMAIL]
    mailer.fail = True
    response = client.post(FORGOT_PATH, json={"email": EMAIL})
    assert (response.status_code, response.json()) == (202, {"accepted": True})
    with repo.connection() as db:
        assert db.execute("SELECT 1 FROM email_codes WHERE purpose='reset'").fetchone() is None


def test_reset_rotates_recovery_code_and_revokes_both_session_types(env, browser, verified_account):
    repo, client, mailer = env
    web_login(browser)
    assert client.post(FORGOT_PATH, json={"email": EMAIL}).status_code == 202
    code = mailer.code()
    with repo.connection() as db:
        assert db.execute("SELECT expires-created FROM email_codes WHERE purpose='reset'").fetchone()[0] == 1800
    reset = {"email": EMAIL, "code": code, "password": NEW_PASSWORD}
    response = client.post(RESET_PATH, json=reset)
    assert response.status_code == 200 and response.json()["ok"]
    recovery = response.json()["recoveryCode"]
    assert recovery != verified_account["recoveryCode"]
    with repo.connection() as db:
        assert db.execute("SELECT recovery_hash FROM users").fetchone()[0] == digest(recovery)
    assert client.post(RESET_PATH, json=reset).json() == {"detail": "INVALID_CODE"}
    assert client.get(ME_PATH, headers=headers(verified_account)).status_code == 401
    assert browser.get(ME_PATH).status_code == 401
    assert device_login(client, EMAIL, NEW_PASSWORD).status_code == 200


@pytest.mark.parametrize("action", ["password", "recover"])
def test_legacy_password_updates_revoke_web_and_reset_codes(env, browser, verified_account, action):
    _, client, mailer = env
    web_login(browser)
    assert client.post(FORGOT_PATH, json={"email": EMAIL}).status_code == 202
    response = client.post("/v1/auth/" + action, headers=headers(verified_account), json={
        "username": "author", "recoveryCode": verified_account["recoveryCode"],
        "currentPassword": PASSWORD, "password": NEW_PASSWORD,
    })
    assert response.status_code == 200
    assert browser.get(ME_PATH).status_code == 401
    assert client.get(ME_PATH, headers=headers(verified_account)).status_code == 401
    response = client.post(RESET_PATH, json={"email": EMAIL, "code": mailer.code(), "password": PASSWORD})
    assert (response.status_code, response.json()) == (403, {"detail": "INVALID_CODE"})


def test_sync_requires_verified_email_only_for_new_accounts(env):
    repo, client, _ = env
    old = register((repo, client), "legacy")
    account = register_email(repo, client, "author", EMAIL).json()
    assert push(client, old, payload()).status_code == 200
    assert save(client, old).status_code == 200
    assert client.get("/v1/sync/preferences/key", headers=headers(old)).status_code == 200

    auth = headers(account)
    blocked = [push(client, account, payload()), push(client, account, None), save(client, account)]
    for method, path in [
        ("GET", "/v1/sync/preferences/key"),
        ("POST", "/v1/knowledge/missing"),
        ("PUT", "/v1/knowledge/upload-part"),
        ("POST", "/v1/knowledge/commit"),
    ]:
        blocked.append(client.request(method, path, headers=auth))
    for response in blocked:
        assert (response.status_code, response.json()) == (403, {"detail": "EMAIL_VERIFICATION_REQUIRED"})
    assert client.get("/v1/sync/manifest", headers=auth).json()["records"] == []
    assert client.post("/v1/sync/pull", headers=auth, json={"keys": ["novel:book"]}).json()["records"] == []
    assert client.get("/v1/sync/preferences", headers=auth).json() == {"record": None}


def test_web_session_cookie_csrf_and_logout(env, browser):
    repo, client, _ = env
    account = register((repo, client))
    pre_login = csrf_headers(browser.get(CSRF_PATH))
    for auth in ({}, {"X-CSRF-Token": "wrong"}):
        response = browser.post(LOGIN_PATH, json=CREDENTIALS, headers=auth)
        assert (response.status_code, response.json()) == (403, {"detail": "CSRF"})
    login = browser.post(LOGIN_PATH, json=CREDENTIALS, headers=pre_login)
    csrf = csrf_headers(login)
    cookie = next(value for value in login.headers.get_list("set-cookie") if value.startswith(SESSION_COOKIE + "="))
    attributes = {part.strip().lower() for part in cookie.split(";")[1:]}
    assert {"httponly", "secure", "samesite=strict", "path=/", "max-age=604800"} <= attributes
    assert not any(part.startswith("domain=") for part in attributes)
    assert browser.get(CSRF_PATH).json() == {"csrfToken": csrf["X-CSRF-Token"]}
    assert browser.get(ME_PATH).json()["user"]["id"] == account["user"]["id"]
    assert browser.get("/v1/sync/manifest").status_code == 401
    before = browser.get(SESSIONS_PATH).json()["sessions"]
    current = next(session for session in before if session["current"])
    assert current["kind"] == "web" and current["deviceName"] is None
    assert current["expiresAt"] - current["createdAt"] == 604800000
    for auth in ({}, {"X-CSRF-Token": "wrong"}):
        response = browser.post("/v1/web/logout", headers=auth)
        assert (response.status_code, response.json()) == (403, {"detail": "CSRF"})
    response = browser.post("/v1/web/logout", headers=csrf)
    assert response.json() == {"ok": True}
    assert "max-age=0" in response.headers["set-cookie"].lower()
    remaining = client.get(SESSIONS_PATH, headers=headers(account)).json()["sessions"]
    assert [session["kind"] for session in remaining] == ["device"]


def test_login_csrf_expires(env, browser):
    repo, client, _ = env
    register((repo, client))
    token = csrf_headers(browser.get(CSRF_PATH))
    with repo.connection(True) as db:
        db.execute("UPDATE limits SET expires=0 WHERE key LIKE 'web:csrf-token:%'")
    response = browser.post(LOGIN_PATH, json=CREDENTIALS, headers=token)
    assert (response.status_code, response.json()) == (403, {"detail": "CSRF"})


@pytest.mark.parametrize("origin,allowed,credentials", [
    ("https://mobish.cn", True, True),
    ("https://app.mobish.cn", True, True),
    ("https://other.example.com", False, False),
    ("null", True, False),
    ("http://localhost:5173", True, False),
])
def test_cors_credentials_are_restricted(browser, origin, allowed, credentials):
    request_headers = {"Origin": origin}
    csrf = browser.get(CSRF_PATH, headers=request_headers)
    preflight = browser.options(LOGIN_PATH, headers={
        **request_headers, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Content-Type",
    })
    for response in (csrf, preflight):
        assert response.headers.get("access-control-allow-origin") == (origin if allowed else None)
        assert response.headers.get("access-control-allow-credentials") == ("true" if credentials else None)
    assert csrf.status_code == (200 if credentials else 403)
    assert ("set-cookie" in csrf.headers) == credentials
    assert ("x-csrf-token" in preflight.headers.get("access-control-allow-headers", "").lower()) == credentials


def test_web_can_bind_email_with_csrf(env, browser):
    repo, client, mailer = env
    register((repo, client))
    csrf = csrf_headers(web_login(browser))
    email = {"email": EMAIL, "purpose": "bind"}
    body = {**email, "currentPassword": PASSWORD}
    response = browser.post("/v1/account/email/send", json=body)
    assert (response.status_code, response.json()) == (403, {"detail": "CSRF"})
    response = browser.post("/v1/account/email/send", json=body, headers={**csrf, "Origin": "https://other.example.com"})
    assert (response.status_code, response.json()) == (403, {"detail": "INVALID_ORIGIN"})
    assert browser.post("/v1/account/email/send", json=body, headers=csrf).status_code == 202
    response = browser.post("/v1/account/email/verify", json={**email, "code": mailer.code()}, headers=csrf)
    assert response.status_code == 200 and response.json()["emailVerified"]


def test_session_revoke_is_account_scoped_and_revokes_current_device(env, browser):
    repo, client, _ = env
    account = register((repo, client))
    other = register((repo, client), "other")
    csrf = csrf_headers(web_login(browser))
    auth, other_auth = headers(account), headers(other)
    own = client.get(SESSIONS_PATH, headers=auth).json()["sessions"]
    foreign = client.get(SESSIONS_PATH, headers=other_auth).json()["sessions"][0]
    revoke_path = SESSIONS_PATH + "/revoke"
    for target in own:
        response = client.post(revoke_path, headers=other_auth, json={"sessionId": target["id"]})
        assert (response.status_code, response.json()) == (404, {"detail": "SESSION_NOT_FOUND"})
    response = browser.post(revoke_path, headers=csrf, json={"sessionId": foreign["id"]})
    assert (response.status_code, response.json()) == (404, {"detail": "SESSION_NOT_FOUND"})
    current = next(session for session in own if session["current"])
    assert current["kind"] == "device"
    assert client.post(revoke_path, headers=auth, json={"sessionId": current["id"]}).json() == {"ok": True}
    assert client.get(ME_PATH, headers=auth).status_code == 401
    assert client.get(ME_PATH, headers=other_auth).status_code == 200
    assert browser.get(ME_PATH).status_code == 200


def test_web_sessions_keep_only_the_eight_most_recent(env, browser):
    repo, client, _ = env
    account = register((repo, client))
    web_login(browser)
    oldest = browser.cookies[SESSION_COOKIE]
    for _ in range(8):
        browser.cookies.clear()
        web_login(browser)
    sessions = client.get(SESSIONS_PATH, headers=headers(account)).json()["sessions"]
    assert sum(session["kind"] == "web" for session in sessions) == 8
    browser.cookies.clear()
    assert browser.get(ME_PATH, headers={"Cookie": SESSION_COOKIE + "=" + oldest}).status_code == 401
