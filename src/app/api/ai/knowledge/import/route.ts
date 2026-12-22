import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadEmbeddingsKey } from '@/lib/ai/config'
import {
  KbImportError,
  dedupeUrls,
  importPages,
  markdownTitle,
  normalizeUrl,
  stripMarkdownFrontmatter,
  validatePublicHttpUrl,
  type KbSourceType,
} from '@/lib/ai/kb-import'
import { upsertKnowledgeDocument } from '@/lib/ai/knowledge-source'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

const MAX_MARKDOWN_BYTES = 1_000_000
const MAX_MARKDOWN_FILES = 20

interface ItemResult {
  url?: string
  filename?: string
  title?: string
  status: 'imported' | 'updated' | 'skipped' | 'failed'
  reason?: string
  id?: string
  warning?: boolean
}

function isMarkdownFilename(filename: string): boolean {
  return /\.(md|markdown)$/i.test(filename)
}

/**
 * POST /api/ai/knowledge/import  (admin+)
 *
 * Two payload shapes:
 *   { urls: string[], sourceType: 'web_page' | 'web_crawl' }
 *     — the user-confirmed subset of a scan preview. URLs are
 *       re-fetched + re-extracted server-side; each imported page
 *       upserts by (account_id, source_url) so re-scans update.
 *   { documents: [{ filename, content }] }
 *     — Markdown uploads (≤1 MB each), title from frontmatter
 *       `title:`, else first `#` heading, else filename.
 *
 * Nothing is saved by the scan route; this is the only write path.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const { key: embeddingsApiKey } = await loadEmbeddingsKey(supabase, accountId)
    const originBaseUrl = new URL(request.url).origin
    const results: ItemResult[] = []

    if (Array.isArray(body?.documents)) {
      const documents = body.documents.slice(0, MAX_MARKDOWN_FILES)
      if (documents.length === 0) {
        return NextResponse.json(
          { error: t('ai.knowledge.noFilesSelected') },
          { status: 400 },
        )
      }
      for (const doc of documents) {
        const filename = typeof doc?.filename === 'string' ? doc.filename : ''
        const content = typeof doc?.content === 'string' ? doc.content : ''
        if (!isMarkdownFilename(filename)) {
          results.push({ filename, status: 'failed', reason: 'unsupported_file_type' })
          continue
        }
        if (Buffer.byteLength(content, 'utf8') > MAX_MARKDOWN_BYTES) {
          results.push({ filename, status: 'failed', reason: 'file_too_large' })
          continue
        }
        const { body: markdown } = stripMarkdownFrontmatter(content)
        if (!markdown.trim()) {
          results.push({ filename, status: 'failed', reason: 'empty_content' })
          continue
        }
        const title = markdownTitle(content, filename)
        try {
          const saved = await upsertKnowledgeDocument(
            supabase,
            accountId,
            userId,
            embeddingsApiKey,
            { title, content: markdown.trim(), sourceType: 'markdown_upload', sourceUrl: null },
          )
          results.push({
            filename,
            title,
            status: 'imported',
            id: saved.id,
            warning: saved.ingestError !== null,
          })
        } catch (err) {
          console.error('[ai/knowledge/import] markdown save error:', err)
          results.push({ filename, title, status: 'failed', reason: 'save_failed' })
        }
      }
      return NextResponse.json({ results })
    }

    if (Array.isArray(body?.urls)) {
      const sourceType: KbSourceType =
        body?.sourceType === 'web_crawl' ? 'web_crawl' : 'web_page'
      const urls = dedupeUrls(
        body.urls.filter((u: unknown): u is string => typeof u === 'string'),
      ).slice(0, 25)
      if (urls.length === 0) {
        return NextResponse.json(
          { error: t('ai.knowledge.noUrlsSelected') },
          { status: 400 },
        )
      }
      const pages = await importPages(urls, { originBaseUrl })
      for (const page of pages) {
        // Re-validate SSRF policy at import time (a URL list is
        // client-supplied even though it came from our own scan).
        try {
          validatePublicHttpUrl(page.url)
        } catch {
          results.push({ url: page.url, status: 'failed', reason: 'blocked_url' })
          continue
        }
        if (page.status === 'empty') {
          results.push({
            url: page.url,
            title: page.extracted?.title,
            status: 'skipped',
            reason: page.reason ?? 'empty_content',
          })
          continue
        }
        if (page.status === 'failed' || !page.extracted) {
          results.push({ url: page.url, status: 'failed', reason: page.reason ?? 'fetch_failed' })
          continue
        }
        const sourceUrl = normalizeUrl(page.url) ?? page.url
        try {
          const saved = await upsertKnowledgeDocument(
            supabase,
            accountId,
            userId,
            embeddingsApiKey,
            {
              title: page.extracted.title,
              content: page.extracted.markdown,
              sourceType,
              sourceUrl,
            },
          )
          results.push({
            url: sourceUrl,
            title: page.extracted.title,
            status: saved.created ? 'imported' : 'updated',
            id: saved.id,
            warning: saved.ingestError !== null,
          })
        } catch (err) {
          console.error('[ai/knowledge/import] web save error:', err)
          results.push({
            url: sourceUrl,
            title: page.extracted.title,
            status: 'failed',
            reason: 'save_failed',
          })
        }
      }
      return NextResponse.json({ results })
    }

    return NextResponse.json(
      { error: t('ai.knowledge.importPayloadRequired') },
      { status: 400 },
    )
  } catch (err) {
    if (err instanceof KbImportError) {
      return NextResponse.json(
        { error: t('ai.knowledge.importFailed') },
        { status: err.code === 'extractor_not_configured' ? 500 : 400 },
      )
    }
    return toErrorResponse(err)
  }
}
