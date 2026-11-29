#!/usr/bin/env python3
"""
SikhRPA Weekly Gear Deals — 12-Hour Advance Approval Preview Emailer
Zero third-party dependencies (pure Python 3 standard library).

Reads data/gear-deals-draft.json and emails a rich HTML + plain-text review preview
to tarun@sikhrpa.org (or PREVIEW_TO_EMAIL) ~12 hours before automatic publishing.

If no action is taken within 12 hours, publish_deals.yml assumes approval and
publishes the staged draft to data/gear-deals.json automatically.

Delivery backends (configure one via GitHub Repository Secrets — same as Sikhrpa/instagram-series):
  1. Gmail / Google Workspace SMTP (recommended, free):
       SMTP_USERNAME  - e.g. tarun@sikhrpa.org (or president@sikhrpa.org)
       SMTP_PASSWORD  - 16-char Google App Password
       SMTP_HOST      - optional (default: smtp.gmail.com)
       SMTP_PORT      - optional (default: 465)
  2. Resend API (alternative):
       RESEND_API_KEY - Resend API key
       RESEND_FROM    - optional

Optional Repository Variable:
  PREVIEW_TO_EMAIL     - default: tarun@sikhrpa.org
"""

from __future__ import annotations

import argparse
import html as html_lib
import json
import os
import smtplib
import ssl
import urllib.request
from datetime import datetime, timezone
from email.message import EmailMessage
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT_DIR = Path(__file__).resolve().parent.parent
DRAFT_PATH = ROOT_DIR / "data" / "gear-deals-draft.json"
REPO_WEB_BASE = "https://github.com/Sikhrpa/sikhrpa"
DEFAULT_TO_EMAIL = "tarun@sikhrpa.org"
PACIFIC_TZ = ZoneInfo("America/Los_Angeles")

CATEGORY_LABELS = {
    "ppe": "Ear & Eye PPE",
    "storage": "Safes & Range Gear",
    "optics-lights": "Optics, Lights & Tools",
    "security-prep": "Home Security & Prep",
}


def format_pacific(iso_str: str | None) -> str:
    if not iso_str:
        return "in ~12 hours"
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00")).astimezone(PACIFIC_TZ)
        return dt.strftime("%A, %b %-d, %Y at %-I:%M %p %Z")
    except Exception:
        return str(iso_str)


def build_deal_link(deal: dict, affiliate_config: dict) -> str:
    if deal.get("retailer_type") == "direct":
        return str(deal.get("deal_url") or "")
    tag = str(affiliate_config.get("amazon_tag") or "sikhrpa01-20").strip()
    asin = str(deal.get("amazon_asin") or "").strip()
    if len(asin) == 10 and asin.isalnum():
        return f"https://www.amazon.com/dp/{asin}?tag={tag}"
    query = str(deal.get("amazon_search_query") or deal.get("name") or "").strip()
    if query:
        from urllib.parse import quote_plus
        return f"https://www.amazon.com/s?k={quote_plus(query)}&tag={tag}"
    return "https://sikhrpa.org/gear-deals"


