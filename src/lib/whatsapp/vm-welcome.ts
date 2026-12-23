// ============================================================
// Vaikunth Moksha welcome buttons + canned answers (fork-specific).
//
// Deterministic handling for the cases a configured Flow cannot
// guarantee: a greeting/identity message must never go unanswered,
// the first message in a conversation gets tappable buttons, and a
// tap on those buttons routes to a grounded canned answer (or the
// coordinator pause) instead of falling through every engine silent.
//
// WhatsApp limits honoured here: reply buttons max 3 with labels
// ≤20 chars, list messages max 10 rows. Interactive sends only
// happen while reacting to an inbound that just landed, i.e.
// inside the 24-hour customer window by construction.
//
// Every handler is best-effort and never throws: on failure it
// returns false so the normal flows/automations/AI pipeline still
// gets the message — silence from THIS module must never be the
// reason a customer hears nothing.
// ============================================================

import { supabaseAdmin } from '@/lib/ai/admin-client'
import { loadAiConfig } from '@/lib/ai/config'
import {
  engineSendInteractiveButtons,
  engineSendInteractiveList,
  engineSendText,
} from '@/lib/flows/meta-send'
import type { InteractiveButton, InteractiveListSection } from './interactive'

/** The one line a customer always receives before the bot pauses for
 *  a human — on AI handoff and on tapping "Talk to coordinator". */
export const VM_HANDOFF_LINE =
  'Thank you for writing to Vaikunth Moksha. A coordinator will reply here shortly. Please tell us your city here and we will coordinate everything on this chat.'

/**
 * Official coordinator phone (call/WhatsApp), display-ready, from
 * VM_COORDINATOR_PHONE (Vercel env). Empty when unset — no number is
 * ever invented. Same env-config pattern as the AI recipient
 * allowlist (lib/ai/recipient-allowlist.ts).
 */
export function vmCoordinatorPhone(): string {
  return (process.env.VM_COORDINATOR_PHONE || '').trim()
}

/**
 * The line sent the moment the bot pauses for a human. Only invites
 * a call when a real number is configured; otherwise it keeps the
 * customer on this chat (the old copy ended with "please call us"
 * while publishing no number — a guaranteed dead-end).
 */
export function vmHandoffLine(): string {
  const phone = vmCoordinatorPhone()
  return phone
    ? `Thank you for writing to Vaikunth Moksha. A coordinator will reply here shortly. If this is urgent, please call us at ${phone}.`
    : VM_HANDOFF_LINE
}

/** Canned answer when the customer asks for the number meanwhile. */
export function vmContactAnswer(): string {
  const phone = vmCoordinatorPhone()
  if (phone) {
    return `You can call or WhatsApp us at ${phone}. A coordinator will also reply here shortly.`
  }
  return "I'm sorry — we don't have a phone number to share yet. A coordinator will reply here shortly; please tell us your city here and we will coordinate everything on this chat."
}

export const VM_WELCOME_TEXT =
  'Namaste, yes — this is Vaikunth Moksha. We arrange antim sanskar and final rites across Delhi NCR. How can we help?'

const BTN_PASSED: InteractiveButton = { id: 'vm_passed', title: 'Someone has passed' }
const BTN_PRICES: InteractiveButton = { id: 'vm_prices', title: 'Packages & prices' }
const BTN_COORDINATOR: InteractiveButton = { id: 'vm_coordinator', title: 'Talk to coordinator' }
const BTN_TENT: InteractiveButton = { id: 'vm_tent', title: 'Tent + chairs' }
const BTN_MUNICIPAL: InteractiveButton = { id: 'vm_municipal', title: 'Municipal fee' }
const BTN_FREEZER: InteractiveButton = { id: 'vm_freezer', title: 'Freezer hold' }
const BTN_LIVESTREAM: InteractiveButton = { id: 'vm_livestream', title: 'Livestream' }
const BTN_DOCUMENTS: InteractiveButton = { id: 'vm_documents', title: 'Documents needed' }
const BTN_NRI: InteractiveButton = { id: 'vm_nri', title: 'NRI help' }

export const VM_WELCOME_BUTTONS: InteractiveButton[] = [BTN_PASSED, BTN_PRICES, BTN_COORDINATOR]

