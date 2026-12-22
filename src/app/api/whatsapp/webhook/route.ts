import { NextResponse, after } from 'next/server'
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption'
import { processWebhook, supabaseAdmin } from '@/lib/whatsapp/webhook-process'
import {
  landWebhookPayload,
  markWebhookFailed,
  markWebhookProcessed,
} from '@/lib/whatsapp/webhook-inbox'
import {
  verifyMetaWebhookSignature,
  verifyTokenMatches,
} from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'

// The `after()` callback in POST runs within this route's max duration.
// Inbound processing can fan out to per-media Meta verification calls, so
// give it headroom beyond the platform default (Vercel clamps this to the
// plan's ceiling). Tune as needed.
export const maxDuration = 60

// GET - Webhook verification
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const mode = searchParams.get('hub.mode')
    const challenge = searchParams.get('hub.challenge')
    const verifyToken = searchParams.get('hub.verify_token')

    if (mode !== 'subscribe' || !challenge || !verifyToken) {
      return NextResponse.json(
        { error: 'Missing verification parameters' },
        { status: 400 }
      )
    }

    // Fetch all whatsapp configs to check verify tokens
    const { data: configs, error: configError } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('id, verify_token')

    if (configError || !configs) {
      console.error('Error fetching configs for verification:', configError)
      return NextResponse.json(
        { error: 'Verification failed' },
        { status: 403 }
      )
    }

    // Check if any config's verify_token matches. Also collect the
    // matching row so we can opportunistically upgrade its token to
    // GCM if it was still in the legacy CBC format.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let matchedConfig: any = null
    for (const config of configs) {
      if (!config.verify_token) continue
      try {
        if (verifyTokenMatches(decrypt(config.verify_token), verifyToken)) {
          matchedConfig = config
          break
        }
      } catch {
        // Malformed / wrong-key token row — skip it and keep checking.
      }
    }

    if (matchedConfig) {
      // Fire-and-forget GCM upgrade. Safe to run on every subscribe
      // since it's a no-op once the column is already GCM.
      if (isLegacyFormat(matchedConfig.verify_token)) {
        void supabaseAdmin()
          .from('whatsapp_config')
          .update({ verify_token: encrypt(verifyToken) })
          .eq('id', matchedConfig.id)
          .then(({ error }: { error: unknown }) => {
            if (error) {
              console.warn(
                '[webhook] verify_token GCM upgrade failed:',
                (error as { message?: string })?.message ?? error,
              )
            }
          })
      }
      // Return challenge as plain text
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    return NextResponse.json(
      { error: 'Verification token mismatch' },
      { status: 403 }
    )
  } catch (error) {
    console.error('Error in webhook GET verification:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST - Receive messages
export async function POST(request: Request) {
  // Read raw body first so we can HMAC-verify the exact bytes Meta
  // signed. request.json() would re-encode and break the signature.
  const rawBody = await readCappedBody(request)
  if (rawBody === null) {
    console.warn('[webhook] rejected oversized payload')
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }
  const signature = request.headers.get('x-hub-signature-256')

  const signer = verifyMetaWebhookSignature(rawBody, signature)
  if (!signer) {
    // 401 (not 200) — we want Meta's delivery dashboard to show failures
    // loudly if a misconfiguration causes signatures to stop matching,
    // rather than silently eating events.
    console.warn('[webhook] rejected request with invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  type WebhookBody = Parameters<typeof processWebhook>[0]
  let body: WebhookBody
  try {
    body = JSON.parse(rawBody) as WebhookBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Durable landing (migration 072): persist the verified payload
  // BEFORE acking. If the insert fails we return 500 and Meta
  // retries (36h window) — the old ack-then-process order lost
  // messages whose post-ack processing crashed. A byte-identical
  // retry collides on dedupe_key and is acked without re-landing;
  // the original row's fast path / cron drain owns processing.
  let landedId: string | null
  let attemptNo = 1
  try {
    const landed = await landWebhookPayload(supabaseAdmin(), {
      rawBody,
      payload: body,
      signature,
      signer,
    })
    // Fresh landing or a Meta redelivery of an already-landed
    // payload: either way this request gives it a processing
    // attempt now. Re-processing is safe — downstream message
    // inserts are idempotent, so a duplicate attempt (or a cron
    // drain racing this one) cannot double-post a message.
    landedId = landed.id
    attemptNo = (landed.existingAttempts ?? 0) + 1
  } catch (err) {
    console.error(
      '[webhook] landing failed, asking Meta to retry:',
      err instanceof Error ? err.message : err,
    )
    return NextResponse.json({ error: 'Webhook storage unavailable' }, { status: 500 })
  }

  // Fast path: process after the response so we ack Meta within
  // their ~20s timeout (a slow ack triggers Meta retries + duplicate
  // inserts), while `after()` guarantees the work runs to completion
  // (see webhook-process.ts). Failures mark the landed row failed;
  // the cron drain replays it. This MUST stay `after()` rather than
  // a detached promise — on serverless the function can be frozen
  // the moment the response is sent (issue #301).
  after(async () => {
    try {
      await processWebhook(body, signer)
      if (landedId) await markWebhookProcessed(supabaseAdmin(), landedId, attemptNo)
    } catch (error) {
      console.error('Error processing webhook:', error)
      if (landedId) await markWebhookFailed(supabaseAdmin(), landedId, error, attemptNo)
    }
  })

  return NextResponse.json({ status: 'received' }, { status: 200 })
}
