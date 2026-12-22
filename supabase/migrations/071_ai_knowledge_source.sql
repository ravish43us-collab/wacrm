-- ============================================================
-- 071_ai_knowledge_source.sql — KB document provenance
--
-- Knowledge-base documents used to be paste-only (title + content), so
-- a document had no memory of where it came from. Website scans,
-- single-page web imports, and Markdown uploads now record how they
-- arrived:
--
--   - `source_type` — 'paste' | 'web_page' | 'web_crawl' |
--     'markdown_upload'. NULL on rows that predate this migration;
--     the app treats NULL as 'paste' (the only way in before 071).
--   - `source_url` — the normalized URL a web document was imported
--     from (NULL for paste / upload). A partial unique index on
--     (account_id, source_url) makes re-scanning a URL an update of
--     the existing document rather than a duplicate.
--
-- RLS is unchanged (migration 030: members read, admin+ writes).
-- Ingest runs under the service-role client as before.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE ai_knowledge_documents
  ADD COLUMN IF NOT EXISTS source_type text;

ALTER TABLE ai_knowledge_documents
  ADD COLUMN IF NOT EXISTS source_url text;

COMMENT ON COLUMN ai_knowledge_documents.source_type IS
  'Provenance: paste | web_page | web_crawl | markdown_upload. NULL = legacy paste.';
COMMENT ON COLUMN ai_knowledge_documents.source_url IS
  'Normalized source URL for web_page/web_crawl documents; NULL otherwise.';

-- Constrain the provenance vocabulary (idempotent replace).
ALTER TABLE ai_knowledge_documents
  DROP CONSTRAINT IF EXISTS ai_knowledge_documents_source_type_check;
ALTER TABLE ai_knowledge_documents
  ADD CONSTRAINT ai_knowledge_documents_source_type_check
  CHECK (
    source_type IS NULL
    OR source_type IN ('paste', 'web_page', 'web_crawl', 'markdown_upload')
  );

-- One document per (account, source URL): re-scan updates in place.
CREATE UNIQUE INDEX IF NOT EXISTS ai_knowledge_documents_account_source_url_key
  ON ai_knowledge_documents (account_id, source_url)
  WHERE source_url IS NOT NULL;
