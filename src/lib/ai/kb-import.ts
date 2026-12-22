import { isIP } from 'node:net'
import { pinnedFetch, isBlockedDestinationError, type PinnedFetchInit } from '@/lib/webhooks/pinned-fetch'
import { isDeliverableUrl, isPrivateOrReservedIp } from '@/lib/webhooks/ssrf'

// ============================================================
// Knowledge-base web import: URL hygiene, SSRF-safe fetching,
// crawl discovery (sitemap / BFS), and the client for the Python
// extractor (api/kb_extract.py — BeautifulSoup + markdownify).
//
// The Next.js side owns every network decision: the Python function
// never fetches URLs, it only parses HTML it is handed, so SSRF
// protection lives here and nowhere else. Fetches go through the
// existing rebinding-safe `pinnedFetch` (the resolved IP is
// validated at connect time, inside the DNS lookup — not merely
// checked and then re-resolved by a second lookup).
// ============================================================

export type KbSourceType = 'paste' | 'web_page' | 'web_crawl' | 'markdown_upload'

export const KB_MIN_MARKDOWN_CHARS = 200
export const KB_MAX_CRAWL_PAGES = 25
export const KB_MAX_CRAWL_DEPTH = 2
export const KB_MAX_HTML_BYTES = 2 * 1024 * 1024
export const KB_FETCH_TIMEOUT_MS = 10_000
export const KB_MAX_REDIRECTS = 3

export class KbImportError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'KbImportError'
    this.code = code
  }
}

export interface ExtractedPage {
  url: string
  title: string
  description: string | null
  canonicalUrl: string | null
  markdown: string
  charCount: number
  links: string[]
}

export type ScannedPageStatus = 'ok' | 'empty' | 'failed' | 'skipped'

export interface ScannedPage {
  url: string
  title: string | null
  charCount: number | null
  status: ScannedPageStatus
  reason?: string
}

type FetchImpl = (url: string, init: PinnedFetchInit) => Promise<Response>

// ------------------------------------------------------------
// URL normalisation / dedupe
// ------------------------------------------------------------

const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'msclkid', 'igshid', '_ga', '_gl', 'mc_cid', 'mc_eid',
])

/**
 * Canonical form used as document identity (source_url) and crawl
 * dedupe key: http(s) only, no credentials, no fragment, tracking
 * params removed, query sorted, default ports dropped (by URL),
 * trailing slash dropped (except root). Returns null for anything
 * that isn't a usable absolute http(s) URL.
 */
export function normalizeUrl(raw: string, base?: string): string | null {
  let url: URL
  try {
    url = base ? new URL(raw, base) : new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_') || TRACKING_PARAMS.has(key.toLowerCase())) {
      url.searchParams.delete(key)
    }
  }
  url.searchParams.sort()
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  }
  return url.toString()
}

const SECOND_LEVEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'com.br',
  'co.jp', 'co.kr', 'com.cn', 'com.tw', 'co.in', 'com.mx', 'co.za',
])

/** eTLD+1 approximation (last 2 labels, last 3 under common 2-level suffixes). */
export function registrableDomain(hostname: string): string {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(host)) return host
  const labels = host.split('.').filter(Boolean)
  if (labels.length <= 2) return host
  const lastTwo = labels.slice(-2).join('.')
  return SECOND_LEVEL_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo
}

export function sameRegistrableDomain(a: string, b: string): boolean {
  return registrableDomain(new URL(a).hostname) === registrableDomain(new URL(b).hostname)
}

export function dedupeUrls(urls: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const u of urls) {
    const n = normalizeUrl(u)
    if (n && !seen.has(n)) {
      seen.add(n)
      out.push(n)
    }
  }
  return out
}

// ------------------------------------------------------------
// Crawl policy: paths and file types we never import
// ------------------------------------------------------------

const SKIP_PATH_RE = /\/(login|log-in|signin|sign-in|signup|sign-up|register|checkout|cart|basket|account|admin|wp-admin|wp-login|logout|search)(\/|$|\?)/i

export function isSkippedPath(pathname: string): boolean {
  return SKIP_PATH_RE.test(pathname)
}

const NON_HTML_EXTENSIONS = new Set([
  'pdf', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'ico', 'bmp', 'tif', 'tiff',
  'zip', 'gz', 'tar', 'rar', '7z', 'mp3', 'mp4', 'mov', 'avi', 'webm', 'wav', 'ogg',
  'css', 'js', 'mjs', 'json', 'xml', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'woff', 'woff2', 'ttf', 'eot', 'dmg', 'exe', 'apk',
])