export const VM_PACKAGE_LIST_SECTIONS: InteractiveListSection[] = [
  {
    title: 'Packages & topics',
    rows: [
      { id: 'vm_pkg_basic', title: 'Basic ₹25,000', description: 'Coordinator, hearse, samagri, pandit' },
      { id: 'vm_pkg_standard', title: 'Standard ₹40,000', description: 'Basic + freezer 24 hrs, flowers, asthi kalash' },
      { id: 'vm_pkg_premium', title: 'Premium ₹70,000', description: 'Standard + livestream, tent + chairs' },
      { id: 'vm_pkg_param', title: 'Param ₹2,00,000 onwards', description: 'Fully customised package' },
      { id: 'vm_tent', title: 'Tent + chairs', description: 'Included in Premium only' },
      { id: 'vm_municipal', title: 'Municipal fee', description: 'Separate at actuals, with receipt' },
      { id: 'vm_nri', title: 'NRI help', description: 'Freezer hold, livestream, coordinator' },
      { id: 'vm_documents', title: 'Documents needed', description: 'ID + hospital papers / MCCD' },
      { id: 'vm_coordinator', title: 'Talk to a person', description: 'A coordinator takes over here' },
    ],
  },
]

const VM_PRICES_TEXT =
  'Our packages, with fixed published pricing:\n\n' +
  '• Basic — ₹25,000 (coordinator, hearse, samagri, pandit, cremation coordination)\n' +
  '• Standard — ₹40,000 (Basic + freezer box 24 hrs, flowers, asthi kalash + day-3/4 coordination, documentation checklist, ₹500 Seva)\n' +
  '• Premium — ₹70,000 (Standard + livestream & recording, senior coordinator, tent + chairs at home, chautha/tehravin, Haridwar asthi visarjan, bhajan/PA, ₹500 Seva)\n' +
  '• Param — ₹2,00,000 onwards (fully customised)\n\n' +
  'Municipal/crematorium fee is separate at actuals with receipt — Delhi MCD CNG/electric cremation is free since June 2026. Tent + chairs is included in Premium only. Your final itemised estimate is confirmed in writing before anything starts.'

interface VmCannedAnswer {
  text: string
  follow: InteractiveButton[]
}

export const VM_ANSWERS: Record<string, VmCannedAnswer> = {
  vm_passed: {
    text:
      "I'm very sorry for your loss. Please don't worry about arranging anything yourself right now — we will take care of the arrangements, you be with your family. " +
      'Message us your city, faith/community, and whether your loved one is at home or in hospital. We dispatch the hearse + freezer and book the priest, and a named coordinator confirms the itemised estimate in writing before anything starts. ' +
      'Keep ready: Aadhaar/ID and hospital papers or medical certificate.',
    follow: [BTN_DOCUMENTS, BTN_PRICES, BTN_COORDINATOR],
  },
  vm_pkg_basic: {
    text:
      'Basic — ₹25,000 fixed, a complete antim sanskar arranged end to end: named coordinator, hearse/mortuary van within Delhi NCR, samagri kit, pandit/granthi for your tradition, cremation ground coordination, and death-registration guidance. Municipal fee separate at actuals (Delhi MCD CNG/electric free since June 2026).',
    follow: [BTN_TENT, BTN_MUNICIPAL, BTN_COORDINATOR],
  },
  vm_pkg_standard: {
    text:
      'Standard — ₹40,000 fixed. Everything in Basic, plus: freezer box up to 24 hours, flowers for the final journey, asthi kalash + day-3/4 sanchay coordination, documentation checklist support, and ₹500 Seva on invoice. A livestream can be added at actuals, quoted in writing first. Tent + chairs is not included in Standard — it is included in Premium.',
    follow: [BTN_LIVESTREAM, BTN_TENT, BTN_COORDINATOR],
  },
  vm_pkg_premium: {
    text:
      'Premium — ₹70,000 fixed. Everything in Standard, plus: private livestream + recording, dedicated senior coordinator, tent + chairs at home, chautha/tehravin support, Haridwar asthi visarjan coordination, bhajan/PA, and ₹500 Seva on invoice.',
    follow: [BTN_MUNICIPAL, BTN_DOCUMENTS, BTN_COORDINATOR],
  },
  vm_pkg_param: {
    text:
      "Param — ₹2,00,000 onwards, fully customised and itemised in writing first: everything in Premium at the highest level of care, multi-day rituals and larger gatherings, outstation/Haridwar arrangements, NRI hosting support, and a larger Seva contribution in your loved one's name.",
    follow: [BTN_NRI, BTN_COORDINATOR],
  },
  vm_tent: {
    text:
      'Tent + chairs at home is included in Premium only. It is not included in Standard, and Basic does not list it. Premium — ₹70,000 fixed for its listed inclusions — includes tent + chairs at home, a private livestream with recording, and chautha/tehravin support.',
    follow: [BTN_PRICES, BTN_MUNICIPAL, BTN_COORDINATOR],
  },
  vm_municipal: {
    text:
      "The municipal/crematorium fee is always shown separately at actuals, with the receipt — never folded invisibly into our price. In Delhi, MCD CNG and electric cremation has been free since June 2026; wood cremation is charged by the quintal at the ground's rate. Anything else at actuals is quoted in writing before you approve.",
    follow: [BTN_PRICES, BTN_DOCUMENTS, BTN_COORDINATOR],
  },
  vm_nri: {
    text:
      'For NRI families we arrange a freezer hold for 24–48 hours while you travel home, a private livestream with recording, and a coordinator who updates you on your time zone, with photos and bills on WhatsApp. You can pay internationally against a written itemised estimate.',
    follow: [BTN_FREEZER, BTN_LIVESTREAM, BTN_COORDINATOR],
  },
  vm_freezer: {
    text:
      'Yes — for NRI families we arrange a freezer hold for 24–48 hours while you travel home, so loved ones can reach in time for the final rites. Standard also includes a freezer box for up to 24 hours; extra freezer days, if needed, are at actuals and quoted in writing before you approve.',
    follow: [BTN_LIVESTREAM, BTN_NRI, BTN_COORDINATOR],
  },
  vm_livestream: {
    text:
      'Premium and Param include a private livestream with recording, shared only with the family members you name, wherever they are. Standard families can add a livestream at actuals, quoted in writing first.',
    follow: [BTN_FREEZER, BTN_PRICES, BTN_COORDINATOR],
  },
  vm_documents: {
    text:
      "Just two papers to keep ready: your loved one's ID (Aadhaar), and the hospital papers or medical certificate (MCCD). If anything is missing, tell us — we will guide you, not send you running.",
    follow: [BTN_PRICES, BTN_MUNICIPAL, BTN_COORDINATOR],
  },
}