def build_email_content(draft: dict) -> tuple[str, str, str]:
    payload = draft.get("payload") or {}
    deals = payload.get("deals") or []
    config = payload.get("affiliate_config") or {}
    week_label = payload.get("week_label") or "This Week"
    publish_after_pt = format_pacific(draft.get("publish_after"))
    review_hours = draft.get("review_window_hours") or 12

    amazon_count = sum(1 for d in deals if d.get("retailer_type") == "amazon")
    direct_count = sum(1 for d in deals if d.get("retailer_type") == "direct")
    pinned_count = sum(1 for d in deals if d.get("pinned"))

    subject = f"[SikhRPA Gear Deals Preview • {review_hours}h Review] {week_label} ({len(deals)} Deals)"

    workflow_url = f"{REPO_WEB_BASE}/actions/workflows/publish_deals.yml"
    edit_draft_url = f"{REPO_WEB_BASE}/edit/main/data/gear-deals-draft.json"
    live_page_url = "https://sikhrpa.org/gear-deals"

    # Group deals by category order
    grouped: dict[str, list[dict]] = {k: [] for k in CATEGORY_LABELS}
    for d in deals:
        cat = d.get("category") if d.get("category") in grouped else "security-prep"
        grouped[cat].append(d)

    # Plain-text body
    plain_lines = [
        f"SikhRPA Weekly Gear Deals — {review_hours}-Hour Advance Approval Preview",
        "========================================================================",
        f"Edition:       {week_label}",
        f"Total Deals:   {len(deals)} ({amazon_count} Amazon Associates, {direct_count} Direct/Brand, {pinned_count} Pinned)",
        f"Auto-Publish:  {publish_after_pt}",
        "",
        f"APPROVAL RULE: If you do not respond within {review_hours} hours, approval is",
        "assumed and this draft will publish automatically to https://sikhrpa.org/gear-deals.",
        "",
        "QUICK ACTIONS:",
        f"- Approve & Publish Now OR Reject This Week: {workflow_url}",
        "  (Click 'Run workflow' -> select 'publish_now' or 'reject')",
        f"- Edit/Remove Individual Deals or set status to 'rejected': {edit_draft_url}",
        f"- Current Live Page: {live_page_url}",
        "",
        "DRAFTED DEALS:",
        "------------------------------------------------------------------------",
    ]

    for cat_id, cat_label in CATEGORY_LABELS.items():
        cat_deals = grouped[cat_id]
        if not cat_deals:
            continue
        plain_lines.append(f"\n[{cat_label.upper()} — {len(cat_deals)}]")
        for idx, d in enumerate(cat_deals, 1):
            is_direct = d.get("retailer_type") == "direct"
            price_str = ""
            if is_direct and d.get("sale_price"):
                price_str = f" | {d['sale_price']}"
                if d.get("list_price"):
                    price_str += f" (was {d['list_price']})"
            elif d.get("price_tier"):
                price_str = f" | {d['price_tier']}"
            promo = f" | Code: {d['promo_code']}" if is_direct and d.get("promo_code") else ""
            link = build_deal_link(d, config)
            pin = "[PINNED] " if d.get("pinned") else ""
            plain_lines.append(
                f"  {idx}. {pin}{d.get('brand', '')} — {d.get('name', '')} "
                f"[{d.get('discount_badge', 'DEAL')} | {d.get('retailer_name', 'Amazon')}{price_str}{promo}]"
            )
            plain_lines.append(f"     {d.get('summary', '')}")
            plain_lines.append(f"     Link: {link}")

    plain_text = "\n".join(plain_lines) + "\n"

    # Rich HTML body
    esc = html_lib.escape
    category_sections = []
    for cat_id, cat_label in CATEGORY_LABELS.items():
        cat_deals = grouped[cat_id]
        if not cat_deals:
            continue
        rows = []
        for d in cat_deals:
            is_direct = d.get("retailer_type") == "direct"
            link = build_deal_link(d, config)
            retailer_badge_bg = "#eff6ff" if is_direct else "#fffbeb"
            retailer_badge_fg = "#1e3a8a" if is_direct else "#92400e"
            retailer_text = f"Direct • {d.get('retailer_name', 'Brand')}" if is_direct else "Amazon • Associates"

            price_html = ""
            if is_direct and d.get("sale_price"):
                list_part = (
                    f' <span style="text-decoration:line-through;color:#94a3b8;font-size:12px;">{esc(d["list_price"])}</span>'
                    if d.get("list_price")
                    else ""
                )
                price_html = f'<span style="font-weight:800;color:#0f172a;font-size:14px;">{esc(d["sale_price"])}</span>{list_part}'
            elif d.get("price_tier"):
                price_html = f'<span style="font-size:12px;color:#475569;font-weight:600;">{esc(d["price_tier"])} • Live price on Amazon</span>'

            promo_html = ""
            if is_direct and d.get("promo_code"):
                promo_html = (
                    f' <span style="background:#dbeafe;color:#1e3a8a;padding:2px 6px;border-radius:4px;'
                    f'font-size:11px;font-weight:700;">Code: {esc(d["promo_code"])}</span>'
                )

            pin_html = (
                '<span style="background:#d1fae5;color:#065f46;padding:2px 6px;border-radius:4px;'
                'font-size:10px;font-weight:800;margin-right:6px;">OFFICER PICK</span>'
                if d.get("pinned")
                else ""
            )

            rows.append(
                f'<div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin-bottom:10px;background:#ffffff;">'
                f'<div style="margin-bottom:4px;">'
                f'{pin_html}'
                f'<span style="background:{retailer_badge_bg};color:{retailer_badge_fg};padding:2px 7px;border-radius:4px;font-size:10px;font-weight:800;text-transform:uppercase;">{esc(retailer_text)}</span> '
                f'<span style="background:#f59e0b;color:#0f172a;padding:2px 7px;border-radius:4px;font-size:10px;font-weight:900;text-transform:uppercase;">{esc(d.get("discount_badge", "DEAL"))}</span>'
                f'</div>'
                f'<div style="font-weight:800;font-size:15px;color:#0f172a;margin:4px 0;">{esc(d.get("name", ""))}</div>'
                f'<div style="margin:2px 0 6px 0;">{price_html}{promo_html}</div>'
                f'<div style="font-size:13px;color:#475569;line-height:1.45;margin-bottom:8px;">{esc(d.get("summary", ""))}</div>'
                f'<a href="{esc(link)}" target="_blank" style="font-size:12px;font-weight:700;color:#1e3a8a;text-decoration:underline;">Check Deal Link ↗</a>'
                f'</div>'
            )

        category_sections.append(
            f'<h3 style="margin:22px 0 10px 0;font-size:14px;text-transform:uppercase;letter-spacing:0.05em;'
            f'color:#1e3a8a;border-bottom:2px solid #f59e0b;padding-bottom:4px;">'
            f'{esc(cat_label)} ({len(cat_deals)})</h3>'
            + "".join(rows)
        )

    html_body = f"""<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <div style="max-width:680px;margin:20px auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #cbd5e1;">
    <div style="background:#0f172a;color:#ffffff;padding:22px 24px;border-bottom:4px solid #f59e0b;">
      <div style="font-size:11px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:#fbbf24;">
        SikhRPA Weekly Gear Deals • {review_hours}-Hour Review Window
      </div>
      <h1 style="margin:6px 0 4px 0;font-size:22px;line-height:1.25;">{esc(week_label)} Draft Ready</h1>
      <div style="font-size:13px;color:#cbd5e1;">
        {len(deals)} deals curated ({amazon_count} Amazon Associates • {direct_count} Direct/Brand • {pinned_count} Pinned)
      </div>
    </div>

    <div style="padding:20px 24px;">
      <div style="background:#fffbeb;border:2px solid #fcd34d;border-radius:10px;padding:14px 16px;margin-bottom:18px;font-size:13px;line-height:1.5;color:#78350f;">
        <strong>Auto-Approval Schedule:</strong> If you take no action, this update is assumed approved and will publish automatically to
        <a href="{esc(live_page_url)}" style="color:#1e3a8a;font-weight:700;">sikhrpa.org/gear-deals</a> on
        <strong>{esc(publish_after_pt)}</strong>.
      </div>

      <div style="margin-bottom:22px;">
        <a href="{esc(workflow_url)}" style="display:inline-block;background:#1e3a8a;color:#ffffff;text-decoration:none;padding:11px 16px;border-radius:8px;font-weight:800;font-size:13px;margin:0 8px 8px 0;">
          Approve Now or Reject (GitHub Actions) ↗
        </a>
        <a href="{esc(edit_draft_url)}" style="display:inline-block;background:#f59e0b;color:#0f172a;text-decoration:none;padding:11px 16px;border-radius:8px;font-weight:800;font-size:13px;margin:0 8px 8px 0;">
          Edit / Tweak Draft JSON ↗
        </a>
        <div style="font-size:12px;color:#64748b;margin-top:4px;">
          To <strong>approve immediately</strong> or <strong>reject</strong>: open the Actions link → click <strong>Run workflow</strong> → choose <code>publish_now</code> or <code>reject</code>.
          To remove or tweak individual deals, click <strong>Edit Draft JSON</strong> (you can also set <code>"status": "rejected"</code> there).
        </div>
      </div>

      {"".join(category_sections)}

      <div style="margin-top:24px;padding-top:14px;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;text-align:center;">
        Sikh Rifle and Pistol Association (501(c)(3), EIN 42-2595402) • Automated Weekly Gear Deals Review
      </div>
    </div>
  </div>
</body>
</html>
"""
    return subject, plain_text, html_body


