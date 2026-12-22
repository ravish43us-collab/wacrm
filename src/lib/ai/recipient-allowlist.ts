import { phonesMatch } from '@/lib/whatsapp/phone-utils'

// ============================================================
// Operator-controlled per-recipient allowlist (server env only —
// never user/account input):
//
//   AI_AUTO_REPLY_UNLIMITED_PHONES — comma-separated numbers whose
//   threads bypass the per-conversation AI reply cap, and whose
//   "clear text" WhatsApp command wipes their server-side thread
//   for a fresh demo (see webhook-process.ts).
// ============================================================

/** int4 max — passed to claim_ai_reply_slot for exempt numbers. */
export const AI_AUTO_REPLY_UNLIMITED_MAX = 2147483647

export function isAutoReplyCapExempt(
  phone: string | null | undefined,
  allowlist: string | undefined = process.env.AI_AUTO_REPLY_UNLIMITED_PHONES,
): boolean {
  if (!phone || !allowlist) return false
  return allowlist
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .some((entry) => phonesMatch(phone, entry))
}

/**
 * The demo-reset command: an allowlisted sender texting exactly
 * "clear text" (case/whitespace/trailing-punctuation insensitive)
 * wipes their own server-side conversation history.
 */
export function isClearTextCommand(text: string | null | undefined): boolean {
  if (!text) return false
  const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!]+$/, '')
  return normalized === 'clear text'
}
