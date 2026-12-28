-- M2-T2 索引库 schema（可重建，独立于 quire-library.sqlite）
-- 版本：1

CREATE TABLE IF NOT EXISTS chunks (
  chunk_id     INTEGER PRIMARY KEY,
  doc_key      TEXT NOT NULL,
  blake3_hash  TEXT NOT NULL,
  unit_kind    TEXT NOT NULL,
  unit_index   INTEGER NOT NULL,
  locator_json TEXT NOT NULL,
  body         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_key);

CREATE TABLE IF NOT EXISTS index_state (
  doc_key           TEXT PRIMARY KEY,
  blake3_hash       TEXT NOT NULL,
  extractor_version INTEGER NOT NULL,
  indexed_at        TEXT NOT NULL,
  status            TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS fts_tri USING fts5(
  body, content='chunks', content_rowid='chunk_id', tokenize='trigram'
);

CREATE VIRTUAL TABLE IF NOT EXISTS fts_cjk USING fts5(
  terms, tokenize='unicode61'
);