def send_email(to_email: str, subject: str, plain_text: str, html_body: str) -> str:
    """Send email via Gmail/SMTP or Resend API. Returns backend label used."""
    smtp_user = os.environ.get("SMTP_USERNAME", "").strip()
    smtp_pass = os.environ.get("SMTP_PASSWORD", "").strip()
    resend_key = os.environ.get("RESEND_API_KEY", "").strip()

    if smtp_user and smtp_pass:
        host = os.environ.get("SMTP_HOST", "smtp.gmail.com").strip() or "smtp.gmail.com"
        port = int(os.environ.get("SMTP_PORT", "465").strip() or "465")
        from_addr = os.environ.get("SMTP_FROM", f"SikhRPA Gear Deals <{smtp_user}>").strip()

        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = from_addr
        msg["To"] = to_email
        msg.set_content(plain_text)
        msg.add_alternative(html_body, subtype="html")

        context = ssl.create_default_context()
        if port == 465:
            with smtplib.SMTP_SSL(host, port, context=context, timeout=30) as server:
                server.login(smtp_user, smtp_pass)
                server.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=30) as server:
                server.starttls(context=context)
                server.login(smtp_user, smtp_pass)
                server.send_message(msg)
        return f"SMTP ({host}:{port})"

    if resend_key:
        from_addr = os.environ.get("RESEND_FROM", "").strip() or "SikhRPA Gear Deals <onboarding@resend.dev>"
        payload = json.dumps({
            "from": from_addr,
            "to": [to_email],
            "subject": subject,
            "text": plain_text,
            "html": html_body,
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://api.resend.com/emails",
            data=payload,
            method="POST",
            headers={
                "Authorization": f"Bearer {resend_key}",
                "Content-Type": "application/json",
                "User-Agent": "SikhRPA-GearDeals/1.0",
            },
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            if resp.status not in (200, 201):
                raise RuntimeError(f"Resend API returned HTTP {resp.status}")
        return "Resend API"

    raise RuntimeError(
        "No email credentials configured. Add SMTP_USERNAME + SMTP_PASSWORD "
        "(Google App Password) or RESEND_API_KEY in GitHub Repository Secrets."
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Send 12-hour advance approval preview email for weekly gear deals")
    parser.add_argument("--to", type=str, default="", help=f"Override recipient email (default: {DEFAULT_TO_EMAIL})")
    parser.add_argument("--dry-run", action="store_true", help="Render preview without sending email")
    args = parser.parse_args()

    if not DRAFT_PATH.exists():
        print("✗ data/gear-deals-draft.json not found.")
        return 1

    draft = json.loads(DRAFT_PATH.read_text(encoding="utf-8"))
    if draft.get("status") != "pending" or not draft.get("payload"):
        print(f"Skipping preview email: draft status is '{draft.get('status')}'.")
        return 0

    to_email = (args.to or os.environ.get("PREVIEW_TO_EMAIL") or DEFAULT_TO_EMAIL).strip()
    subject, plain_text, html_body = build_email_content(draft)
    print(f"▶ Weekly Gear Deals preview -> {to_email}")
    print(f"  Subject: {subject}")

    if args.dry_run:
        print(f"  [DRY RUN] HTML length={len(html_body)} chars, plain length={len(plain_text)} chars")
        return 0

    backend = send_email(to_email, subject, plain_text, html_body)
    print(f"✓ Sent weekly deals approval email to {to_email} via {backend} at {datetime.now(timezone.utc).isoformat()}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
