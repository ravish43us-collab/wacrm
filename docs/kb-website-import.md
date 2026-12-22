# Knowledge-base website import

Knowledge Base → **Add knowledge** can build the AI knowledge base three
ways: paste text (original behaviour), import from a website URL
(single page or a whole-site crawl of up to 25 pages), or upload
Markdown files. Web pages are fetched and SSRF-checked by the Next.js
server, then converted to Markdown by an isolated Python function
(`api/kb_extract.py`, BeautifulSoup + markdownify — no JavaScript
execution, see below).

## Environment variables

Generate one shared secret and set it **in both runtimes** (same Vercel
project env covers the Next.js routes and the Python function):

```bash
openssl rand -hex 32   # -> KB_EXTRACT_SECRET
```

| Variable | Where | Purpose |
| --- | --- | --- |
| `KB_EXTRACT_SECRET` | Next.js **and** Python env (Vercel project env) | Shared internal secret. The Python endpoint returns `401` for any request without the matching `x-kb-extract-secret` header, and `500` when unset — it is not a public proxy. |
| `KB_EXTRACT_URL` | Next.js only, local dev only | Full extractor endpoint override when running Python standalone (below). Leave unset on Vercel. |

Without `KB_EXTRACT_SECRET`, paste/upload still work; website scan and
re-scan return a "not configured" error.

## Local development

Option A — everything through Vercel's dev server (Next.js + Python
function together on :3000):

```bash
npx vercel dev
```

Option B — Next.js locally, Python standalone:

```bash
# terminal 1: extractor on 127.0.0.1:8000
pip install -r requirements.txt
KB_EXTRACT_SECRET=<same-secret> python3 api/kb_extract.py

# terminal 2: app, told where the extractor lives
KB_EXTRACT_SECRET=<same-secret> KB_EXTRACT_URL=http://127.0.0.1:8000/kb_extract npm run dev
```

Apply migration `071_ai_knowledge_source.sql` to Supabase before using
the feature (adds `source_type` / `source_url` + the unique index that
makes re-scans update instead of duplicate).

## Behaviour notes

- **Scan first, import second.** Scanning saves nothing; you deselect
  junk pages in the preview, then Import re-fetches and saves.
- Whole-site mode tries `sitemap.xml` first, then BFS over internal
  links; same registrable domain only, `robots.txt` honoured, depth
  ≤ 2, ≤ 25 pages, login/cart/checkout/admin paths and non-HTML files
  skipped, tracking params stripped for dedupe.
- Pages that extract to under ~200 characters are reported empty —
  usually a JavaScript-rendered shell. BeautifulSoup does not run JS
  and this app deliberately does not ship a headless browser.
- Images are dropped during extraction (text-only retrieval).
- Re-scan (document viewer, web documents only) re-fetches the source
  URL and updates the same document row.

## Manual verification

1. Knowledge Base → Add knowledge → Website URL → single page → Scan →
   preview shows the page → Import → it appears in the list with a
   "Web page" badge; open it and check the rendered Markdown.
2. Repeat with **Whole website** on a small site → preview groups
   pages → deselect one → Import → only kept pages land, grouped
   under the domain in the list.
3. Upload a `.md` file (frontmatter `title:` optional) → appears with
   a "Markdown" badge, title from frontmatter/heading/filename.
4. On a web document, edit the live page (or just click **Re-scan**) →
   same list row updates in place (no duplicate), `updated_at` moves.
