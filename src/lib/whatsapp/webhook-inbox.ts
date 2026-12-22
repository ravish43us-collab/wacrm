import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { processWebhook } from './webhook-process'
import { signerFromIndex, type WebhookSigner } from './webhook-signature'

// ============================================================
// Durable WhatsApp webhook landing zone (migration 072).
//
// Flow: the webhook route verifies the signature, lands the raw
// payload here, and only then acks Meta. The fast path processes
// immediately (and marks the row); the cron drain replays
// anything left pending/failed. A landing failure surfaces as a
// non-200 to Meta, whose own retries (36h) cover DB outages —
// the exact case the old ack-then-process design silently lost.
//
// Dedupe: Meta retries are byte-identical, so the SHA-256 of the
// raw body is the unique key. Replays are additionally deduped
// downstream by the messages table's (conversation, mid) index.
// ============================================================

export const WEBHOOK_INBOX_MAX_ATTEMPTS = 5
const STALE_CLAIM_MS = 10 * 60_000
const PROCESSED_RETENTION_MS = 7 * 24 * 60 * 60_000

export function webhookDedupeKey(rawBody: string): string {
  return createHash('sha256').update(rawBody).digest('hex')
}

export interface LandWebhookInput {
  rawBody: string
  payload: unknown
  signature: string | null
  signer: WebhookSigner
}

export interface LandWebhookResult {
  /** Null when this exact payload was already landed (Meta retry). */
  id: string | null
  duplicate: boolean
  /** Existing row state on duplicate (informational; callers re-attempt processing). */
  existingStatus?: string | null
  existingAttempts?: number
}

export async function landWebhookPayload(
  db: SupabaseClient,
  input: LandWebhookInput,
): Promise<LandWebhookResult> {
  const { data, error } = await db
    .from('webhook_inbox')
    .insert({
      dedupe_key: webhookDedupeKey(input.rawBody),
      payload: input.payload,
      signature: input.signature,
      signer_index: input.signer.index ?? 0,
      has_other_apps: input.signer.hasOtherApps,
      status: 'pending',
      attempts: 0,
    })
    .select('id')
    .single()
  if (error) {
    if ((error as { code?: string }).code === '23505') {
      // Already landed (Meta retry of a byte-identical payload).
      // Surface the existing row state: a 'processed' row can ack
      // immediately, but pending/failed rows must still be given
      // their processing attempt on this redelivery.
      const { data: existing } = await db
        .from('webhook_inbox')
        .select('id, status, attempts')
        .eq('dedupe_key', webhookDedupeKey(input.rawBody))
        .maybeSingle()
      return {
        id: (existing?.id as string | undefined) ?? null,
        duplicate: true,
        existingStatus: (existing?.status as string | undefined) ?? null,
        existingAttempts: (existing?.attempts as number | undefined) ?? 0,
      }
    }
    throw error
  }
  return { id: data.id as string, duplicate: false }
}

function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  return msg.slice(0, 1000)
}

export async function markWebhookProcessed(
  db: SupabaseClient,
  id: string,
  attempts = 1,
): Promise<void> {
  const { error } = await db
    .from('webhook_inbox')
    .update({
      status: 'processed',
      attempts,
      processed_at: new Date().toISOString(),
      last_error: null,
      claimed_at: null,
    })
    .eq('id', id)
  if (error) console.error('[webhook-inbox] mark processed failed:', error.message)
}

export async function markWebhookFailed(
  db: SupabaseClient,
  id: string,
  err: unknown,
  attempts = 1,
): Promise<void> {
  const { error } = await db
    .from('webhook_inbox')
    .update({
      status: 'failed',
      attempts,
      last_error: errorMessage(err),
      claimed_at: null,
    })
    .eq('id', id)
  if (error) console.error('[webhook-inbox] mark failed failed:', error.message)
}

interface InboxRow {
  id: string
  payload: unknown
  signer_index: number
  has_other_apps: boolean
  attempts: number
  status: string
}

export interface DrainResult {
  claimed: number
  processed: number
  failed: number
  skipped: number
}

/**
 * Replay landed payloads that never completed: rows still
 * `pending`, `failed` below the attempt cap, or `processing`
 * claims gone stale (worker died mid-flight). Each row is claimed
 * with a conditional update by id (the same two-step pattern the
 * automations cron uses) so overlapping drains can't double-run.
 */
export async function drainWebhookInbox(
  db: SupabaseClient,
  opts: { limit?: number; maxAttempts?: number } = {},
): Promise<DrainResult> {
  const limit = opts.limit ?? 20
  const maxAttempts = opts.maxAttempts ?? WEBHOOK_INBOX_MAX_ATTEMPTS
  const staleBefore = new Date(Date.now() - STALE_CLAIM_MS).toISOString()

  const [fresh, stale] = await Promise.all([
    db
      .from('webhook_inbox')
      .select('id, payload, signer_index, has_other_apps, attempts, status')
      .or(`status.eq.pending,and(status.eq.failed,attempts.lt.${maxAttempts})`)
      .order('received_at', { ascending: true })
      .limit(limit),
    db
      .from('webhook_inbox')
      .select('id, payload, signer_index, has_other_apps, attempts, status')
      .eq('status', 'processing')
      .lt('claimed_at', staleBefore)
      .order('received_at', { ascending: true })
      .limit(limit),
  ])
  if (fresh.error) throw fresh.error
  if (stale.error) throw stale.error

  const candidates = new Map<string, InboxRow>()
  for (const row of [...(fresh.data ?? []), ...(stale.data ?? [])]) {
    candidates.set(row.id as string, row as InboxRow)
  }

  const result: DrainResult = { claimed: 0, processed: 0, failed: 0, skipped: 0 }
  for (const row of [...candidates.values()].slice(0, limit)) {
    const nextAttempts = (row.attempts ?? 0) + 1
    const { data: claimedRows, error: claimError } = await db
      .from('webhook_inbox')
      .update({ status: 'processing', claimed_at: new Date().toISOString(), attempts: nextAttempts })
      .eq('id', row.id)
      .eq('status', row.status)
      .select('id')
    if (claimError || !claimedRows || claimedRows.length === 0) {
      result.skipped++
      continue
    }
    result.claimed++

    const signer = signerFromIndex(row.signer_index, row.has_other_apps)
    if (!signer) {
      await markWebhookFailed(db, row.id, new Error('signer_secret_unavailable'), nextAttempts)
      result.failed++
      continue
    }
    try {
      await processWebhook(row.payload as Parameters<typeof processWebhook>[0], signer)
      await markWebhookProcessed(db, row.id, nextAttempts)
      result.processed++
    } catch (err) {
      console.error('[webhook-inbox] drain processing failed:', errorMessage(err))
      await markWebhookFailed(db, row.id, err, nextAttempts)
      result.failed++
    }
  }

  // Retention: drop processed rows past the replay window (bounded).
  try {
    const cutoff = new Date(Date.now() - PROCESSED_RETENTION_MS).toISOString()
    const { data: old } = await db
      .from('webhook_inbox')
      .select('id')
      .eq('status', 'processed')
      .lt('processed_at', cutoff)
      .limit(500)
    if (old && old.length > 0) {
      await db
        .from('webhook_inbox')
        .delete()
        .in('id', old.map((r: { id: string }) => r.id))
    }
  } catch (err) {
    console.error('[webhook-inbox] cleanup failed:', errorMessage(err))
  }

  return result
}
