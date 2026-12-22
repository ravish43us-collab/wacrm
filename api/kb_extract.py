"""Knowledge-base HTML -> Markdown extractor (Vercel Python function).

Isolated by design: this function NEVER fetches URLs. The Next.js
server (src/lib/ai/kb-import.ts) performs every fetch with SSRF-safe
pinned connections, then POSTs {url, html} here with the shared
KB_EXTRACT_SECRET header. The endpoint fails closed (401/500) when
the header is missing/wrong or the env var is unset, so it cannot be
used as a public scraping proxy.

Run locally without Vercel:
    KB_EXTRACT_SECRET=dev-secret python3 api/kb_extract.py   # :8000
Then point the Next.js route at it with KB_EXTRACT_URL.
On Vercel it is served at /api/kb_extract (handler class below).

Extraction choices (stated deliberately):
- Images are dropped entirely (tags removed before conversion);
  alt text is not kept as Markdown — KB retrieval is text-only.
- Customer reviews/testimonials are dropped (sections headed
  "Customer Reviews" / "What Our Customers Say" / "Testimonials",
  review-classed blocks, and schema.org Review markup) — ratings
  copy is not knowledge content for retrieval.
- BeautifulSoup does not execute JavaScript; JS-rendered shells
  extract to near-empty Markdown and the caller marks them skipped.
"""

import hmac
import json
import os
import re
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
from markdownify import markdownify

MAX_BODY_BYTES = 4 * 1024 * 1024

# Tags that never carry knowledge content.
DROP_TAGS = [
    "header", "footer", "nav", "aside", "script", "style", "noscript",
    "svg", "iframe", "form", "button", "img", "video", "audio", "canvas",
    "select", "textarea", "input",
]

# id/class tokens that mark chrome: side navigation, menus, breadcrumbs,
# cookie/consent banners, popups and modals.
CHROME_TOKEN_RE = re.compile(
    r"(^|[-_\s])(nav|navbar|navigation|menu|sidebar|side-nav|sidenav|"
    r"breadcrumb|breadcrumbs|cookie|consent|popup|modal|banner|"
    r"header|footer|testimonials?|reviews?|ratings?|star[-_]?ratings?)([-_\s]|$)",
    re.IGNORECASE,
)

# Headings that introduce a customer-review section. The whole
# enclosing <section> goes when present (the common shape: a
# dedicated reviews band), otherwise the heading block plus its
# following siblings up to the next heading.
REVIEW_HEADING_RE = re.compile(
    r"(customer|client)['’]?\s+reviews?"
    r"|testimonials?"
    r"|what\s+our\s+(customers?|clients?)(?:['’]s)?\s+say"
    r"|rated\s+by\s+our\s+(customers|clients)",
    re.IGNORECASE,
)
CHROME_ROLES = {"navigation", "banner", "contentinfo", "complementary", "search"}


def _is_hidden(tag) -> bool:
    if tag.has_attr("hidden"):
        return True
    if (tag.get("aria-hidden") or "").lower() == "true":
        return True
    style = re.sub(r"\s+", "", (tag.get("style") or "").lower())
    return "display:none" in style or "visibility:hidden" in style


def _is_chrome(tag) -> bool:
    if re.search(r"/Review|AggregateRating", tag.get("itemtype") or ""):
        return True
    role = (tag.get("role") or "").lower()
    if role in CHROME_ROLES:
        return True
    ident = " ".join(
        [tag.get("id") or "", " ".join(tag.get("class") or [])]
    )
    return bool(CHROME_TOKEN_RE.search(ident))


def _remove_review_sections(soup) -> None:
    for heading in list(soup.find_all(re.compile(r"^h[2-6]$"))):
        if getattr(heading, "attrs", None) is None:
            continue  # inside an already-removed section
        # Normalize curly apostrophes so "Client’s Say" matches.
        heading_text = (
            heading.get_text(" ", strip=True).replace("’", "'").replace("‘", "'")
        )
        if not REVIEW_HEADING_RE.search(heading_text):
            continue
        section = heading.find_parent("section")
        if section is not None and getattr(section, "attrs", None) is not None:
            section.decompose()
            continue
        block = heading.parent
        if block is None or block.name in ("main", "body", "section", "article"):
            block = heading
        siblings = [block] + [
            sib for sib in block.next_siblings if getattr(sib, "name", None)
        ]
        for node in siblings:
            if node is not block:
                if node.name.startswith("h") or node.find(re.compile(r"^h[1-6]$")):
                    break
            if getattr(node, "attrs", None) is not None:
                node.decompose()


