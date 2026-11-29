#!/usr/bin/env python3
"""
SikhRPA Automated Site Audit & Regression Verification Script
Validates JSON, JSON-LD, XML sitemap, robots.txt, HTML structure, Tailwind v3 classes,
Gurmukhi lang="pa" coverage, heading hierarchy, internal links, JS syntax, and Python syntax.
"""

import glob
import json
import os
import py_compile
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from html.parser import HTMLParser

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(REPO_ROOT)

errors = []


def check(condition: bool, message: str):
    if condition:
        print(f"PASS: {message}")
    else:
        errors.append(message)
        print(f"FAIL: {message}", file=sys.stderr)


class GurmukhiLangAuditor(HTMLParser):
    def __init__(self):
        super().__init__()
        self.stack = []
        self.issues = []

    def handle_starttag(self, tag, attrs):
        attr_map = dict(attrs)
        self.stack.append((tag, attr_map.get("lang")))

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                self.stack.pop(i)
                break

    def handle_data(self, data):
        if re.search(r"[\u0A00-\u0A7F]", data):
            if any(t in ("script", "style", "title") for t, _ in self.stack):
                return
            if not any(lang == "pa" for _, lang in self.stack):
                self.issues.append((self.getpos()[0], data.strip()[:60]))


def main():
    # 1. JSON files
    for jf in [
        "data/news.json",
        "data/news-latest.json",
        "data/ppe-products.json",
        "data/range-gear.json",
        "data/gear-deals.json",
        "data/gear-deals-draft.json",
        "data/pinned-deals.json",
        "data/handgun_database.json",
        "data/handgun_manifest.json",
    ]:
        try:
            with open(jf, encoding="utf-8") as fh:
                json.load(fh)
            check(True, f"Valid JSON: {jf}")
        except Exception as exc:
            check(False, f"Invalid JSON {jf}: {exc}")

    # Validate PPE & Range Gear catalog schemas & URLs
    for cat_file, min_count, local_prefix in [
        ("data/ppe-products.json", 10, "assets/ppe/"),
        ("data/range-gear.json", 15, "assets/gear/"),
    ]:
        try:
            cat = json.load(open(cat_file, encoding="utf-8"))
            prods = cat.get("products", [])
            check(len(prods) >= min_count, f"{cat_file} has {len(prods)} products")
            bad_urls = []
            direct_violations = []
            for p in prods:
                for k in ("official_url", "affiliate_url"):
                    val = (p.get(k) or "").strip()
                    if val and not val.startswith("https://"):
                        bad_urls.append(f"{p.get('id')}.{k}={val}")
                img = (p.get("image_url") or "").strip()
                if img and not (img.startswith("https://") or img.startswith(local_prefix)):
                    bad_urls.append(f"{p.get('id')}.image_url={img}")
                if p.get("direct_only") and (
                    (p.get("amazon_asin") or "").strip()
                    or (p.get("amazon_search_query") or "").strip()
                    or (p.get("affiliate_url") or "").strip()
                ):
                    direct_violations.append(p.get("id"))
            check(len(bad_urls) == 0, f"{cat_file} URLs valid ({bad_urls})")
            check(len(direct_violations) == 0, f"{cat_file} direct_only items have no affiliate routing ({direct_violations})")
        except Exception as exc:
            check(False, f"{cat_file} validation failed: {exc}")

    # Validate Weekly Gear Deals schema, Amazon Associates compliance, and trauma safety rules
    try:
        gd = json.load(open("data/gear-deals.json", encoding="utf-8"))
        deals = gd.get("deals", [])
        check(len(deals) >= 4, f"data/gear-deals.json has {len(deals)} deals")
        gd_bad_urls = []
        gd_amazon_price_violations = []
        gd_trauma_violations = []
        for d in deals:
            rtype = d.get("retailer_type")
            did = d.get("id")
            for k in ("deal_url", "source_url"):
                val = (d.get(k) or "").strip()
                if val and not val.startswith("https://"):
                    gd_bad_urls.append(f"{did}.{k}={val}")
            img = (d.get("image_url") or "").strip()
            if img and not (img.startswith("https://") or img.startswith("assets/")):
                gd_bad_urls.append(f"{did}.image_url={img}")
            if rtype == "direct" and not (d.get("deal_url") or "").strip().startswith("https://"):
                gd_bad_urls.append(f"{did}.direct_missing_deal_url")
            if rtype == "amazon" and (
                (d.get("sale_price") or "").strip()
                or (d.get("list_price") or "").strip()
                or re.search(r"\$\s*\d", d.get("discount_badge") or "")
            ):
                gd_amazon_price_violations.append(did)
            hay = f"{d.get('name', '')} {d.get('summary', '')}".lower()
            if re.search(r"\b(tourniquet|quikclot|hemostatic|chest\s*seal|hyfin|ifak)\b", hay) and rtype == "amazon":
                gd_trauma_violations.append(did)
        check(len(gd_bad_urls) == 0, f"data/gear-deals.json URLs valid ({gd_bad_urls})")
        check(
            len(gd_amazon_price_violations) == 0,
            f"data/gear-deals.json Amazon deals have no static dollar prices ({gd_amazon_price_violations})",
        )
        check(
            len(gd_trauma_violations) == 0,
            f"data/gear-deals.json trauma items are direct-only ({gd_trauma_violations})",
        )
    except Exception as exc:
        check(False, f"data/gear-deals.json validation failed: {exc}")

    latest_size = os.path.getsize("data/news-latest.json")
    check(latest_size < 2048, f"data/news-latest.json < 2 KB ({latest_size} bytes)")

    # 2. Sitemap 0.9 XML
    try:
        tree = ET.parse("sitemap.xml")
        root = tree.getroot()
        ns = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
        urls = root.findall("sm:url", ns)
        valid_freq = {"always", "hourly", "daily", "weekly", "monthly", "yearly", "never"}
        locs = [u.find("sm:loc", ns).text for u in urls if u.find("sm:loc", ns) is not None]
        freqs = [u.find("sm:changefreq", ns).text for u in urls if u.find("sm:changefreq", ns) is not None]
        check(len(locs) > 0, f"sitemap.xml valid XML with {len(locs)} URLs")
        check(all(f in valid_freq for f in freqs), "All sitemap.xml <changefreq> values are valid Sitemap 0.9")
        check(
            all("admin" not in l and "404" not in l and "handgun-compare" not in l for l in locs),
            "sitemap.xml excludes /admin, /404, and unpublished /handgun-compare",
        )
    except Exception as exc:
        check(False, f"Invalid sitemap.xml: {exc}")

    # 3. robots.txt
    robots = open("robots.txt", encoding="utf-8").read()
    check("Disallow: /admin" in robots, "robots.txt disallows /admin")
    check("Sitemap: https://sikhrpa.org/sitemap.xml" in robots, "robots.txt declares sitemap.xml")

    # 4. Prebuilt Tailwind CSS
    check(
        os.path.exists("assets/styles.css") and os.path.getsize("assets/styles.css") > 1000,
        "Prebuilt static assets/styles.css exists",
    )

    # 5. HTML checks across all pages
    html_files = sorted(glob.glob("*.html"))
    non_public = {"admin.html", "404.html", "handgun-compare.html"}
    existing_slugs = {os.path.splitext(f)[0] for f in html_files} | set(html_files) | {"", "./", "/"}

    for f in html_files:
        txt = open(f, encoding="utf-8").read()

        # No Tailwind Play CDN or unpinned lucide@latest
        check("cdn.tailwindcss.com" not in txt, f"{f}: uses prebuilt CSS instead of cdn.tailwindcss.com")
        check("unpkg.com/lucide@latest" not in txt, f"{f}: Lucide CDN is version-pinned")
        check("integrity=\"sha384-" in txt, f"{f}: Lucide script includes SHA-384 SRI integrity hash")

        # Invalid Tailwind v3 classes
        bad_tw = re.findall(r"\b(?:xs:[^\s\"'<>]+|shadow-2xs|bg-white/98|p-4\.5|sm:p-4\.5)\b", txt)
        check(len(bad_tw) == 0, f"{f}: zero invalid Tailwind v3 classes ({bad_tw})")

        # Gurmukhi lang="pa"
        auditor = GurmukhiLangAuditor()
        auditor.feed(txt)
        check(len(auditor.issues) == 0, f"{f}: all Gurmukhi blocks have lang='pa' ({auditor.issues[:3]})")

        # Heading hierarchy (no skipped levels)
        headings = [int(lvl) for lvl in re.findall(r"<h([1-6])\b", txt)]
        skips = [(headings[i], headings[i + 1]) for i in range(len(headings) - 1) if headings[i + 1] > headings[i] + 1]
        check(len(skips) == 0, f"{f}: zero heading hierarchy skips ({skips})")

        # target="_blank" links include rel="noopener"
        missing_noopener = []
        for m in re.finditer(r"<a\b[^>]*target=\"_blank\"[^>]*>", txt, re.S):
            if "noopener" not in m.group(0):
                missing_noopener.append(txt[: m.start()].count("\n") + 1)
        check(len(missing_noopener) == 0, f"{f}: all target=_blank links have rel=noopener ({missing_noopener})")

        # Internal static hrefs resolve
        broken_links = []
        for href in re.findall(r'href="([^"]+)"', txt):
            if href.startswith(("http://", "https://", "mailto:", "tel:", "#", "${")):
                continue
            base = href.lstrip("./").lstrip("/").split("#")[0].split("?")[0]
            if base and base not in existing_slugs and not os.path.exists(base):
                broken_links.append(href)
        check(len(broken_links) == 0, f"{f}: zero broken internal links ({broken_links})")

        # Public page SEO tags
        if f not in non_public:
            check('rel="canonical"' in txt, f"{f}: has rel=canonical")
            check('content="https://sikhrpa.org/og-card.png"' in txt, f"{f}: has absolute og-card.png")
            check(
                'name="twitter:image" content="https://sikhrpa.org/og-card.png"' in txt,
                f"{f}: has twitter:image og-card.png",
            )
            check("favicon.ico" in txt and "apple-touch-icon.png" in txt, f"{f}: has favicon & apple-touch-icon")

    # 6. JSON-LD validation across all pages + NGO schema checks on index.html & donate.html
    for f in html_files:
        txt = open(f, encoding="utf-8").read()
        blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', txt, re.S)
        for idx, raw_ld in enumerate(blocks, 1):
            try:
                ld = json.loads(raw_ld)
                check(ld.get("@context") == "https://schema.org", f"{f}: JSON-LD #{idx} valid schema.org")
            except Exception as exc:
                check(False, f"{f}: Invalid JSON-LD #{idx}: {exc}")

    for f in ["index.html", "donate.html"]:
        txt = open(f, encoding="utf-8").read()
        m = re.search(r'<script type="application/ld\+json">(.*?)</script>', txt, re.S)
        check(m is not None, f"{f}: has JSON-LD block")
        if m:
            ld = json.loads(m.group(1))
            check(ld.get("@type") == "NGO", f"{f}: JSON-LD @type is NGO")
            check(
                ld.get("nonprofitStatus") == "https://schema.org/Nonprofit501c3",
                f"{f}: JSON-LD nonprofitStatus is Nonprofit501c3",
            )
            check(
                "https://dvn.org/organizations/sikh-rifle-and-pistol-association" in ld.get("sameAs", []),
                f"{f}: JSON-LD sameAs includes Dasvandh Network",
            )

    # 7. Admin security & noindex checks
    adm = open("admin.html", encoding="utf-8").read()
    check('<meta name="robots" content="noindex, nofollow"' in adm, "admin.html has noindex, nofollow")
    check("Math.random" not in adm and "crypto.getRandomValues" in adm, "admin.html uses CSPRNG receipt IDs")

    # 8. JavaScript syntax checks (scripts/update_news.js, scripts/update_deals.js, scripts/publish_deals.js, assets/gear-shelf.js, assets/share-tool.js + inline scripts)
    for js_file in [
        "scripts/update_news.js",
        "scripts/update_deals.js",
        "scripts/publish_deals.js",
        "assets/gear-shelf.js",
        "assets/share-tool.js",
    ]:
        js_check = subprocess.run(["node", "--check", js_file], capture_output=True, text=True)
        check(js_check.returncode == 0, f"{js_file} syntax valid ({js_check.stderr.strip()})")

    inline_js_validator = r"""
const fs = require('fs');
const vm = require('vm');
const files = fs.readdirSync('.').filter(f => f.endsWith('.html')).sort();
let count = 0;
for (const file of files) {
  const html = fs.readFileSync(file, 'utf8');
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m, i = 0;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] || '';
    const body = (m[2] || '').trim();
    if (!body || /application\/ld\+json/i.test(attrs) || /\bsrc\s*=/i.test(attrs)) continue;
    i++; count++;
    new vm.Script(body, { filename: `${file}:script#${i}` });
  }
}
console.log(`Validated ${count} inline scripts across ${files.length} HTML files`);
"""
    inline_res = subprocess.run(["node", "-e", inline_js_validator], capture_output=True, text=True)
    check(
        inline_res.returncode == 0,
        f"Inline JS syntax check: {inline_res.stdout.strip() or inline_res.stderr.strip()}",
    )

    # 9. Python script syntax checks
    for py_file in ["scripts/process_handgun_assets.py", "scripts/send_deals_preview_email.py"]:
        try:
            py_compile.compile(py_file, doraise=True)
            check(True, f"{py_file} compiles cleanly")
        except Exception as exc:
            check(False, f"{py_file} syntax error: {exc}")

    if errors:
        print(f"\nVerification failed with {len(errors)} error(s).", file=sys.stderr)
        sys.exit(1)
    print("\nAll site audit verification checks passed!")


if __name__ == "__main__":
    main()
