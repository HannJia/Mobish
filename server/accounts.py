import os
import re
import secrets
import time
from datetime import datetime, timezone

from argon2.exceptions import VerificationError
from fastapi import BackgroundTasks, Depends, Request, Response

from server.app import (DEFAULT_QUOTA, DUMMY_PASSWORD, MIN_PASSWORD_LENGTH, PASSWORDS, WEB_ORIGINS,
                        body_json, digest, fail, remote_ip)
from server.mailer import deliver

EMAIL = re.compile(r"[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+)*"
                   r"@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")

WEB_COOKIE = "__Host-mobish_session"
LOGIN_CSRF_COOKIE = "__Host-mobish_csrf"
WEB_SESSION_SECONDS = 7 * 86400
LOGIN_CSRF_SECONDS = 2 * 3600
DELETE_SECONDS = 7 * 86400


async def account_body(request: Request):
    return await body_json(request, "INVALID_INPUT", "INVALID_INPUT")


def input_text(body, name, minimum, maximum):
    value = body.get(name)
    if not isinstance(value, str) or not minimum <= len(value) <= maximum:
        fail(400, "INVALID_INPUT")
    return value


def email_input(body):
    email = input_text(body, "email", 3, 254).strip().lower()
    if not EMAIL.fullmatch(email) or len(email.split("@", 1)[0]) > 64:
        fail(400, "INVALID_INPUT")
    return email


def code_input(body):
    code = body.get("code")
    if not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}", code):
        fail(400, "INVALID_INPUT")
    return code


def purpose_input(body):
    purpose = body.get("purpose")
    if purpose not in ("verify", "bind", "change"):
        fail(400, "INVALID_INPUT")
    return purpose


def current_purpose(user):
    if user["email"] is not None:
        return "change"
    return "verify" if user["email_required"] else "bind"


def account_state(user):
    verified = user["email_verified_at"] is not None
    required = bool(user["email_required"])
    status, delete_at = user["status"], user["delete_at"]
    return {"email": user["email"], "emailVerified": verified, "emailRequired": required,
            "status": status, "deleteAt": int(delete_at * 1000) if delete_at is not None else None,
            "canSync": status == "active" and (verified or not required)}


def matches(hashed, value):
    try:
        return PASSWORDS.verify(hashed, value)
    except VerificationError:
        return False


def store_code(db, user_id, purpose, email):
    code = f"{secrets.randbelow(1000000):06d}"
    hashed = PASSWORDS.hash(code)
    now = time.time()
    lifetime = 1800 if purpose == "reset" else 600
    db.execute("""INSERT INTO email_codes(user_id,purpose,email,code_hash,expires,attempts,created)
                  VALUES(?,?,?,?,?,0,?) ON CONFLICT(user_id,purpose) DO UPDATE SET
                  email=excluded.email,code_hash=excluded.code_hash,expires=excluded.expires,
                  attempts=0,created=excluded.created""", (user_id, purpose, email, hashed, now + lifetime, now))
    return code, hashed


def send_code(repo, mailer, user_id, purpose, email, code, hashed):
    if purpose == "reset":
        subject, label, minutes = "墨笔生花密码重置验证码", "密码重置验证码", 30
    else:
        subject, label, minutes = "墨笔生花邮箱验证码", "邮箱验证码", 10
    if deliver(mailer, email, subject,
               f"【墨笔生花】你的{label}是 {code}，{minutes} 分钟内有效。请勿转发。非本人操作请忽略。"):
        return True
    with repo.connection(True) as db:
        db.execute("DELETE FROM email_codes WHERE user_id=? AND purpose=? AND code_hash=?",
                   (user_id, purpose, hashed))
    return False


def valid_code(db, user_id, purpose, email, code):
    row = db.execute("SELECT * FROM email_codes WHERE user_id=? AND purpose=? AND email=?",
                     (user_id, purpose, email)).fetchone()
    if not row or row["expires"] <= time.time() or row["attempts"] >= 5:
        return False
    if matches(row["code_hash"], code):
        return True
    db.execute("UPDATE email_codes SET attempts=attempts+1 WHERE user_id=? AND purpose=?", (user_id, purpose))
    return False


def consume_code(db, user, purpose, email, code):
    user_id = user["id"]
    if purpose != current_purpose(user) or not valid_code(db, user_id, purpose, email, code):
        return
    if db.execute("SELECT 1 FROM users WHERE email=? AND id<>?", (email, user_id)).fetchone():
        fail(409, "EMAIL_IN_USE")
    db.execute("UPDATE users SET email=?,email_verified_at=? WHERE id=?", (email, time.time(), user_id))
    db.execute("DELETE FROM email_codes WHERE user_id=? AND purpose IN (?, 'reset')", (user_id, purpose))
    return db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()


