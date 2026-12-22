import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  drainWebhookInbox,
  landWebhookPayload,
  webhookDedupeKey,
} from './webhook-inbox'
import { signerFromIndex } from './webhook-signature'

const signer = { secret: 's1', hasOtherApps: false, index: 0 }

function fakeDb(insertResult: { data: unknown; error: unknown }) {
  const inserted: Record<string, unknown>[] = []
  const chain: Record<string, unknown> = {
    select: () => chain,
    or: () => chain,
    eq: () => chain,
    lt: () => chain,
    in: () => chain,
    order: () => chain,
    maybeSingle: async () => ({
      data: { id: 'inbox-1', status: 'processed', attempts: 1 },
      error: null,
    }),
    limit: () => Promise.resolve({ data: [], error: null }),
    delete: () => chain,
    update: () => chain,
    then: (resolve: (r: unknown) => unknown) => resolve({ data: [], error: null }),
  }
  const db = {
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push(row)
        return { select: () => ({ single: async () => insertResult }) }
      },
      select: () => chain,
      delete: () => chain,
      update: () => chain,
    }),
  }
  return { db: db as never, inserted }
}

describe('webhookDedupeKey', () => {
  it('is stable for byte-identical Meta retries and differs otherwise', () => {
    expect(webhookDedupeKey('{"a":1}')).toBe(webhookDedupeKey('{"a":1}'))
    expect(webhookDedupeKey('{"a":1}')).not.toBe(webhookDedupeKey('{"a":2}'))
  })
})

describe('landWebhookPayload', () => {
  it('inserts a pending row with signer index (never the secret)', async () => {
    const { db, inserted } = fakeDb({ data: { id: 'inbox-1' }, error: null })
    const result = await landWebhookPayload(db, {
      rawBody: '{"entry":[]}',
      payload: { entry: [] },
      signature: 'sha256=abc',
      signer,
    })
    expect(result).toEqual({ id: 'inbox-1', duplicate: false })
    expect(inserted[0]).toMatchObject({
      dedupe_key: webhookDedupeKey('{"entry":[]}'),
      signer_index: 0,
      status: 'pending',
      attempts: 0,
    })
    expect(JSON.stringify(inserted[0])).not.toContain('s1')
  })

  it('reports a unique-violation as duplicate with the existing row state', async () => {
    const { db } = fakeDb({ data: null, error: { code: '23505', message: 'dup' } })
    await expect(
      landWebhookPayload(db, {
        rawBody: '{}',
        payload: {},
        signature: null,
        signer,
      }),
    ).resolves.toEqual({
      id: 'inbox-1',
      duplicate: true,
      existingStatus: 'processed',
      existingAttempts: 1,
    })
  })

  it('throws on real storage failures so the route can 500 + Meta-retry', async () => {
    const { db } = fakeDb({ data: null, error: { code: '08006', message: 'db down' } })
    await expect(
      landWebhookPayload(db, { rawBody: '{}', payload: {}, signature: null, signer }),
    ).rejects.toMatchObject({ code: '08006' })
  })
})

describe('signerFromIndex', () => {
  const original = process.env.META_APP_SECRET
  afterEach(() => {
    process.env.META_APP_SECRET = original
  })

  it('reconstructs by position and fails closed out of range', () => {
    process.env.META_APP_SECRET = 'alpha,beta,alpha'
    expect(signerFromIndex(1, true)).toEqual({ secret: 'beta', hasOtherApps: true, index: 1 })
    expect(signerFromIndex(5, false)).toBeNull()
  })
})

describe('drainWebhookInbox', () => {
  it('is a no-op when nothing is pending', async () => {
    const { db } = fakeDb({ data: null, error: null })
    await expect(drainWebhookInbox(db)).resolves.toEqual({
      claimed: 0,
      processed: 0,
      failed: 0,
      skipped: 0,
    })
  })
})