def _clean_text(text: str) -> str:
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_page(html: str, url: str) -> dict:
    """Parse one HTML document into clean Markdown + metadata.

    Returns title, description, canonical_url, markdown, char_count
    and the page's absolute links (for crawl discovery by the caller).
    """
    soup = BeautifulSoup(html, "html.parser")

    title = ""
    if soup.title and soup.title.string:
        title = re.sub(r"\s+", " ", soup.title.get_text()).strip()

    description = None
    meta = soup.find("meta", attrs={"name": re.compile(r"^description$", re.I)})
    if meta and meta.get("content"):
        description = meta["content"].strip() or None

    canonical_url = None
    link_tag = soup.find("link", rel=re.compile(r"canonical", re.I))
    if link_tag and link_tag.get("href"):
        canonical_url = urljoin(url, link_tag["href"])

    base_url = canonical_url or url

    # Customer reviews/testimonials are not knowledge content: drop
    # whole review sections first, then generic chrome below.
    _remove_review_sections(soup)

    # Collect links after pruning (crawl wants content links, so
    # collect from the cleaned tree).
    # Leaf-first: decomposing a parent detaches its children (attrs
    # become None), so guard for already-detached tags.
    for tag in reversed(soup.find_all(True)):
        if getattr(tag, "attrs", None) is None:
            continue
        if tag.name in DROP_TAGS or _is_hidden(tag) or _is_chrome(tag):
            tag.decompose()

    root = soup.find("main") or soup.find("article") or soup.body or soup

    if not title:
        h1 = root.find("h1") if hasattr(root, "find") else None
        if h1:
            title = re.sub(r"\s+", " ", h1.get_text()).strip()
    if not title:
        title = urlparse(url).hostname or url

    links = []
    seen = set()
    for a in root.find_all("a", href=True) if hasattr(root, "find_all") else []:
        absolute = urljoin(base_url, a["href"]).split("#")[0]
        parsed = urlparse(absolute)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            continue
        # Absolutize in place so the Markdown output carries
        # absolute URLs, not site-relative ones.
        a["href"] = absolute
        if absolute not in seen:
            seen.add(absolute)
            links.append(absolute)

    markdown = _clean_text(
        markdownify(
            str(root),
            heading_style="ATX",
            bullets="-",
            strip=["img", "script", "style"],
        )
    )

    return {
        "url": url,
        "title": title,
        "description": description,
        "canonical_url": canonical_url,
        "markdown": markdown,
        "char_count": len(markdown),
        "links": links,
    }


class handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # keep secrets/URLs out of logs
        pass

    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        expected = os.environ.get("KB_EXTRACT_SECRET", "").strip()
        if not expected:
            self._send_json(500, {"error": "extractor_not_configured"})
            return
        provided = self.headers.get("x-kb-extract-secret", "")
        if not hmac.compare_digest(provided, expected):
            self._send_json(401, {"error": "unauthorized"})
            return

        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY_BYTES:
            self._send_json(413, {"error": "invalid_body_size"})
            return

        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            html = payload["html"]
            url = payload["url"]
            if not isinstance(html, str) or not isinstance(url, str):
                raise ValueError("html and url must be strings")
        except Exception:
            self._send_json(400, {"error": "invalid_request"})
            return

        try:
            result = extract_page(html, url)
        except Exception:
            self._send_json(500, {"error": "extraction_failed"})
            return
        self._send_json(200, result)

    def do_GET(self):
        self._send_json(405, {"error": "method_not_allowed"})


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    HTTPServer(("127.0.0.1", port), handler).serve_forever()
