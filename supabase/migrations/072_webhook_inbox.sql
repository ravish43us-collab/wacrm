-- ============================================================
-- 072_webhook_inbox.sql — durable WhatsApp webhook landing table
--
-- The webhook route used to ack Meta with 200 and process the
-- payload in a fire-and-forget `after()` callback. If processing
-- crashed after the ack, the message was lost: Meta saw success
-- and never retried. This table is the durable landing zone:
--
--   1. The route verifies the signature, INSERTs the raw payload
--      here, and only then acks 200. An insert failure returns
--      500, so Meta's own retries (36h window) cover DB outages.
--   2. The fast path processes immediately as before; the cron
--      drain (GET /api/automations/cron) replays anything left
--      pending/failed — crash survivors are retried, poison
--      payloads stop after WEBHOOK_INBOX_MAX_ATTEMPTS attempts
--      and stay visible as 'failed' rows for manual replay.
--
-- `dedupe_key` is the SHA-256 of the raw request body: Meta
-- retries deliver byte-identical payloads, so a retry collides
-- on the unique index and is acked without re-landing.
-- `signer_index` is the position of the matched secret in the
-- deduplicated META_APP_SECRET list at receipt time (the secret
-- itself is never stored); the drain reconstructs the signer
-- from the current env to keep multi-app binding checks working.
--
-- RLS: enabled with no policies — only the service-role client
-- (which bypasses RLS) reads/writes, matching the webhook path.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS webhook_inbox (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key     text NOT NULL,
  payload        jsonb NOT NULL,
  signature      text,
  signer_index   integer NOT NULL DEFAULT 0,
  has_other_apps boolean NOT NULL DEFAULT false,
  status         text NOT NULL DEFAULT 'pending',
  attempts       integer NOT NULL DEFAULT 0,
  last_error     text,
  claimed_at     timestamptz,
  received_at    timestamptz NOT NULL DEFAULT now(),
  processed_at   timestamptz,
  CONSTRAINT webhook_inbox_status_check
    CHECK (status IN ('pending', 'processing', 'processed', 'failed'))
);

CREATE UNIQUE INDEX IF NOT EXISTS webhook_inbox_dedupe_key_key
  ON webhook_inbox (dedupe_key);

CREATE INDEX IF NOT EXISTS webhook_inbox_status_received_idx
  ON webhook_inbox (status, received_at);

ALTER TABLE webhook_inbox ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE webhook_inbox IS
  'Durable landing zone for WhatsApp webhook POSTs: inserted before the 200 ack, drained by fast path + cron. See migration 072.';
