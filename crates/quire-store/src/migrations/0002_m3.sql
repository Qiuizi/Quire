-- M3 schema v2：保留现有书库 / 批注 / 书签 / 进度数据，仅做字段与约束扩展。

CREATE TABLE documents_new (
    doc_key         TEXT PRIMARY KEY,
    canonical_path  TEXT NOT NULL,
    blake3_hash     TEXT NOT NULL,
    size_bytes      INTEGER NOT NULL,
    mtime_ns        INTEGER NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('pdf','markdown','text','docx','pptx','xlsx','html','epub','csv','code','unknown')),
    title           TEXT,
    missing         INTEGER NOT NULL DEFAULT 0,
    first_seen_at   TEXT NOT NULL,
    last_opened_at  TEXT NOT NULL,
    starred         INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0,1)),
    starred_at      TEXT,
    language        TEXT
);

INSERT INTO documents_new (
    doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title,
    missing, first_seen_at, last_opened_at, starred, starred_at, language
)
SELECT
    doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title,
    missing, first_seen_at, last_opened_at, 0, NULL, NULL
FROM documents;

DROP TABLE documents;
ALTER TABLE documents_new RENAME TO documents;
CREATE INDEX IF NOT EXISTS idx_documents_path ON documents(canonical_path);
CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(blake3_hash);
CREATE INDEX IF NOT EXISTS idx_documents_starred ON documents(starred, starred_at DESC);

CREATE TABLE annotations_new (
    id              TEXT PRIMARY KEY,
    doc_key         TEXT NOT NULL REFERENCES documents(doc_key) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('highlight','underline','strikeout','note','area')),
    anchor_kind     TEXT NOT NULL CHECK (anchor_kind IN ('pdf','text','docx','pptx','xlsx','epub','csv')),
    anchor_json     TEXT NOT NULL,
    anchor_version  INTEGER NOT NULL DEFAULT 1,
    quote_exact     TEXT,
    quote_prefix    TEXT,
    quote_suffix    TEXT,
    body_md         TEXT,
    color           TEXT,
    content_hash    TEXT NOT NULL,
    anchor_state    TEXT NOT NULL DEFAULT 'ok' CHECK (anchor_state IN ('ok','reanchored','orphaned')),
    sort_key        TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    deleted_at      TEXT
);

INSERT INTO annotations_new (
    id, doc_key, kind, anchor_kind, anchor_json, anchor_version, quote_exact,
    quote_prefix, quote_suffix, body_md, color, content_hash, anchor_state,
    sort_key, created_at, updated_at, deleted_at
)
SELECT
    id, doc_key, kind, anchor_kind, anchor_json, anchor_version, quote_exact,
    quote_prefix, quote_suffix, body_md, color, content_hash, anchor_state,
    sort_key, created_at, updated_at, deleted_at
FROM annotations;

DROP TABLE annotations;
ALTER TABLE annotations_new RENAME TO annotations;
CREATE INDEX IF NOT EXISTS idx_annotations_doc ON annotations(doc_key, sort_key);
CREATE INDEX IF NOT EXISTS idx_annotations_updated ON annotations(updated_at);

CREATE TABLE IF NOT EXISTS library_tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL UNIQUE,
    color TEXT CHECK (color IN ('amber','mist','sage','lotus','slate','mauve') OR color IS NULL),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_tags (
    doc_key TEXT NOT NULL REFERENCES documents(doc_key) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES library_tags(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (doc_key, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_doc_tags_tag ON doc_tags(tag_id);

CREATE TABLE IF NOT EXISTS workspace_layouts (
    window_label TEXT PRIMARY KEY,
    layout_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS companion_notes (
    source_doc_key TEXT PRIMARY KEY REFERENCES documents(doc_key) ON DELETE CASCADE,
    note_doc_key TEXT NOT NULL REFERENCES documents(doc_key) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_companion_note ON companion_notes(note_doc_key);