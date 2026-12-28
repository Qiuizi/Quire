-- M2-T1 真相库初始 schema（文档身份 / 批注 / 书签 / 阅读进度）
-- 版本：1

CREATE TABLE IF NOT EXISTS schema_migrations (
  version      INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  applied_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  doc_key         TEXT PRIMARY KEY,
  canonical_path  TEXT NOT NULL,
  blake3_hash     TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL,
  mtime_ns        INTEGER NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('pdf','markdown','text','docx','pptx','xlsx','unknown')),
  title           TEXT,
  missing         INTEGER NOT NULL DEFAULT 0,
  first_seen_at   TEXT NOT NULL,
  last_opened_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_path ON documents(canonical_path);
CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(blake3_hash);

CREATE TABLE IF NOT EXISTS document_paths (
  doc_key         TEXT NOT NULL REFERENCES documents(doc_key) ON DELETE CASCADE,
  canonical_path  TEXT NOT NULL,
  seen_at         TEXT NOT NULL,
  PRIMARY KEY (doc_key, canonical_path)
);

CREATE TABLE IF NOT EXISTS annotations (
  id              TEXT PRIMARY KEY,
  doc_key         TEXT NOT NULL REFERENCES documents(doc_key) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('highlight','underline','note','area')),
  anchor_kind     TEXT NOT NULL CHECK (anchor_kind IN ('pdf','text','docx','pptx','xlsx')),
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
CREATE INDEX IF NOT EXISTS idx_annotations_doc ON annotations(doc_key, sort_key);
CREATE INDEX IF NOT EXISTS idx_annotations_updated ON annotations(updated_at);

CREATE TABLE IF NOT EXISTS tags (
  id    INTEGER PRIMARY KEY,
  name  TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS annotation_tags (
  annotation_id TEXT NOT NULL REFERENCES annotations(id) ON DELETE CASCADE,
  tag_id        INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (annotation_id, tag_id)
);

CREATE TABLE IF NOT EXISTS bookmarks (
  id            TEXT PRIMARY KEY,
  doc_key       TEXT NOT NULL REFERENCES documents(doc_key) ON DELETE CASCADE,
  anchor_kind   TEXT NOT NULL,
  anchor_json   TEXT NOT NULL,
  label         TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reading_progress (
  doc_key       TEXT PRIMARY KEY REFERENCES documents(doc_key) ON DELETE CASCADE,
  locator_json  TEXT NOT NULL,
  progress      REAL,
  zoom          REAL,
  updated_at    TEXT NOT NULL
);