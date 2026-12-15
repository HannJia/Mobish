import hashlib
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from server import app, knowledge_sync, manage
from server.test_server import env, headers, push, register

KEY = "knowledge:library"
FEATURE = "knowledge-parts-v1"


def entry(identifier="first", content='原文🙂] [ { } "引号"\n后一行\\'):
    return {"id": identifier, "content": content, "title": "标题", "category": "分类",
            "visibility": {"mode": "from-chapter", "chapter": 2},
            "summaryHistory": [{"id": "summary", "summary": "摘要", "summarySource": {"origin": "author"}}],
            "mergedSources": [{"entryId": "source", "sourceVersionId": "v1"}]}


def library(*entries):
    return json.dumps({"kind": "knowledge", "schemaVersion": 3,
                       "knowledge": {"id": "library", "name": "资料🙂", "entries": entries,
                                     "description": "说明]"}}, ensure_ascii=False, separators=(",", ":"))


def post(client, user, endpoint, **fields):
    return client.post(f"/v1/knowledge/{endpoint}", headers=headers(user), json={"key": KEY, **fields})


def upload(client, user, data, hashed=None):
    return client.put("/v1/knowledge/upload-part", headers=headers(user), content=data,
                      params={"key": KEY, "hash": hashed or hashlib.sha256(data).hexdigest()})


def stage(client, user, payload, version=0):
    index = knowledge_sync.index_knowledge_payload(payload)
    refs = [index["head"], *index["entries"], index["tail"]]
    hashes = [ref["hash"] for ref in refs]
    missing = post(client, user, "missing", baseVersion=version, hashes=hashes).json()["missing"]
    for ref in refs:
        if ref["hash"] in missing:
            data = knowledge_sync.read_knowledge_part(payload.encode(), ref)
            response = upload(client, user, data)
            assert response.status_code == 200, response.text
            assert response.json() == {"hash": ref["hash"], "bytes": len(data)}
    return {"baseVersion": version, "head": hashes[0], "parts": hashes[1:-1],
            "tail": hashes[-1], "fullHash": app.digest(payload)}


@pytest.mark.parametrize("entries", [(), (entry(content=""),), (entry(), entry("second", "")),
                                     (entry("second", ""), entry())])
def test_parts_round_trip(entries):
    payload = library(*entries).encode()
    index = knowledge_sync.index_knowledge_payload(payload.decode())
    read = lambda ref: knowledge_sync.read_knowledge_part(payload, ref)
    head, tail = read(index["head"]), read(index["tail"])
    parts = [read(ref) for ref in index["entries"]]
    assert head.endswith(b"[") and tail.startswith(b"]")
    assert [json.loads(raw) for raw in parts] == list(entries)
    assert [ref["metadata"]["contentBytes"] for ref in index["entries"]] == [
        len(item["content"].encode()) for item in entries]
    assert knowledge_sync.assemble_knowledge_payload(head, parts, tail).encode() == payload


def test_old_push_catalog_and_new_commit_pull(env):
    repo, client = env
    user = register(env)
    old = library(entry(), entry("empty", ""))
    assert push(client, user, old, key=KEY).status_code == 200
    catalog = post(client, user, "catalog", version=1).json()
    assert (catalog["key"], catalog["version"], catalog["name"], catalog["description"]) == (KEY, 1, "资料🙂", "说明]")
    assert catalog["fullHash"] == app.digest(old)
    for ref in [catalog["head"], *catalog["entries"], catalog["tail"]]:
        part = post(client, user, "part", version=1, hash=ref["hash"])
        assert part.status_code == 200 and part.headers["content-type"] == "application/octet-stream"
        assert len(part.content) == (ref["partBytes"] if "partBytes" in ref else ref["bytes"])
        assert hashlib.sha256(part.content).hexdigest() == ref["hash"]
    first = catalog["entries"][0]
    assert first["entryId"] == "first" and first["order"] == 0
    assert first["visibility"] == entry()["visibility"]
    updated = library(entry("empty", ""), entry(content="改过的原文"))
    body = stage(client, user, updated, 1)
    assert post(client, user, "part", version=1, hash=body["parts"][1]).status_code == 404
    result = post(client, user, "commit", **body)
    assert result.status_code == 200, result.text
    record = result.json()["record"]
    assert record["version"] == 2 and record["hash"] == app.digest(updated) and "payload" not in record
    pulled = client.post("/v1/sync/pull", headers=headers(user), json={"keys": [KEY]}).json()["records"]
    assert pulled == [{**record, "payload": updated}]
    with repo.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM knowledge_upload_parts").fetchone()[0] == 0
    assert post(client, user, "catalog", version=1).status_code == 409
    assert push(client, user, None, 2, KEY).status_code == 200
    assert post(client, user, "catalog", version=2).status_code == 409
    assert post(client, user, "catalog", version=3).status_code == 404
    with repo.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM knowledge_index").fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM knowledge_parts").fetchone()[0] == 0