const VM_INTERACTIVE_IDS = new Set<string>([
  'vm_passed',
  'vm_prices',
  'vm_coordinator',
  ...Object.keys(VM_ANSWERS),
])

export function isVmInteractiveId(id: string | null | undefined): boolean {
  return !!id && VM_INTERACTIVE_IDS.has(id)
}

/**
 * Greeting / identity detection. Bare greetings are anchored at the
 * start so real questions that merely start with a greeting word
 * embedded in other text still route normally (“hi, what are the
 * prices?” contains a price question and should be answered as one
 * by the AI — the anchored check matches only when the greeting
 * leads, and the caller only uses this to decide the welcome
 * buttons, never to suppress a substantive answer elsewhere).
 * Identity phrases match anywhere.
 */
export function isVmGreetingOrIdentity(text: string): boolean {
  const s = String(text || '').toLowerCase()
  if (
    /vmoksha|vaikunth|who is this|who are you|what is this|are you a bot|your name|aap kaun|yeh kaun|ye kaun|kaun ho aap|यह कौन|आप कौन|कौन है|वैकुंठ|वीमोक्षा/.test(
      s,
    )
  ) {
    return true
  }
  return /^\s*(hi|hii+|hello|helo|hey|namaste|namaskar)\b/.test(s) || /^\s*(नमस्ते|नमस्कार)/.test(s)
}

export type VmTopic = 'prices' | 'nri' | 'urgent' | 'documents' | 'freezer' | 'livestream'

/** Coarse topic guess from the customer's words, used only to pick
 *  follow-up buttons after an answer — never to answer itself. */
export function vmTopicForText(text: string): VmTopic | null {
  const s = ` ${String(text || '').toLowerCase()} `
  if (/passed away|just passed|someone has passed|died|death|urgent|hospital|निधन|मृत्यु|अस्पताल/.test(s)) return 'urgent'
  if (/freezer|फ्रीज़र|फ्रीजर/.test(s)) return 'freezer'
  if (/livestream|live stream|live-stream|लाइवस्ट्रीम/.test(s)) return 'livestream'
  if (/nri|abroad|videsh|विदेश|एनआरआई|प्रवासी/.test(s)) return 'nri'
  if (/document|aadhaar|mccd|death certificate|कागज़|कागजात|दस्तावेज़|आधार/.test(s)) return 'documents'
  if (/price|pricing|cost|package|charges|कीमत|पैकेज|शुल्क/.test(s)) return 'prices'
  return null
}

