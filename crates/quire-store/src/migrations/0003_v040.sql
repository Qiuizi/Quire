-- v0.4.0 schema v3（B12）：documents.kind 允许 'image'，并修复历史 HTML 行的 kind。

CREATE TABLE documents_new (
    doc_key         TEXT PRIMARY KEY,
    canonical_path  TEXT NOT NULL,
    blake3_hash     TEXT NOT NULL,
    size_bytes      INTEGER NOT NULL,
    mtime_ns        INTEGER NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('pdf','markdown','text','docx','pptx','xlsx','html','epub','csv','code','image','unknown')),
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
    missing, first_seen_at, last_opened_at, starred, starred_at, language
FROM documents;

DROP TABLE documents;
ALTER TABLE documents_new RENAME TO documents;
CREATE INDEX IF NOT EXISTS idx_documents_path ON documents(canonical_path);
CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(blake3_hash);
CREATE INDEX IF NOT EXISTS idx_documents_starred ON documents(starred, starred_at DESC);

-- 幂等修复：早期版本把 .html/.htm 记为 unknown，统一修正为 html。
UPDATE documents
SET kind = 'html'
WHERE kind = 'unknown'
  AND (lower(canonical_path) LIKE '%.html' OR lower(canonical_path) LIKE '%.htm');