def test_isolation_and_missing_parts(env):
    _, client = env
    alice, bob = register(env, "alice"), register(env, "bobby")
    body = stage(client, alice, library(entry()))
    hashes = [body["head"], *body["parts"], body["tail"]]
    assert post(client, alice, "catalog", version=0).status_code == 404
    assert post(client, alice, "missing", baseVersion=0, hashes=hashes).json() == {"missing": []}
    assert post(client, bob, "missing", baseVersion=0, hashes=hashes).json() == {"missing": hashes}
    failed = post(client, bob, "commit", **body)
    assert failed.status_code == 409
    assert failed.json() == {"detail": "Knowledge parts are missing", "missing": hashes}
    assert post(client, alice, "commit", **body).status_code == 200
    assert push(client, bob, library(entry(content="Bobby")), key=KEY).status_code == 200
    assert post(client, bob, "part", version=1, hash=body["parts"][0]).status_code == 404
    assert post(client, bob, "missing", baseVersion=0, hashes=body["parts"]).json() == {"missing": body["parts"]}
    assert post(client, alice, "missing", key="knowledge:other", baseVersion=0, hashes=hashes).json() == {
        "missing": hashes}
    assert upload(client, bob, b"wrong", "0" * 64).status_code == 400


def test_upload_and_commit_size_limits(env, monkeypatch):
    _, client = env
    user, other = register(env), register(env, "reader")
    monkeypatch.setattr(app, "MAX_DOCUMENT", 100)
    assert upload(client, user, b"x" * 101).status_code == 413
    body = stage(client, user, library({"id": "first", "content": "x" * 50}))
    assert post(client, user, "commit", **body).status_code == 413
    monkeypatch.setattr(app, "MAX_ACCOUNT_UPLOADS", 5)
    monkeypatch.setattr(app, "MAX_GLOBAL_UPLOADS", 6)
    assert upload(client, other, b"x").status_code == 413
    monkeypatch.setattr(app, "MAX_GLOBAL_UPLOADS", 10_000)
    first = upload(client, other, b"12345")
    assert first.status_code == 200
    assert upload(client, other, b"12345").json() == first.json()
    assert upload(client, other, b"x").status_code == 413


def test_expired_staging_is_ignored_and_purged(env):
    repo, client = env
    user = register(env)
    old = upload(client, user, b"old").json()["hash"]
    with repo.connection(True) as db:
        db.execute("UPDATE knowledge_upload_parts SET expires=0")
    assert post(client, user, "missing", baseVersion=0, hashes=[old]).json() == {"missing": [old]}
    assert upload(client, user, b"new").status_code == 200
    with repo.connection(True) as db:
        assert db.execute("SELECT COUNT(*) FROM knowledge_upload_parts").fetchone()[0] == 1
        db.execute("UPDATE knowledge_upload_parts SET expires=0")
    app.create_app(repo.directory)
    with repo.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM knowledge_upload_parts").fetchone()[0] == 0


