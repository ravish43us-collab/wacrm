import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadEmbeddingsKey } from '@/lib/ai/config'
import {
  KbImportError,
  extractPage,
  fetchHtmlPublic,
  validatePublicHttpUrl,
  KB_MIN_MARKDOWN_CHARS,
  type KbSourceType,
} from '@/lib/ai/kb-import'
import { upsertKnowledgeDocument } from '@/lib/ai/knowledge-source'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/ai/knowledge/rescan  (admin+)  { id }
 *
 * Re-fetch + re-extract a web-sourced document's source URL and
 * update it in place (same row, re-chunked/re-embedded).
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const id = typeof body?.id === 'string' ? body.id : ''
    if (!id) {
      return NextResponse.json({ error: t('ai.knowledge.documentIdRequired') }, { status: 400 })
    }

    const { data: doc, error } = await supabase
      .from('ai_knowledge_documents')
      .select('id, source_type, source_url')
      .eq('account_id', accountId)
      .eq('id', id)
      .maybeSingle()
    if (error) {
      console.error('[ai/knowledge/rescan] load error:', error)
      return NextResponse.json({ error: t('ai.knowledge.loadDocFailed') }, { status: 500 })
    }
    if (!doc) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const sourceType: KbSourceType =
      doc.source_type === 'web_crawl' ? 'web_crawl' : 'web_page'
    if (!doc.source_url || (doc.source_type !== 'web_page' && doc.source_type !== 'web_crawl')) {
      return NextResponse.json({ error: t('ai.knowledge.rescanNotWeb') }, { status: 400 })
    }

    validatePublicHttpUrl(doc.source_url)
    const { html, finalUrl } = await fetchHtmlPublic(doc.source_url)
    const extracted = await extractPage(finalUrl, html, {
      originBaseUrl: new URL(request.url).origin,
    })
    if (extracted.charCount < KB_MIN_MARKDOWN_CHARS) {
      return NextResponse.json(
        { error: t('ai.knowledge.rescanEmpty'), success: false },
        { status: 422 },
      )
    }

    const { key: embeddingsApiKey } = await loadEmbeddingsKey(supabase, accountId)
    const saved = await upsertKnowledgeDocument(
      supabase,
      accountId,
      userId,
      embeddingsApiKey,
      {
        title: extracted.title,
        content: extracted.markdown,
        sourceType,
        sourceUrl: doc.source_url,
      },
    )
    return NextResponse.json({
      success: true,
      id: saved.id,
      status: saved.created ? 'imported' : 'updated',
      warning: saved.ingestError !== null,
    })
  } catch (err) {
    if (err instanceof KbImportError) {
      const key =
        err.code === 'blocked_url'
          ? 'ai.knowledge.blockedUrl'
          : err.code === 'extractor_not_configured'
            ? 'ai.knowledge.extractorNotConfigured'
            : 'ai.knowledge.rescanFailed'
      return NextResponse.json(
        { error: t(key as never) },
        { status: err.code === 'extractor_not_configured' ? 500 : 400 },
      )
    }
    return toErrorResponse(err)
  }
}