def verified_user(db, email):
    return db.execute("SELECT * FROM users WHERE email=? AND email_verified_at IS NOT NULL", (email,)).fetchone()


def send_reset_code(repo, mailer, email):
    with repo.connection(True) as db:
        user = verified_user(db, email)
        if not user or user["status"] == "deleting":
            return
        user_id = user["id"]
        code, hashed = store_code(db, user_id, "reset", email)
    send_code(repo, mailer, user_id, "reset", email, code, hashed)


def login_user(db, identifier):
    if "@" in identifier:
        return verified_user(db, identifier)
    return db.execute("SELECT * FROM users WHERE username=?", (identifier,)).fetchone()


def finish_login(db, identifier, user):
    current = login_user(db, identifier)
    if not current or current["id"] != user["id"] or current["password_hash"] != user["password_hash"]:
        fail(401, "INVALID_CREDENTIALS")
    db.execute("UPDATE users SET last_login_at=? WHERE id=?", (time.time(), current["id"]))
    return current


def require_web_origin(request):
    if request.headers.get("origin") not in WEB_ORIGINS or request.url.hostname != "api.mobish.cn":
        fail(403, "INVALID_ORIGIN")


def web_csrf_token(session_token):
    # Derive the CSRF token so it can be returned again without storing it in plaintext.
    return digest("web-csrf:" + session_token)


def web_session(db, session_token):
    return db.execute("""SELECT users.*, web_sessions.session_id, web_sessions.csrf_hash
                         FROM web_sessions JOIN users ON users.id=web_sessions.user_id
                         WHERE web_sessions.hash=? AND web_sessions.expires>?""",
                      (digest(session_token), time.time())).fetchone()


def authenticate_web(db, request):
    session_token = request.cookies.get(WEB_COOKIE)
    if not session_token:
        fail(401, "INVALID_SESSION")
    require_web_origin(request)
    user = web_session(db, session_token)
    if not user:
        fail(401, "INVALID_SESSION")
    if request.method != "GET":
        token = request.headers.get("x-csrf-token", "")
        if not secrets.compare_digest(digest(token), user["csrf_hash"]):
            fail(403, "CSRF")
    return user


def authenticate_account_in(repo, db, request):
    if "authorization" in request.headers or WEB_COOKIE not in request.cookies:
        user, _ = repo.authenticate_in(db, request)
        return user, "device"
    return authenticate_web(db, request), "web"