export function hasNonHtmlExtension(rawUrl: string): boolean {
  try {
    const path = new URL(rawUrl).pathname.toLowerCase()
    const last = path.slice(path.lastIndexOf('/') + 1)
    const dot = last.lastIndexOf('.')
    if (dot <= 0) return false
    return NON_HTML_EXTENSIONS.has(last.slice(dot + 1))
  } catch {
    return true
  }
}

// ------------------------------------------------------------
// robots.txt + sitemap parsing (deliberately small parsers)
// ------------------------------------------------------------

export function parseRobotsDisallows(text: string): string[] {
  const disallows: string[] = []
  let appliesToWildcard = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const m = line.match(/^([^:]+):\s*(.*)$/)
    if (!m) continue
    const field = m[1].trim().toLowerCase()
    const value = m[2].trim()
    if (field === 'user-agent') {
      appliesToWildcard = value === '*'
    } else if (field === 'disallow' && appliesToWildcard && value) {
      disallows.push(value)
    }
  }
  return disallows
}

export function isRobotsDisallowed(pathname: string, disallows: string[]): boolean {
  return disallows.some((prefix) => pathname.startsWith(prefix))
}

export function parseSitemapXml(xml: string): string[] {
  const locs: string[] = []
  const re = /<loc>([^<]+)<\/loc>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const decoded = m[1]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .trim()
    if (decoded) locs.push(decoded)
  }
  return locs
}

// ------------------------------------------------------------
// Markdown title / frontmatter (upload flow)
// ------------------------------------------------------------

export function stripMarkdownFrontmatter(content: string): { title?: string; body: string } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!match) return { body: content }
  const titleLine = match[1].match(/^title:\s*(.+)$/m)
  const title = titleLine?.[1]?.trim().replace(/^["']|["']$/g, '') || undefined
  return { title, body: content.slice(match[0].length) }
}

export function markdownTitle(content: string, filename: string): string {
  const { title } = stripMarkdownFrontmatter(content)
  if (title) return title
  const heading = content.match(/^#\s+(.+?)\s*#*\s*$/m)
  if (heading?.[1]?.trim()) return heading[1].trim()
  const base = filename.split(/[\\/]/).pop() ?? filename
  return base.replace(/\.(md|markdown)$/i, '').replace(/[-_]+/g, ' ').trim() || 'Untitled'
}

// ------------------------------------------------------------
// SSRF validation + pinned fetching
// ------------------------------------------------------------

/**
 * Synchronous, network-free rejection of obviously unsafe targets:
 * non-http(s), embedded credentials, localhost/internal names, and
 * literal private/reserved IPs (incl. cloud metadata 169.254.169.254).
 * Hostname resolution safety is enforced at connect time by
 * pinnedFetch (any resolved private address → blocked), which is
 * what makes this rebinding-safe rather than check-then-resolve.
 */
export function validatePublicHttpUrl(rawUrl: string): URL {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new KbImportError('invalid_url', 'That does not look like a valid URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new KbImportError('invalid_url', 'Only http and https URLs can be imported.')
  }
  if (url.username || url.password) {
    throw new KbImportError('blocked_url', 'URLs with embedded credentials cannot be imported.')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const lower = host.toLowerCase().replace(/\.$/, '')
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    throw new KbImportError('blocked_url', 'Local or internal addresses cannot be imported.')
  }
  if (isIP(host) && isPrivateOrReservedIp(host)) {
    throw new KbImportError('blocked_url', 'Private or reserved IP addresses cannot be imported.')
  }
  return url
}

async function assertResolvesPublic(url: URL): Promise<void> {
  const deliverable = await isDeliverableUrl(url.toString())
  if (!deliverable) {
    throw new KbImportError('blocked_url', 'That address is not a public destination.')
  }
}

async function readBodyCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new KbImportError('too_large', 'The page is larger than the 2 MB import limit.')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function decodeBody(bytes: Uint8Array, contentType: string): string {
  const charset = contentType.match(/charset=([^;\s]+)/i)?.[1]
  if (charset) {
    try {
      return new TextDecoder(charset).decode(bytes)
    } catch {
      // Unknown label — fall through to utf-8.
    }
  }
  return new TextDecoder('utf-8').decode(bytes)
}

export interface FetchedText {
  body: string
  finalUrl: string
  contentType: string
}

/**
 * GET `rawUrl` with SSRF-safe pinned connections, manual redirect
 * handling (each hop re-validated, max 3), a 10s timeout and a 2 MB
 * body cap. Throws KbImportError with a machine code on any refusal.
 */
export async function fetchPublicText(
  rawUrl: string,
  opts: { fetchImpl?: FetchImpl; maxBytes?: number; timeoutMs?: number } = {},
): Promise<FetchedText> {
  const fetchImpl = opts.fetchImpl ?? pinnedFetch
  let current = rawUrl
  for (let hop = 0; ; hop++) {
    const url = validatePublicHttpUrl(current)
    await assertResolvesPublic(url)
    let response: Response
    try {
      response = await fetchImpl(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'user-agent': 'wacrm-kb/1.0 (knowledge-base import)',
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.8',
        },
        signal: AbortSignal.timeout(opts.timeoutMs ?? KB_FETCH_TIMEOUT_MS),
      })
    } catch (err) {
      if (err instanceof KbImportError) throw err
      if (isBlockedDestinationError(err)) {
        throw new KbImportError('blocked_url', 'That address is not a public destination.')
      }
      throw new KbImportError('fetch_failed', 'Could not fetch that page.')
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) {
        throw new KbImportError('http_error', `The site responded with ${response.status}.`)
      }
      if (hop >= KB_MAX_REDIRECTS) {
        throw new KbImportError('too_many_redirects', 'The site redirected too many times.')
      }
      current = new URL(location, url).toString()
      continue
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined)
      throw new KbImportError('http_error', `The site responded with ${response.status}.`)
    }
    const contentType = response.headers.get('content-type') ?? ''
    const bytes = await readBodyCapped(response, opts.maxBytes ?? KB_MAX_HTML_BYTES)
    return {
      body: decodeBody(bytes, contentType),
      finalUrl: normalizeUrl(url.toString()) ?? url.toString(),
      contentType: contentType.toLowerCase(),
    }
  }
}