const VM_TOPIC_FOLLOW_BUTTONS: Record<VmTopic, InteractiveButton[]> = {
  prices: [BTN_TENT, BTN_MUNICIPAL, BTN_COORDINATOR],
  nri: [BTN_FREEZER, BTN_LIVESTREAM, BTN_COORDINATOR],
  urgent: [BTN_DOCUMENTS, BTN_PRICES, BTN_COORDINATOR],
  documents: [BTN_PRICES, BTN_MUNICIPAL, BTN_COORDINATOR],
  freezer: [BTN_LIVESTREAM, BTN_NRI, BTN_COORDINATOR],
  livestream: [BTN_FREEZER, BTN_PRICES, BTN_COORDINATOR],
}

/** Follow-up buttons for a topic, never repeating the button just
 *  tapped, capped at Meta's 3-button limit. */
export function vmFollowButtons(
  topic: VmTopic,
  excludeButtonId?: string,
): InteractiveButton[] {
  return (VM_TOPIC_FOLLOW_BUTTONS[topic] || [])
    .filter((b) => b.id !== excludeButtonId)
    .slice(0, 3)
}

interface VmSendArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
}

/** True when a human owns the thread or the bot is paused — the
 *  welcome module must not butt in then (mirrors the AI gates). */
async function vmThreadIsHumanOwned(conversationId: string): Promise<boolean> {
  try {
    const { data } = await supabaseAdmin()
      .from('conversations')
      .select('assigned_agent_id, ai_autoreply_disabled')
      .eq('id', conversationId)
      .maybeSingle()
    return !!data && (!!data.assigned_agent_id || !!data.ai_autoreply_disabled)
  } catch {
    return false
  }
}

/** Pause auto-reply on this thread and route it to the configured
 *  handoff agent (if any and the thread is unassigned), leaving an
 *  internal summary — same end state as the AI handoff path. */
async function pauseAndAssignToHuman(
  args: VmSendArgs,
  summary: string,
): Promise<void> {
  const db = supabaseAdmin()
  const { data: conv } = await db
    .from('conversations')
    .select('assigned_agent_id')
    .eq('id', args.conversationId)
    .maybeSingle()
  await db
    .from('conversations')
    .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
    .eq('id', args.conversationId)
  if (conv && !conv.assigned_agent_id) {
    const config = await loadAiConfig(db, args.accountId).catch(() => null)
    if (config?.handoffAgentId) {
      await db
        .from('conversations')
        .update({ assigned_agent_id: config.handoffAgentId })
        .eq('id', args.conversationId)
        .is('assigned_agent_id', null)
    }
  }
}

/**
 * Send the welcome greeting with the 3 reply buttons. Returns true
 * when handled (message consumed), false to let the normal pipeline
 * continue (human-owned thread, or the send failed).
 */
export async function sendVmWelcome(args: VmSendArgs): Promise<boolean> {
  try {
    if (await vmThreadIsHumanOwned(args.conversationId)) return false
    await engineSendInteractiveButtons({
      accountId: args.accountId,
      userId: args.userId,
      conversationId: args.conversationId,
      contactId: args.contactId,
      bodyText: VM_WELCOME_TEXT,
      buttons: VM_WELCOME_BUTTONS,
    })
    return true
  } catch (err) {
    console.warn('[vm-welcome] welcome buttons send failed:', err)
    return false
  }
}

/**
 * Route a tap on one of our buttons/list rows. Returns true when
 * the tap was answered (message consumed). The coordinator tap
 * sends the handoff line first, then pauses + assigns.
 */
