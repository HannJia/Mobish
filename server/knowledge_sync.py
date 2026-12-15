"""Byte ranges into the current knowledge document and verified upload staging."""
import hashlib
import json
import re

INDEX_SCHEMA = """
    CREATE TABLE IF NOT EXISTS knowledge_index(
      user_id TEXT NOT NULL, knowledge_key TEXT NOT NULL, version INTEGER NOT NULL,
      full_hash TEXT NOT NULL, "indexed" INTEGER NOT NULL, metadata TEXT NOT NULL,
      PRIMARY KEY(user_id, knowledge_key, version));
    CREATE TABLE IF NOT EXISTS knowledge_parts(
      user_id TEXT NOT NULL, knowledge_key TEXT NOT NULL, version INTEGER NOT NULL,
      position INTEGER NOT NULL, hash TEXT NOT NULL, offset INTEGER NOT NULL,
      bytes INTEGER NOT NULL, metadata TEXT NOT NULL,
      PRIMARY KEY(user_id, knowledge_key, version, position),
      FOREIGN KEY(user_id, knowledge_key, version)
        REFERENCES knowledge_index(user_id, knowledge_key, version) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS knowledge_part_hash
      ON knowledge_parts(user_id, knowledge_key, version, hash);
    CREATE TABLE IF NOT EXISTS knowledge_upload_parts(
      user_id TEXT NOT NULL, knowledge_key TEXT NOT NULL, hash TEXT NOT NULL,
      payload BLOB NOT NULL, bytes INTEGER NOT NULL, expires REAL NOT NULL,
      PRIMARY KEY(user_id, knowledge_key, hash));
    CREATE INDEX IF NOT EXISTS knowledge_upload_expiry ON knowledge_upload_parts(expires);
"""

UNINDEXED_LIBRARIES = """
    SELECT d.user_id, d.key, d.version FROM documents d
    WHERE d.key GLOB 'knowledge:*' AND d.payload IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM knowledge_index i
                      WHERE (i.user_id, i.knowledge_key, i.version) = (d.user_id, d.key, d.version))
"""
JSON_DECODER = json.JSONDecoder()
JSON_SPACE = re.compile(r"[ \t\r\n]*")


class IndexMismatch(ValueError):
    pass


def _member_offsets(payload, start):
    offsets = {}
    cursor = JSON_SPACE.match(payload, start + 1).end()
    while payload[cursor] != "}":
        name, end = JSON_DECODER.raw_decode(payload, cursor)
        colon = JSON_SPACE.match(payload, end).end()
        value_start = JSON_SPACE.match(payload, colon + 1).end()
        offsets[name] = value_start
        _, end = JSON_DECODER.raw_decode(payload, value_start)
        cursor = JSON_SPACE.match(payload, end).end()
        if payload[cursor] == ",":
            cursor = JSON_SPACE.match(payload, cursor + 1).end()
    return offsets


def _text(value):
    return value if isinstance(value, str) else ""


def _entry_metadata(entry):
    if not isinstance(entry, dict):
        entry = {}
    visibility = entry.get("visibility")
    if isinstance(visibility, dict) and visibility.get("mode") == "never":
        visibility = {"mode": "never"}
    elif (isinstance(visibility, dict) and visibility.get("mode") == "from-chapter"
          and type(visibility.get("chapter")) is int):
        visibility = {"mode": "from-chapter", "chapter": visibility["chapter"]}
    else:
        visibility = None
    return {"entryId": _text(entry.get("id")), "title": _text(entry.get("title")),
            "category": _text(entry.get("category")), "visibility": visibility,
            "contentBytes": len(_text(entry.get("content")).encode("utf-8", errors="surrogatepass"))}


def _part(raw, offset, metadata):
    return {"hash": hashlib.sha256(raw).hexdigest(), "offset": offset, "bytes": len(raw),
            "metadata": metadata}


def index_knowledge_payload(payload: str) -> dict:
    root = JSON_SPACE.match(payload).end()
    if payload[root:root + 1] != "{":
        return {"indexed": False}
    knowledge = _member_offsets(payload, root).get("knowledge")
    if knowledge is None or payload[knowledge] != "{":
        return {"indexed": False}
    fields = _member_offsets(payload, knowledge)
    array = fields.get("entries")
    if array is None or payload[array] != "[":
        return {"indexed": False}

    cursor = JSON_SPACE.match(payload, array + 1).end()
    if payload[cursor] == "]" and cursor != array + 1:
        return {"indexed": False}
    head = payload[:cursor].encode("utf-8")
    offset = len(head)
    entries = []
    if payload[cursor] != "]":
        while True:
            if payload[cursor] in " \t\r\n":
                return {"indexed": False}
            entry, end = JSON_DECODER.raw_decode(payload, cursor)
            raw = payload[cursor:end].encode("utf-8")
            entries.append(_part(raw, offset, _entry_metadata(entry)))
            offset += len(raw)
            if payload[JSON_SPACE.match(payload, end).end()] == "]":
                cursor = end
                break
            if payload[end] != ",":
                return {"indexed": False}
            cursor = end + 1
            offset += 1

    tail = payload[cursor:].encode("utf-8")
    raw = payload.encode("utf-8")
    parts = [read_knowledge_part(raw, part) for part in entries]
    head_part = _part(head, 0, {})
    tail_part = _part(tail, offset, {})
    rebuilt = assemble_knowledge_payload(read_knowledge_part(raw, head_part), parts,
                                         read_knowledge_part(raw, tail_part))
    if rebuilt.encode("utf-8") != raw:
        raise IndexMismatch("Knowledge payload did not round-trip")
    metadata = {name: _text(JSON_DECODER.raw_decode(payload, fields[name])[0]) if name in fields else ""
                for name in ("name", "description")}
    return {"indexed": True, **metadata, "head": head_part, "tail": tail_part, "entries": entries}


def read_knowledge_part(payload_bytes, part) -> bytes:
    return payload_bytes[part["offset"]:part["offset"] + part["bytes"]]


def assemble_knowledge_payload(head, parts, tail) -> str:
    return b"".join((head, b",".join(parts), tail)).decode("utf-8")


def write_knowledge_index(db, user_id, key, version, full_hash, index):
    db.execute("DELETE FROM knowledge_index WHERE user_id=? AND knowledge_key=?", (user_id, key))
    if index is None:
        return
    indexed = index["indexed"]
    metadata = {name: index[name] for name in ("name", "description")} if indexed else {}
    db.execute("INSERT INTO knowledge_index VALUES(?,?,?,?,?,?)",
               (user_id, key, version, full_hash, indexed, json.dumps(metadata)))
    if indexed:
        # Negative positions keep the envelope out of the catalog entry order.
        parts = [index["head"], index["tail"], *index["entries"]]
        db.executemany("INSERT INTO knowledge_parts VALUES(?,?,?,?,?,?,?,?)",
                       ((user_id, key, version, position, part["hash"], part["offset"], part["bytes"],
                         json.dumps(part["metadata"])) for position, part in enumerate(parts, -2)))


def clear_expired_uploads(db, now):
    db.execute("DELETE FROM knowledge_upload_parts WHERE expires<=?", (now,))


def update_knowledge_ready(db):
    if db.execute(UNINDEXED_LIBRARIES + " LIMIT 1").fetchone():
        db.execute("DELETE FROM server_settings WHERE key='knowledge_parts_ready'")
    else:
        db.execute("INSERT OR REPLACE INTO server_settings VALUES('knowledge_parts_ready','1')")
