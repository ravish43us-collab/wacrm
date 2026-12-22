"""Unit tests for api/kb_extract.py — run with:
    python3 -m unittest discover -s tests/python
(use requirements.txt deps installed).
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "api"))

from kb_extract import extract_page  # noqa: E402

FIXTURE_HTML = """
<html>
<head>
  <title>  Example Docs — Widgets </title>
  <meta name="description" content="How widgets work.">
  <link rel="canonical" href="https://example.com/docs/widgets">
  <style>.x { color: red; }</style>
  <script>var junk = "SCRIPTJUNK";</script>
</head>
<body>
  <header>HEADERJUNK <nav>NAVJUNK</nav></header>
  <div class="cookie-consent banner">COOKIEJUNK</div>
  <div id="sidebar-menu">SIDEBARJUNK</div>
  <aside>ASIDEJUNK</aside>
  <div style="display:none">HIDDENJUNK</div>
  <svg><text>SVGJUNK</text></svg>
  <form><button>BUTTONJUNK</button></form>
  <main>
    <h1>Widgets</h1>
    <p>A <strong>widget</strong> is <em>useful</em>. See
       <a href="/docs/other">other docs</a>.</p>
    <h2>Install</h2>
    <ul><li>Unbox it</li><li>Plug it in</li></ul>
    <table>
      <tr><th>Part</th><th>Count</th></tr>
      <tr><td>Gear</td><td>3</td></tr>
    </table>
    <img src="/gear.png" alt="Gear photo">
    <section>
      <h2>What Our Customers Say</h2>
      <div class="testimonials slider">
        <div class="review"><p>REVIEWJUNK absolutely amazing</p>
        <div class="star-rating">5 Star Rating</div></div>
      </div>
    </section>
    <div class="customer-reviews"><p>CLASSREVIEWJUNK bought it twice</p></div>
    <p>After reviews content stays.</p>
  </main>
  <footer>FOOTERJUNK</footer>
</body>
</html>
"""

JS_SHELL_HTML = """
<html><head><title>App</title>
<script src="/bundle.js"></script></head>
<body><div id="root"></div><script>BOOTJUNK()</script></body></html>
"""


class TestExtractPage(unittest.TestCase):
    def setUp(self):
        self.result = extract_page(FIXTURE_HTML, "https://example.com/start")

    def test_chrome_and_junk_do_not_survive(self):
        md = self.result["markdown"]
        for junk in (
            "HEADERJUNK", "NAVJUNK", "COOKIEJUNK", "SIDEBARJUNK",
            "ASIDEJUNK", "HIDDENJUNK", "SVGJUNK", "BUTTONJUNK",
            "FOOTERJUNK", "SCRIPTJUNK",
        ):
            self.assertNotIn(junk, md)

    def test_headings_lists_tables_links_convert(self):
        md = self.result["markdown"]
        self.assertIn("# Widgets", md)
        self.assertIn("## Install", md)
        self.assertIn("- Unbox it", md)
        self.assertIn("| Gear | 3 |", md)
        self.assertIn("**widget**", md)
        self.assertIn("[other docs](https://example.com/docs/other)", md)

    def test_customer_reviews_removed(self):
        md = self.result["markdown"]
        self.assertNotIn("REVIEWJUNK", md)
        self.assertNotIn("CLASSREVIEWJUNK", md)
        self.assertNotIn("What Our Customers Say", md)
        self.assertNotIn("5 Star Rating", md)
        # Content around the review section survives.
        self.assertIn("After reviews content stays.", md)
        self.assertIn("## Install", md)

    def test_images_are_dropped(self):
        self.assertNotIn("![", self.result["markdown"])
        self.assertNotIn("gear.png", self.result["markdown"])

    def test_metadata(self):
        self.assertEqual(self.result["title"], "Example Docs — Widgets")
        self.assertEqual(self.result["description"], "How widgets work.")
        self.assertEqual(
            self.result["canonical_url"], "https://example.com/docs/widgets"
        )
        self.assertEqual(self.result["char_count"], len(self.result["markdown"]))
        self.assertIn("https://example.com/docs/other", self.result["links"])

    def test_js_shell_extracts_empty(self):
        result = extract_page(JS_SHELL_HTML, "https://example.com/app")
        self.assertLess(result["char_count"], 200)
        self.assertNotIn("BOOTJUNK", result["markdown"])


if __name__ == "__main__":
    unittest.main()