export async function fetchHtmlPublic(
  rawUrl: string,
  opts: { fetchImpl?: FetchImpl } = {},
): Promise<{ html: string; finalUrl: string }> {
  const fetched = await fetchPublicText(rawUrl, opts)
  if (!fetched.contentType.includes('text/html') && !fetched.contentType.includes('application/xhtml+xml')) {
    throw new KbImportError('not_html', 'That URL does not serve an HTML page.')
  }
  return { html: fetched.body, finalUrl: fetched.finalUrl }
}

// ------------------------------------------------------------
// Python extractor client
// ------------------------------------------------------------

export interface ExtractorResult extends ExtractedPage {
  links: string[]
}

/**
 * POST {url, html} to the Python extractor. The endpoint is
 * protected by the shared KB_EXTRACT_SECRET header; without the env
 * var set server-side this fails closed. `originBaseUrl` is the
 * deployment origin of the current request (same-project function
 * on Vercel); KB_EXTRACT_URL overrides it for local dev where the
 * Python server runs standalone.
 */
export async function extractPage(
  url: string,
  html: string,
  opts: { originBaseUrl: string; fetchImpl?: typeof fetch },
): Promise<ExtractorResult> {
  const secret = process.env.KB_EXTRACT_SECRET?.trim()
  if (!secret) {
    throw new KbImportError(
      'extractor_not_configured',
      'Knowledge extraction is not configured (KB_EXTRACT_SECRET is not set).',
    )
  }
  const endpoint =
    process.env.KB_EXTRACT_URL?.trim() ||
    `${opts.originBaseUrl.replace(/\/$/, '')}/api/kb_extract`
  const doFetch = opts.fetchImpl ?? fetch
  let response: Response
  try {
    response = await doFetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-kb-extract-secret': secret,
      },
      body: JSON.stringify({ url, html }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    throw new KbImportError('extractor_failed', 'The extraction service could not be reached.')
  }
  if (!response.ok) {
    throw new KbImportError('extractor_failed', `The extraction service returned ${response.status}.`)
  }
  // The Python function returns snake_case keys.
  const data = (await response.json().catch(() => null)) as {
    url?: unknown
    title?: unknown
    description?: unknown
    canonical_url?: unknown
    markdown?: unknown
    char_count?: unknown
    links?: unknown
  } | null
  if (
    !data ||
    typeof data.title !== 'string' ||
    typeof data.markdown !== 'string' ||
    typeof data.char_count !== 'number' ||
    !Array.isArray(data.links)
  ) {
    throw new KbImportError('extractor_failed', 'The extraction service returned an unexpected response.')
  }
  return {
    url: typeof data.url === 'string' ? data.url : url,
    title: data.title,
    description: typeof data.description === 'string' ? data.description : null,
    canonicalUrl: typeof data.canonical_url === 'string' ? data.canonical_url : null,
    markdown: data.markdown,
    charCount: data.char_count,
    links: data.links.filter((l): l is string => typeof l === 'string'),
  }
}