def mount_accounts(app, repo, mailer):
    def authenticate_account(request):
        with repo.connection() as db:
            return authenticate_account_in(repo, db, request)

    def check_login(request, body):
        repo.rate("account:login:ip:" + remote_ip(request), 30, 900, "RATE_LIMITED")
        identifier = input_text(body, "identifier", 3, 254).strip().lower()
        password = input_text(body, "password", 1, 256)
        repo.rate("account:login:" + digest(identifier), 30, 900, "RATE_LIMITED")
        with repo.connection() as db:
            user = login_user(db, identifier)
        if not matches(user["password_hash"] if user else DUMMY_PASSWORD, password) or not user:
            fail(401, "INVALID_CREDENTIALS")
        return identifier, user

    @app.post("/v1/account/register", status_code=201)
    def register(request: Request, body: dict = Depends(account_body)):
        repo.rate("account:register:ip:" + remote_ip(request), 10, 3600, "RATE_LIMITED")
        username = input_text(body, "username", 3, 32).lower()
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,31}", username):
            fail(400, "INVALID_INPUT")
        email = email_input(body)
        password = input_text(body, "password", MIN_PASSWORD_LENGTH, 256)
        invitation = digest(input_text(body, "invite", 10, 100))
        device_name = input_text(body, "deviceName", 1, 200)
        repo.rate("account:register:email:" + digest(email), 3, 3600, "RATE_LIMITED")
        password_hash = PASSWORDS.hash(password)
        recovery = secrets.token_urlsafe(32)
        user_id = secrets.token_hex(16)
        with repo.connection(True) as db:
            if db.execute("SELECT COUNT(*) FROM users").fetchone()[0] >= int(os.environ.get("SYNC_MAX_USERS", "300")):
                fail(503, "CAPACITY")
            invite = db.execute("SELECT role FROM invites WHERE hash=? AND remaining>0 AND expires>?",
                                (invitation, time.time())).fetchone()
            if not invite:
                fail(403, "INVALID_INVITE")
            if db.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
                fail(409, "USERNAME_TAKEN")
            db.execute("""INSERT INTO users(id,username,password_hash,recovery_hash,role,quota,created,email_required)
                          VALUES(?,?,?,?,?,?,?,1)""",
                       (user_id, username, password_hash, digest(recovery), invite["role"], DEFAULT_QUOTA, time.time()))
            db.execute("UPDATE invites SET remaining=remaining-1 WHERE hash=?", (invitation,))
            code, hashed = store_code(db, user_id, "verify", email)
            user = db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
            session = repo.session(db, user, device_name)
        sent = send_code(repo, mailer, user_id, "verify", email, code, hashed)
        return {**session, "account": account_state(user), "recoveryCode": recovery, "mailSent": sent}

    @app.post("/v1/account/email/send", status_code=202)
    def send(request: Request, body: dict = Depends(account_body)):
        repo.rate("account:email-send:ip:" + remote_ip(request), 20, 3600, "RATE_LIMITED")
        user, _ = authenticate_account(request)
        repo.require_active(user)
        email, purpose = email_input(body), purpose_input(body)
        if mailer is None:
            fail(503, "MAIL_UNAVAILABLE")
        key = "account:email-send:" + digest(email)
        repo.rate(key, 5, 3600, "RATE_LIMITED")
        with repo.connection(True) as db:
            user, _ = authenticate_account_in(repo, db, request)
            repo.require_active(user)
            if purpose != current_purpose(user) or email == user["email"]:
                fail(400, "INVALID_INPUT")
            if purpose != "verify":
                password = input_text(body, "currentPassword", 1, 256)
                if not matches(user["password_hash"], password):
                    fail(403, "WRONG_PASSWORD")
            repo.rate_in(db, "account:email-send:cooldown:" + digest(email), 1, 60, "RATE_LIMITED")
            code, hashed = store_code(db, user["id"], purpose, email)
        if not send_code(repo, mailer, user["id"], purpose, email, code, hashed):
            fail(503, "MAIL_UNAVAILABLE")
        return {"accepted": True}

    @app.post("/v1/account/email/verify")
    def verify(request: Request, body: dict = Depends(account_body)):
        repo.rate("account:email-verify:ip:" + remote_ip(request), 30, 900, "RATE_LIMITED")
        user, _ = authenticate_account(request)
        repo.require_active(user)
        email, purpose = email_input(body), purpose_input(body)
        code = code_input(body)
        repo.rate("account:email-verify:" + digest(email), 10, 900, "RATE_LIMITED")
        with repo.connection(True) as db:
            user, _ = authenticate_account_in(repo, db, request)
            repo.require_active(user)
            updated = consume_code(db, user, purpose, email, code)
        if updated is None:
            fail(403, "INVALID_CODE")
        if purpose == "change":
            local, domain = email.split("@")
            deliver(mailer, user["email"], "墨笔生花账号邮箱变更通知",
                    f"你的墨笔生花账号邮箱已改为 {local[0]}***@{domain}，非本人操作请用恢复码找回账号。")
        return account_state(updated)

    @app.get("/v1/account/me")
    def me(request: Request):
        repo.rate("account:me:ip:" + remote_ip(request), 120, 900, "RATE_LIMITED")
        user, _ = authenticate_account(request)
        key = digest(user["email"]) if user["email"] is not None else user["id"]
        repo.rate("account:me:" + key, 60, 900, "RATE_LIMITED")
        with repo.connection() as db:
            return {"user": repo.public_user(db, user), **account_state(user)}

    @app.post("/v1/account/login")
    def login(request: Request, body: dict = Depends(account_body)):
        device_name = input_text(body, "deviceName", 1, 200)
        identifier, user = check_login(request, body)
        with repo.connection(True) as db:
            current = finish_login(db, identifier, user)
            return {**repo.session(db, current, device_name), "account": account_state(current)}

    @app.post("/v1/account/password/forgot", status_code=202)
    def forgot(request: Request, background: BackgroundTasks, body: dict = Depends(account_body)):
        repo.rate("account:forgot:ip:" + remote_ip(request), 10, 3600, "RATE_LIMITED")
        email = email_input(body)
        repo.rate("account:forgot:" + digest(email), 3, 3600, "RATE_LIMITED")
        background.add_task(send_reset_code, repo, mailer, email)
        return {"accepted": True}

    @app.post("/v1/account/password/reset")
    def reset(request: Request, body: dict = Depends(account_body)):
        repo.rate("account:reset:ip:" + remote_ip(request), 15, 3600, "RATE_LIMITED")
        email, code = email_input(body), code_input(body)
        password = input_text(body, "password", MIN_PASSWORD_LENGTH, 256)
        repo.rate("account:reset:" + digest(email), 5, 3600, "RATE_LIMITED")
        password_hash = PASSWORDS.hash(password)
        recovery = secrets.token_urlsafe(32)
        with repo.connection(True) as db:
            user = verified_user(db, email)
            valid = user and valid_code(db, user["id"], "reset", email, code)
            if valid:
                repo.require_active(user)
                db.execute("UPDATE users SET password_hash=?,recovery_hash=? WHERE id=?",
                           (password_hash, digest(recovery), user["id"]))
                repo.revoke_password_credentials(db, user["id"])
        if not valid:
            fail(403, "INVALID_CODE")
        return {"ok": True, "recoveryCode": recovery}

    def rate_deletion(request, action):
        repo.rate(f"account:{action}:ip:" + remote_ip(request), 10, 3600, "RATE_LIMITED")
        user, _ = authenticate_account(request)
        key = digest(user["email"]) if user["email"] is not None else user["id"]
        repo.rate(f"account:{action}:" + key, 3, 3600, "RATE_LIMITED")

    @app.post("/v1/account/delete")
    def request_deletion(request: Request, body: dict = Depends(account_body)):
        rate_deletion(request, "delete")
        password = input_text(body, "currentPassword", 1, 256)
        with repo.connection(True) as db:
            user, kind = authenticate_account_in(repo, db, request)
            if user["status"] != "active":
                fail(409, "INVALID_STATUS")
            if not matches(user["password_hash"], password):
                fail(403, "WRONG_PASSWORD")
            delete_at = time.time() + DELETE_SECONDS
            db.execute("UPDATE users SET status='deleting',delete_at=? WHERE id=?", (delete_at, user["id"]))
            for table, session_kind in (("sessions", "device"), ("web_sessions", "web")):
                if kind == session_kind:
                    db.execute(f"DELETE FROM {table} WHERE user_id=? AND session_id<>?",
                               (user["id"], user["session_id"]))
                else:
                    db.execute(f"DELETE FROM {table} WHERE user_id=?", (user["id"],))
        if user["email_verified_at"] is not None:
            deadline = datetime.fromtimestamp(delete_at, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
            deliver(mailer, user["email"], "墨笔生花账号注销通知",
                    f"你的墨笔生花账号将于 {deadline} 删除。到期前在软件里可以撤销注销。")
        return {"status": "deleting", "deletionAt": int(delete_at * 1000)}

    @app.post("/v1/account/delete/cancel")
    def cancel_deletion(request: Request):
        rate_deletion(request, "delete-cancel")
        with repo.connection(True) as db:
            user, _ = authenticate_account_in(repo, db, request)
            if user["status"] != "deleting":
                fail(409, "INVALID_STATUS")
            if user["delete_at"] <= time.time():
                fail(410, "DELETE_EXPIRED")
            db.execute("UPDATE users SET status='active',delete_at=NULL WHERE id=?", (user["id"],))
        return {"status": "active"}

    @app.get("/v1/web/csrf")
    def csrf(request: Request, response: Response):
        require_web_origin(request)
        repo.rate("web:csrf:ip:" + remote_ip(request), 120, 900, "RATE_LIMITED")
        session_token = request.cookies.get(WEB_COOKIE, "")
        with repo.connection() as db:
            if web_session(db, session_token):
                return {"csrfToken": web_csrf_token(session_token)}
        token = secrets.token_urlsafe(32)
        repo.rate("web:csrf-token:" + digest(token), 1, LOGIN_CSRF_SECONDS, "RATE_LIMITED")
        response.set_cookie(LOGIN_CSRF_COOKIE, token, max_age=LOGIN_CSRF_SECONDS,
                            secure=True, httponly=True, samesite="strict")
        return {"csrfToken": token}

    @app.post("/v1/web/login")
    def web_login(request: Request, response: Response, body: dict = Depends(account_body)):
        require_web_origin(request)
        token = digest(request.headers.get("x-csrf-token", ""))
        cookie = request.cookies.get(LOGIN_CSRF_COOKIE)
        if not cookie or not secrets.compare_digest(token, digest(cookie)):
            fail(403, "CSRF")
        key = "web:csrf-token:" + token
        with repo.connection() as db:
            if not db.execute("SELECT 1 FROM limits WHERE key=? AND expires>?", (key, time.time())).fetchone():
                fail(403, "CSRF")
        identifier, user = check_login(request, body)
        session_token = secrets.token_urlsafe(40)
        csrf_token = web_csrf_token(session_token)
        with repo.connection(True) as db:
            now = time.time()
            if not db.execute("DELETE FROM limits WHERE key=? AND expires>?", (key, now)).rowcount:
                fail(403, "CSRF")
            current = finish_login(db, identifier, user)
            user_id = current["id"]
            db.execute("DELETE FROM web_sessions WHERE expires<=?", (now,))
            db.execute("""DELETE FROM web_sessions WHERE hash IN (
                          SELECT hash FROM web_sessions WHERE user_id=?
                          ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET 7)""", (user_id,))
            db.execute("INSERT INTO web_sessions(hash,session_id,user_id,csrf_hash,created,expires) VALUES(?,?,?,?,?,?)",
                       (digest(session_token), secrets.token_hex(16), user_id, digest(csrf_token),
                        now, now + WEB_SESSION_SECONDS))
            public = repo.public_user(db, current)
        response.delete_cookie(LOGIN_CSRF_COOKIE, secure=True, httponly=True, samesite="strict")
        response.set_cookie(WEB_COOKIE, session_token, max_age=WEB_SESSION_SECONDS,
                            secure=True, httponly=True, samesite="strict")
        return {"user": public, "account": account_state(current), "csrfToken": csrf_token}

    @app.post("/v1/web/logout")
    def web_logout(request: Request, response: Response):
        repo.rate("web:logout:ip:" + remote_ip(request), 60, 900, "RATE_LIMITED")
        with repo.connection() as db:
            user = authenticate_web(db, request)
        repo.rate("web:logout:" + user["id"], 30, 900, "RATE_LIMITED")
        with repo.connection(True) as db:
            user = authenticate_web(db, request)
            db.execute("DELETE FROM web_sessions WHERE session_id=? AND user_id=?", (user["session_id"], user["id"]))
        response.delete_cookie(WEB_COOKIE, secure=True, httponly=True, samesite="strict")
        return {"ok": True}

    @app.get("/v1/account/sessions")
    def sessions(request: Request):
        repo.rate("account:sessions:ip:" + remote_ip(request), 60, 900, "RATE_LIMITED")
        user, kind = authenticate_account(request)
        repo.rate("account:sessions:" + user["id"], 30, 900, "RATE_LIMITED")
        with repo.connection() as db:
            now = time.time()
            rows = db.execute("""SELECT session_id, 'device' AS kind, device_name, created, expires
                                 FROM sessions WHERE user_id=? AND expires>?
                                 UNION ALL
                                 SELECT session_id, 'web', NULL, created, expires
                                 FROM web_sessions WHERE user_id=? AND expires>?
                                 ORDER BY created DESC""", (user["id"], now, user["id"], now)).fetchall()
        return {"sessions": [{"id": row["session_id"], "kind": row["kind"], "deviceName": row["device_name"],
                              "createdAt": int(row["created"] * 1000), "expiresAt": int(row["expires"] * 1000),
                              "current": row["kind"] == kind and row["session_id"] == user["session_id"]}
                             for row in rows]}

    @app.post("/v1/account/sessions/revoke")
    def revoke(request: Request, response: Response, body: dict = Depends(account_body)):
        repo.rate("account:revoke:ip:" + remote_ip(request), 30, 900, "RATE_LIMITED")
        user, _ = authenticate_account(request)
        repo.rate("account:revoke:" + user["id"], 15, 900, "RATE_LIMITED")
        target = input_text(body, "sessionId", 1, 200)
        with repo.connection(True) as db:
            user, kind = authenticate_account_in(repo, db, request)
            args = (user["id"], target, time.time())
            device = db.execute("DELETE FROM sessions WHERE user_id=? AND session_id=? AND expires>?", args)
            if not device.rowcount:
                web = db.execute("DELETE FROM web_sessions WHERE user_id=? AND session_id=? AND expires>?", args)
                if not web.rowcount:
                    fail(404, "SESSION_NOT_FOUND")
        if kind == "web" and target == user["session_id"]:
            response.delete_cookie(WEB_COOKIE, secure=True, httponly=True, samesite="strict")
        return {"ok": True}
