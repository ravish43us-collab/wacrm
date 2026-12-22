import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  KbImportError,
  scanWebsite,
  validatePublicHttpUrl,
} from '@/lib/ai/kb-import'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

function sendKbError(err: unknown) {
  if (err instanceof KbImportError) {
    const key =
      err.code === 'blocked_url'
        ? 'ai.knowledge.blockedUrl'
        : err.code === 'invalid_url'
          ? 'ai.knowledge.invalidUrl'
          : err.code === 'extractor_not_configured'
            ? 'ai.knowledge.extractorNotConfigured'
            : 'ai.knowledge.scanFailed'
    return NextResponse.json(
      { error: t(key as never) },
      { status: err.code === 'extractor_not_configured' ? 500 : 400 },
    )
  }
  console.error('[ai/knowledge/scan] error:', err)
  return NextResponse.json({ error: t('ai.knowledge.scanFailed') }, { status: 500 })
}

/**
 * POST /api/ai/knowledge/scan  (admin+)
 *
 * Preview a single page or a whole-site crawl (sitemap first, BFS
 * fallback). Saves nothing — the import route re-fetches the URLs
 * the user kept after reviewing this preview.
 */
export async function POST(request: Request) {
  try {
    const { userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb-scan:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const rawUrl = typeof body?.url === 'string' ? body.url.trim() : ''
    if (!rawUrl) {
      return NextResponse.json(
        { error: t('ai.knowledge.scanUrlRequired') },
        { status: 400 },
      )
    }
    const mode = body?.mode === 'crawl' ? 'crawl' : 'single'
    const maxPages =
      typeof body?.maxPages === 'number' ? body.maxPages : undefined
    const maxDepth =
      typeof body?.maxDepth === 'number' ? body.maxDepth : undefined

    // Fail fast on an unsafe/submittable URL before any fetching.
    validatePublicHttpUrl(rawUrl)

    const result = await scanWebsite(rawUrl, {
      mode,
      maxPages,
      maxDepth,
      originBaseUrl: new URL(request.url).origin,
    })
    return NextResponse.json(result)
  } catch (err) {
    if (err instanceof KbImportError) return sendKbError(err)
    return toErrorResponse(err)
  }
}