// ------------------------------------------------------------
// Scan orchestration (single page + sitemap/BFS crawl)
// ------------------------------------------------------------

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return out
}

export interface ScanOptions {
  mode: 'single' | 'crawl'
  maxPages?: number
  maxDepth?: number
  originBaseUrl: string
  fetchImpl?: FetchImpl
}

async function fetchAndExtract(
  url: string,
  opts: ScanOptions,
): Promise<{ page: ScannedPage; extracted: ExtractorResult | null }> {
  try {
    const { html, finalUrl } = await fetchHtmlPublic(url, { fetchImpl: opts.fetchImpl })
    const extracted = await extractPage(finalUrl, html, { originBaseUrl: opts.originBaseUrl })
    const charCount = extracted.charCount
    if (charCount < KB_MIN_MARKDOWN_CHARS) {
      const looksJsShell = /<script/i.test(html)
      return {
        page: {
          url: finalUrl,
          title: extracted.title || null,
          charCount,
          status: 'empty',
          reason: looksJsShell ? 'needs_js_rendering' : 'too_little_content',
        },
        extracted: null,
      }
    }
    return {
      page: {
        url: finalUrl,
        title: extracted.title || null,
        charCount,
        status: 'ok',
      },
      extracted,
    }
  } catch (err) {
    const reason =
      err instanceof KbImportError ? err.code : 'fetch_failed'
    return {
      page: { url, title: null, charCount: null, status: 'failed', reason },
      extracted: null,
    }
  }
}

export interface ImportPageResult {
  url: string
  status: 'ok' | 'empty' | 'failed'
  reason?: string
  extracted: ExtractedPage | null
}

/**
 * Fetch + extract an explicit URL list for import (the user-selected
 * subset of a scan preview). Re-fetches server-side rather than
 * trusting Markdown round-tripped through the client.
 */
export async function importPages(
  urls: string[],
  opts: { originBaseUrl: string; fetchImpl?: FetchImpl },
): Promise<ImportPageResult[]> {
  return mapWithConcurrency(urls, 4, async (url) => {
    const { page, extracted } = await fetchAndExtract(url, {
      mode: 'single',
      originBaseUrl: opts.originBaseUrl,
      fetchImpl: opts.fetchImpl,
    })
    return {
      url: page.url,
      status: page.status === 'ok' ? 'ok' : page.status === 'empty' ? 'empty' : 'failed',
      reason: page.reason,
      extracted,
    }
  })
}

/**
 * Scan without saving anything. Single mode fetches just the URL.
 * Crawl mode seeds from sitemap.xml when available, otherwise BFS
 * from the start URL over same-registrable-domain links, honouring
 * robots.txt, maxPages (default 25) and maxDepth (default 2,
 * depth 0 = start page / sitemap seeds).
 */