def test_concurrent_commits_and_replayed_winner(env):
    _, client = env
    user = register(env)
    assert push(client, user, library(), key=KEY).status_code == 200
    bodies = [stage(client, user, library(entry(content=text)), 1) for text in ("home", "office")]
    ready = Barrier(2)

    def submit(body):
        with TestClient(client.app) as concurrent_client:
            ready.wait()
            return post(concurrent_client, user, "commit", **body)

    with ThreadPoolExecutor(max_workers=2) as pool:
        one, two = pool.map(submit, bodies)
    assert sorted([one.status_code, two.status_code]) == [200, 409]
    winner, loser = (one, two) if one.status_code == 200 else (two, one)
    assert loser.json() == {"detail": "Document changed on another device"}
    body = next(body for body in bodies if body["fullHash"] == winner.json()["record"]["hash"])
    assert post(client, user, "commit", **body).json() == winner.json()


@pytest.mark.parametrize("payload", [library(entry(), entry(content="duplicate ID")),
                                     library(entry()).replace('"schemaVersion":3', '"schemaVersion":2')])
def test_new_commit_is_stricter_than_old_push(env, payload):
    _, client = env
    user = register(env)
    assert post(client, user, "commit", **stage(client, user, payload)).status_code == 400
    assert push(client, user, payload, key=KEY).status_code == 200
    assert post(client, user, "catalog", version=1).status_code == 200


def test_ready_after_backfill_including_unsplittable_library(env, monkeypatch, capsys):
    repo, client = env
    user = register(env)
    assert FEATURE in client.get("/v1/health").json()["features"]
    compact = library(entry())
    legacy = library(entry(), entry("second")).replace('},{"id"', '}, {"id"').replace('"library"', '"legacy"')
    with repo.connection(True) as db:
        db.executemany("INSERT INTO documents VALUES(?,?,1,?,?,?,1)",
                       [(user["user"]["id"], key, payload, app.digest(payload), len(payload.encode()))
                        for key, payload in [(KEY, compact), ("knowledge:legacy", legacy)]])
    with TestClient(app.create_app(repo.directory)) as reopened:
        assert FEATURE not in reopened.get("/v1/health").json()["features"]
        assert FEATURE not in reopened.get("/v1/sync/manifest", headers=headers(user)).json()["features"]
        monkeypatch.setattr(sys, "argv", ["server.manage", "--data-dir", str(repo.directory), "index-knowledge"])
        manage.main()
        assert "Indexed: 1; skipped (cannot split): 1; failed: 0" in capsys.readouterr().out
        assert FEATURE in reopened.get("/v1/health").json()["features"]
        assert FEATURE in reopened.get("/v1/sync/manifest", headers=headers(user)).json()["features"]
        assert post(reopened, user, "catalog", version=1).status_code == 200
        unavailable = post(reopened, user, "catalog", key="knowledge:legacy", version=1)
        assert unavailable.status_code == 409
        assert unavailable.json() == {"detail": "Knowledge library is not indexed"}
        assert push(reopened, user, legacy + " ", 1, "knowledge:legacy").status_code == 200
    with repo.connection() as db:
        assert db.execute("""SELECT version, "indexed" FROM knowledge_index WHERE knowledge_key='knowledge:legacy'""").fetchone()[:] == (2, 0)


def test_round_trip_failure_does_not_publish_index(env, monkeypatch, capsys):
    repo, client = env
    user = register(env)
    old = library(entry())
    assert push(client, user, old, key=KEY).status_code == 200
    monkeypatch.setattr(knowledge_sync, "assemble_knowledge_payload", lambda *_: "{}")
    # Released clients keep writing: the library is saved without parts, new clients pull it whole.
    assert push(client, user, library(entry(content="change")), 1, KEY).status_code == 200
    unindexed = post(client, user, "catalog", version=2)
    assert unindexed.status_code == 409 and unindexed.json()["detail"] == "Knowledge library is not indexed"
    with repo.connection(True) as db:
        db.execute("DELETE FROM knowledge_index")
    with TestClient(app.create_app(repo.directory)) as reopened:
        with pytest.raises(SystemExit):
            manage.index_knowledge(repo)
        assert "Failed key: 'knowledge:library'" in capsys.readouterr().out
        assert FEATURE not in reopened.get("/v1/health").json()["features"]
    with repo.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM knowledge_index").fetchone()[0] == 0
