import { describe, expect, it } from 'vitest'
import {
  VM_ANSWERS,
  VM_HANDOFF_LINE,
  VM_PACKAGE_LIST_SECTIONS,
  VM_WELCOME_BUTTONS,
  VM_WELCOME_TEXT,
  isVmGreetingOrIdentity,
  isVmInteractiveId,
  vmFollowButtons,
  vmTopicForText,
} from './vm-welcome'

describe('isVmGreetingOrIdentity', () => {
  it.each(['Hi', 'hello', 'Namaste', 'नमस्ते', '  hi there'])(
    'treats %j as a greeting',
    (text) => {
      expect(isVmGreetingOrIdentity(text)).toBe(true)
    },
  )

  it.each([
    'Is this VMoksha?',
    'is this Vaikunth Moksha?',
    'Who is this?',
    'who are you',
    'आप कौन हैं?',
  ])('treats %j as an identity question', (text) => {
    expect(isVmGreetingOrIdentity(text)).toBe(true)
  })

  it('does not treat a substantive question as a greeting', () => {
    expect(isVmGreetingOrIdentity('What are your package prices?')).toBe(false)
    expect(isVmGreetingOrIdentity('Someone has passed away')).toBe(false)
    expect(isVmGreetingOrIdentity('I need a freezer box tonight')).toBe(false)
  })
})

describe('welcome copy and WhatsApp limits', () => {
  it('uses the exact brief greeting and handoff line', () => {
    expect(VM_WELCOME_TEXT).toBe(
      'Namaste, yes — this is Vaikunth Moksha. We arrange antim sanskar and final rites across Delhi NCR. How can we help?',
    )
    expect(VM_HANDOFF_LINE).toBe(
      'Thank you for writing to Vaikunth Moksha. A coordinator will reply here shortly. If this is urgent, please call us.',
    )
  })

  it('welcome buttons fit the 3-button / 20-char limits', () => {
    expect(VM_WELCOME_BUTTONS).toHaveLength(3)
    for (const b of VM_WELCOME_BUTTONS) {
      expect(b.title.length).toBeLessThanOrEqual(20)
    }
    expect(VM_WELCOME_BUTTONS.map((b) => b.id)).toEqual([
      'vm_passed',
      'vm_prices',
      'vm_coordinator',
    ])
  })

  it('package list fits the 10-row limit with row titles ≤24 chars', () => {
    const rows = VM_PACKAGE_LIST_SECTIONS.flatMap((s) => s.rows)
    expect(rows.length).toBeLessThanOrEqual(10)
    for (const row of rows) {
      expect(row.title.length).toBeLessThanOrEqual(24)
    }
    expect(rows.map((r) => r.id)).toContain('vm_pkg_basic')
    expect(rows.map((r) => r.id)).toContain('vm_coordinator')
  })

  it('every canned follow-up set fits button limits', () => {
    for (const answer of Object.values(VM_ANSWERS)) {
      for (const b of answer.follow) {
        expect(b.title.length).toBeLessThanOrEqual(20)
      }
    }
  })
})

describe('canned answers stay grounded', () => {
  it('tent + chairs is Premium only', () => {
    expect(VM_ANSWERS.vm_tent.text).toContain('included in Premium only')
    expect(VM_ANSWERS.vm_tent.text).toContain('not included in Standard')
  })

  it('₹500 Seva is Standard/Premium', () => {
    expect(VM_ANSWERS.vm_pkg_standard.text).toContain('₹500 Seva')
    expect(VM_ANSWERS.vm_pkg_premium.text).toContain('₹500 Seva')
    expect(VM_ANSWERS.vm_pkg_basic.text).not.toContain('₹500 Seva')
  })
})

describe('isVmInteractiveId', () => {
  it('recognises our button and list ids only', () => {
    expect(isVmInteractiveId('vm_prices')).toBe(true)
    expect(isVmInteractiveId('vm_pkg_premium')).toBe(true)
    expect(isVmInteractiveId('existing')).toBe(false)
    expect(isVmInteractiveId(null)).toBe(false)
    expect(isVmInteractiveId(undefined)).toBe(false)
  })
})

describe('vmTopicForText + vmFollowButtons', () => {
  it.each([
    ['What are your prices?', 'prices'],
    ['I live abroad in Toronto', 'nri'],
    ['My father passed away yesterday', 'urgent'],
    ['Which documents do I need?', 'documents'],
    ['Can you hold a freezer box?', 'freezer'],
    ['Is a livestream possible?', 'livestream'],
  ] as const)('maps %j to %s', (text, topic) => {
    expect(vmTopicForText(text)).toBe(topic)
  })

  it('returns null for unknown topics', () => {
    expect(vmTopicForText('hello')).toBeNull()
    expect(vmTopicForText('thanks!')).toBeNull()
  })

  it('never repeats the button just tapped and caps at 3', () => {
    const buttons = vmFollowButtons('prices', 'vm_tent')
    expect(buttons.map((b) => b.id)).not.toContain('vm_tent')
    expect(buttons.length).toBeLessThanOrEqual(3)
    expect(vmFollowButtons('nri')[0]?.id).toBe('vm_freezer')
  })
})