export async function handleVmInteractiveReply(
  args: VmSendArgs & { replyId: string },
): Promise<boolean> {
  const { replyId } = args
  if (!isVmInteractiveId(replyId)) return false
  try {
    if (await vmThreadIsHumanOwned(args.conversationId)) return false

    if (replyId === 'vm_coordinator') {
      try {
        await engineSendText({
          accountId: args.accountId,
          userId: args.userId,
          conversationId: args.conversationId,
          contactId: args.contactId,
          text: vmHandoffLine(),
        })
      } catch (err) {
        console.warn('[vm-welcome] coordinator line send failed:', err)
      }
      await pauseAndAssignToHuman(
        args,
        'Customer tapped "Talk to coordinator" on the Vaikunth Moksha welcome buttons.',
      )
      return true
    }

    if (replyId === 'vm_prices') {
      let handled = false
      try {
        await engineSendText({
          accountId: args.accountId,
          userId: args.userId,
          conversationId: args.conversationId,
          contactId: args.contactId,
          text: VM_PRICES_TEXT,
        })
        handled = true
      } catch (err) {
        console.warn('[vm-welcome] prices text send failed:', err)
      }
      try {
        await engineSendInteractiveList({
          accountId: args.accountId,
          userId: args.userId,
          conversationId: args.conversationId,
          contactId: args.contactId,
          bodyText:
            'Here are our packages and common topics. Municipal fee is separate at actuals. Pick one:',
          buttonLabel: 'View packages & more',
          sections: VM_PACKAGE_LIST_SECTIONS,
        })
        handled = true
      } catch (err) {
        console.warn('[vm-welcome] package list send failed:', err)
      }
      return handled
    }

    const canned = VM_ANSWERS[replyId]
    if (!canned) return false
    await engineSendText({
      accountId: args.accountId,
      userId: args.userId,
      conversationId: args.conversationId,
      contactId: args.contactId,
      text: canned.text,
    })
    const follow = canned.follow.filter((b) => b.id !== replyId).slice(0, 3)
    if (follow.length > 0) {
      try {
        await engineSendInteractiveButtons({
          accountId: args.accountId,
          userId: args.userId,
          conversationId: args.conversationId,
          contactId: args.contactId,
          bodyText: 'Is there anything else I can help with?',
          buttons: follow,
        })
      } catch (err) {
        console.warn('[vm-welcome] follow-up buttons send failed:', err)
      }
    }
    return true
  } catch (err) {
    console.warn('[vm-welcome] interactive reply handling failed:', err)
    return false
  }
}

/**
 * "What's the number?" — the customer asking HOW to reach a human,
 * as opposed to asking TO be reached ("please call me"), which the
 * normal handoff copy already promises. Number-word anchored so
 * unrelated "number of people in the family" style messages don't
 * match loosely.
 */
export function isVmContactIntent(text: string): boolean {
  const s = String(text || '').toLowerCase().trim()
  if (
    /(what('s| is| is your)?[^?.]*\bnumber\b|your (phone )?number|phone number|contact number|number kya|number chahiye|give me (your |the )?number|share (your |the )?number|call you at|reach you|नंबर क्या|आपका नंबर|फोन नंबर|संपर्क नंबर|नंबर दीजिए|नंबर चाहिए)/.test(
      s,
    )
  ) {
    return true
  }
  return /\bnumber\s*\??$/.test(s)
}

export type VmShadowAction =
  | 'contact'
  | 'greeting'
  | 'prices'
  | 'documents'
  | 'urgent-ack'
  | 'flag-only'

/** Decide what (if anything) the post-handoff shadow responder may
 *  answer. Whitelist only — everything else is flag-only. */
export function vmShadowAction(text: string): VmShadowAction {
  if (isVmContactIntent(text)) return 'contact'
  if (isVmGreetingOrIdentity(text)) return 'greeting'
  const topic = vmTopicForText(text)
  if (topic === 'prices') return 'prices'
  if (topic === 'documents') return 'documents'
  if (topic === 'urgent') return 'urgent-ack'
  return 'flag-only'
}

/** Pure summary builder for the living handoff flag: keeps the
 *  original reason line, prefix-flags it once, appends timestamped
 *  customer asks, and trims oldest entries past ~1200 chars. */
export function vmAppendedSummary(
  existing: string | null | undefined,
  customerText: string,
  date: Date,
): string {
  const time = date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  })
  const clean = String(customerText || '').replace(/\s+/g, ' ').trim().slice(0, 120)
  const existingLines = String(existing || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  let base = existingLines[0] || 'Customer awaiting a coordinator.'
  if (!base.startsWith('🔴')) base = `🔴 Awaiting coordinator — ${base}`
  const lines = [base, ...existingLines.slice(1), `${time} Customer: ${clean}`]
  while (lines.length > 2 && lines.join('\n').length > 1200) {
    lines.splice(1, 1)
  }
  return lines.join('\n')
}

const VM_SHADOW_MAX_ANSWERS = 3

async function appendVmHandoffNote(
  conversationId: string,
  currentSummary: string | null | undefined,
  customerText: string,
): Promise<void> {
  const next = vmAppendedSummary(currentSummary, customerText, new Date())
  await supabaseAdmin()
    .from('conversations')
    .update({ ai_handoff_summary: next })
    .eq('id', conversationId)
}

