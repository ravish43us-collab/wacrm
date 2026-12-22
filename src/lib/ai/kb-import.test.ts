import { describe, expect, it, vi } from 'vitest'
import {
  KbImportError,
  dedupeUrls,
  fetchPublicText,
  hasNonHtmlExtension,
  isRobotsDisallowed,
  isSkippedPath,
  markdownTitle,
  normalizeUrl,
  parseRobotsDisallows,
  parseSitemapXml,
  registrableDomain,
  stripMarkdownFrontmatter,
  validatePublicHttpUrl,
} from './kb-import'

// Resolution is pinned-fetch's job at connect time; here we stub
// the pre-flight deliverability check to always pass so tests never
// touch real DNS. Literal-IP/localhost rules still run for real.
vi.mock('@/lib/webhooks/ssrf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/webhooks/ssrf')>()
  return { ...actual, isDeliverableUrl: async () => true }
})

describe('normalizeUrl', () => {
  it('strips fragments and tracking params, sorts the rest', () => {
    expect(
      normalizeUrl('https://Example.com/Path/?utm_source=x&b=2&a=1&fbclid=zzz#section'),
    ).toBe('https://example.com/Path?a=1&b=2')
  })

  it('drops default ports and trailing slashes', () => {
    expect(normalizeUrl('https://example.com:443/docs/')).toBe('https://example.com/docs')
    expect(normalizeUrl('http://example.com:80/docs')).toBe('http://example.com/docs')
  })

  it('resolves relative URLs against a base', () => {
    expect(normalizeUrl('/pricing', 'https://example.com/company/about')).toBe(
      'https://example.com/pricing',
    )
  })

  it('rejects non-http(s), credentials, and garbage', () => {
    expect(normalizeUrl('ftp://example.com/file')).toBeNull()
    expect(normalizeUrl('https://user:pass@example.com/')).toBeNull()
    expect(normalizeUrl('not a url')).toBeNull()
  })
})

describe('dedupeUrls', () => {
  it('collapses tracking/fragment/trailing-slash variants', () => {
    expect(
      dedupeUrls([
        'https://example.com/a?utm_medium=x',
        'https://example.com/a#top',
        'https://example.com/a/',
        'https://example.com/b',
      ]),
    ).toEqual(['https://example.com/a', 'https://example.com/b'])
  })
})

describe('registrableDomain', () => {
  it('uses the last two labels, three under co.uk-style suffixes', () => {
    expect(registrableDomain('www.example.com')).toBe('example.com')
    expect(registrableDomain('blog.shop.example.co.uk')).toBe('example.co.uk')
    expect(registrableDomain('example.com')).toBe('example.com')
  })
})

describe('validatePublicHttpUrl (SSRF)', () => {
  const blocked = [
    'http://localhost/admin',
    'http://localhost:3000/api',
    'http://127.0.0.1/next',
    'http://10.0.0.5/internal',
    'http://192.168.1.10/router',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://printer.local/status',
    'http://service.internal/health',
    'ftp://example.com/file',
    'https://user:pass@example.com/',
  ]
  for (const url of blocked) {
    it(`blocks ${url}`, () => {
      expect(() => validatePublicHttpUrl(url)).toThrow(KbImportError)
    })
  }

  it('allows ordinary public URLs and public IP literals', () => {
    expect(validatePublicHttpUrl('https://example.com/page').hostname).toBe('example.com')
    expect(validatePublicHttpUrl('https://8.8.8.8/dns').hostname).toBe('8.8.8.8')
  })
})

describe('fetchPublicText redirects', () => {
  it('re-validates redirect targets and refuses a hop to a private address', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }),
    ) as never
    await expect(
      fetchPublicText('https://example.com/start', { fetchImpl }),
    ).rejects.toMatchObject({ code: 'blocked_url' })
    // The second hop must never be fetched.
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('returns the body for a plain 200 HTML response', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response('<html>hello</html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    ) as never
    const result = await fetchPublicText('https://example.com/page/', { fetchImpl })
    expect(result.body).toContain('hello')
    expect(result.finalUrl).toBe('https://example.com/page')
  })
})

describe('crawl policy helpers', () => {
  it('skips login/cart/checkout/admin paths', () => {
    expect(isSkippedPath('/login')).toBe(true)
    expect(isSkippedPath('/en/checkout/pay')).toBe(true)
    expect(isSkippedPath('/wp-admin/options.php')).toBe(true)
    expect(isSkippedPath('/pricing')).toBe(false)
    expect(isSkippedPath('/blog/login-security-tips')).toBe(false)
  })

  it('detects non-HTML file extensions', () => {
    expect(hasNonHtmlExtension('https://example.com/report.pdf')).toBe(true)
    expect(hasNonHtmlExtension('https://example.com/img/logo.png')).toBe(true)
    expect(hasNonHtmlExtension('https://example.com/docs/page')).toBe(false)
  })

  it('parses robots disallows for the wildcard group only', () => {
    const disallows = parseRobotsDisallows([
      'User-agent: *',
      'Disallow: /private/',
      'Disallow: /tmp/',
      '',
      'User-agent: BadBot',
      'Disallow: /everything/',
    ].join('\n'))
    expect(disallows).toEqual(['/private/', '/tmp/'])
    expect(isRobotsDisallowed('/private/secret', disallows)).toBe(true)
    expect(isRobotsDisallowed('/everything/', disallows)).toBe(false)
    expect(isRobotsDisallowed('/pricing', disallows)).toBe(false)
  })

  it('extracts sitemap locs with entities decoded', () => {
    const xml = `<urlset><url><loc>https://example.com/?a=1&amp;b=2</loc></url><url><loc>https://example.com/about</loc></url></urlset>`
    expect(parseSitemapXml(xml)).toEqual([
      'https://example.com/?a=1&b=2',
      'https://example.com/about',
    ])
  })
})

describe('markdown title extraction', () => {
  it('prefers frontmatter title and strips the block', () => {
    const content = '---\ntitle: Returns policy\nauthor: x\n---\n# Heading\n\nBody.'
    expect(markdownTitle(content, 'file.md')).toBe('Returns policy')
    expect(stripMarkdownFrontmatter(content).body).toBe('# Heading\n\nBody.')
  })

  it('falls back to the first H1, then the filename', () => {
    expect(markdownTitle('# Shipping times\n\nBody.', 'file.md')).toBe('Shipping times')
    expect(markdownTitle('No heading here.', 'refund-policy_2026.md')).toBe('refund policy 2026')
  })
})