export async function scanWebsite(
  startRawUrl: string,
  opts: ScanOptions,
): Promise<{ origin: string; pages: ScannedPage[]; truncated: boolean }> {
  const startUrl = normalizeUrl(validatePublicHttpUrl(startRawUrl).toString())
  if (!startUrl) throw new KbImportError('invalid_url', 'That does not look like a valid URL.')
  const start = new URL(startUrl)
  const origin = start.origin
  const maxPages = Math.min(Math.max(opts.maxPages ?? KB_MAX_CRAWL_PAGES, 1), KB_MAX_CRAWL_PAGES)
  const maxDepth = Math.min(Math.max(opts.maxDepth ?? KB_MAX_CRAWL_DEPTH, 0), KB_MAX_CRAWL_DEPTH)

  if (opts.mode === 'single') {
    const { page } = await fetchAndExtract(startUrl, opts)
    return { origin, pages: [page], truncated: false }
  }

  // robots.txt — best-effort; absent/unreadable means allow-all.
  let disallows: string[] = []
  try {
    const robots = await fetchPublicText(`${origin}/robots.txt`, { fetchImpl: opts.fetchImpl })
    disallows = parseRobotsDisallows(robots.body)
  } catch {
    disallows = []
  }
  const blockedByPolicy = (candidate: string): 'robots' | 'path' | 'non_html' | null => {
    const u = new URL(candidate)
    if (isRobotsDisallowed(u.pathname, disallows)) return 'robots'
    if (isSkippedPath(u.pathname)) return 'path'
    if (hasNonHtmlExtension(candidate)) return 'non_html'
    return null
  }

  const seen = new Set<string>([startUrl])
  const fetchedFinalUrls = new Set<string>()
  const pages: ScannedPage[] = []
  const skipped: ScannedPage[] = []
  const enqueue = (candidate: string): string | null => {
    const normalized = normalizeUrl(candidate)
    if (!normalized || seen.has(normalized)) return null
    seen.add(normalized)
    const policy = blockedByPolicy(normalized)
    if (policy) {
      skipped.push({ url: normalized, title: null, charCount: null, status: 'skipped', reason: policy })
      return null
    }
    return normalized
  }

  // Level 0 is always the start URL (even if policy blocks it, the
  // user asked for this exact site — robots/skip rules apply to
  // discovery beyond it; fetchAndExtract still enforces SSRF).
  let level: string[] = [startUrl]
  let depth = 0
  let attempted = 0
  let truncated = false

  // Sitemap seeds replace unexpanded BFS discovery at depth 1.
  let sitemapSeeds: string[] = []
  try {
    const sitemap = await fetchPublicText(`${origin}/sitemap.xml`, { fetchImpl: opts.fetchImpl })
    let locs = parseSitemapXml(sitemap.body)
    if (locs.length > 0 && locs.every((l) => /\.xml(\?.*)?$/i.test(l))) {
      const nested = await mapWithConcurrency(locs.slice(0, 5), 2, async (loc) => {
        try {
          const sub = await fetchPublicText(new URL(loc, origin).toString(), { fetchImpl: opts.fetchImpl })
          return parseSitemapXml(sub.body)
        } catch {
          return []
        }
      })
      locs = nested.flat()
    }
    sitemapSeeds = dedupeUrls(
      locs.filter((loc) => {
        const n = normalizeUrl(loc, origin)
        return n !== null && sameRegistrableDomain(n, startUrl)
      }),
    )
  } catch {
    sitemapSeeds = []
  }

  while (level.length > 0 && attempted < maxPages) {
    const batch = level.slice(0, maxPages - attempted)
    if (batch.length < level.length) truncated = true
    attempted += batch.length
    const results = await mapWithConcurrency(batch, 4, (u) => fetchAndExtract(u, opts))
    const nextLevel: string[] = []
    for (const { page, extracted } of results) {
      // Dedupe by final URL: host aliases (www ↔ apex redirects) can
      // fetch the same page under two requested URLs in one batch.
      if (fetchedFinalUrls.has(page.url)) continue
      fetchedFinalUrls.add(page.url)
      seen.add(page.url)
      pages.push(page)
      if (extracted && depth < maxDepth) {
        for (const link of extracted.links) {
          if (attempted + nextLevel.length >= maxPages) {
            truncated = true
            break
          }
          const normalized = normalizeUrl(link, page.url)
          if (!normalized || seen.has(normalized)) continue
          if (!sameRegistrableDomain(normalized, startUrl)) continue
          if (pages.length + nextLevel.length >= maxPages) {
            truncated = true
            break
          }
          const queued = enqueue(normalized)
          if (queued) nextLevel.push(queued)
        }
      }
    }
    if (depth === 0 && sitemapSeeds.length > 0 && maxDepth >= 1) {
      // Sitemap URLs join depth 1 alongside links found on the start
      // page. The while-loop cap (batch slice + truncated flag)
      // enforces maxPages over the combined level.
      for (const seed of sitemapSeeds) {
        const queued = enqueue(seed)
        if (queued && !nextLevel.includes(queued)) nextLevel.push(queued)
      }
    }
    level = nextLevel
    depth++
  }
  if (level.length > 0) truncated = true

  return { origin, pages: [...pages, ...skipped.slice(0, maxPages)], truncated }
}