/**
 * Post-handoff shadow responder. While a thread awaits a human
 * (auto-reply paused) and no human has replied yet:
 *  - EVERY customer message is appended to the handoff flag summary
 *    so the owner sees the latest ask in the inbox banner;
 *  - whitelisted factual follow-ups (contact, greeting, prices,
 *    documents, urgent ack) still get a grounded canned answer,
 *    capped at 3 per handoff episode so the bot never talks over
 *    the incoming human;
 *  - anything else is flag-only (no bot message).
 * Once an agent-sent message exists in the thread, this stands
 * down permanently. Returns true when the message was handled
 * (answered or flag-only) while pending. Never throws.
 */
export async function handleVmPostHandoff(
  args: VmSendArgs & { inboundText: string },
): Promise<boolean> {
  try {
    const db = supabaseAdmin()
    const { data: conv } = await db
      .from('conversations')
      .select('ai_autoreply_disabled, ai_handoff_summary')
      .eq('id', args.conversationId)
      .maybeSingle()
    if (!conv?.ai_autoreply_disabled) return false

    const { data: agentMessages } = await db
      .from('messages')
      .select('id')
      .eq('conversation_id', args.conversationId)
      .eq('sender_type', 'agent')
      .limit(1)
    if (agentMessages && agentMessages.length > 0) return false

    const action = vmShadowAction(args.inboundText)

    try {
      await appendVmHandoffNote(
        args.conversationId,
        conv.ai_handoff_summary,
        args.inboundText,
      )
    } catch (err) {
      console.warn('[vm-welcome] handoff flag update failed:', err)
    }

    if (action === 'flag-only') return true

    const { count } = await db
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .eq('conversation_id', args.conversationId)
      .eq('sender_type', 'bot')
      .ilike('content_text', '%coordinator will reply here shortly%')
    // 1 = the handoff line itself; shadow answers are capped on top.
    if ((count ?? 0) >= 1 + VM_SHADOW_MAX_ANSWERS) return true

    const suffix = ' A coordinator will reply here shortly.'
    if (action === 'contact') {
      await engineSendText({
        accountId: args.accountId,
        userId: args.userId,
        conversationId: args.conversationId,
        contactId: args.contactId,
        text: vmContactAnswer(),
      })
    } else if (action === 'greeting') {
      await engineSendInteractiveButtons({
        accountId: args.accountId,
        userId: args.userId,
        conversationId: args.conversationId,
        contactId: args.contactId,
        bodyText: `${VM_WELCOME_TEXT}${suffix}`,
        buttons: VM_WELCOME_BUTTONS,
      })
    } else if (action === 'prices') {
      await engineSendText({
        accountId: args.accountId,
        userId: args.userId,
        conversationId: args.conversationId,
        contactId: args.contactId,
        text: `${VM_PRICES_TEXT}\n\nA coordinator will reply here shortly.`,
      })
    } else if (action === 'documents') {
      await engineSendText({
        accountId: args.accountId,
        userId: args.userId,
        conversationId: args.conversationId,
        contactId: args.contactId,
        text: `${VM_ANSWERS.vm_documents.text}${suffix}`,
      })
    } else if (action === 'urgent-ack') {
      await engineSendText({
        accountId: args.accountId,
        userId: args.userId,
        conversationId: args.conversationId,
        contactId: args.contactId,
        text: `Thank you for telling us — noted. A coordinator will reply here shortly, and we'll take care of everything from here.`,
      })
    }
    return true
  } catch (err) {
    console.warn('[vm-welcome] post-handoff handling failed:', err)
    return false
  }
}

/**
 * After a successful AI answer on a known topic, attach up to 3
 * predicted follow-up buttons. Runs inside the 24h window by
 * construction (reacting to the inbound just landed). Unknown
 * topic → plain text only, nothing sent. Never throws.
 */
export async function attachVmFollowUps(
  args: VmSendArgs & { inboundText: string },
): Promise<void> {
  try {
    const topic = vmTopicForText(args.inboundText)
    if (!topic) return
    const buttons = vmFollowButtons(topic)
    if (buttons.length === 0) return
    await engineSendInteractiveButtons({
      accountId: args.accountId,
      userId: args.userId,
      conversationId: args.conversationId,
      contactId: args.contactId,
      bodyText: 'Is there anything else I can help with?',
      buttons,
    })
  } catch (err) {
    console.warn('[vm-welcome] follow-up buttons send failed:', err)
  }
}
