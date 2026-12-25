const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(REPO_ROOT, 'data');
const DEALS_FILE_PATH = path.join(DATA_DIR, 'gear-deals.json');
const DRAFT_FILE_PATH = path.join(DATA_DIR, 'gear-deals-draft.json');
const PINNED_FILE_PATH = path.join(DATA_DIR, 'pinned-deals.json');
const PPE_FILE_PATH = path.join(DATA_DIR, 'ppe-products.json');
const RANGE_GEAR_FILE_PATH = path.join(DATA_DIR, 'range-gear.json');
const BLACK_FRIDAY_FILE_PATH = path.join(DATA_DIR, 'black-friday-2026.json');

const URL_CHECK_TIMEOUT_MS = 8000;
const MIN_NEW_DEALS = 4;
const MAX_TOTAL_DEALS = 18;

const DEFAULT_AFFILIATE_CONFIG = {
  amazon_tag: 'sikhrpa01-20',
  enable_amazon_search_fallback: true,
  amazon_disclosure: 'As an Amazon Associate, SikhRPA earns from qualifying purchases.',
  nonprofit_disclosure:
    "Qualifying purchases help fund SikhRPA's free California 501(c)(3) firearm safety education workshops and free CA DOJ cable locks at no extra cost to you."
};

const CATEGORIES = [
  { id: 'all', label: 'All Weekly Deals' },
  { id: 'ppe', label: 'Ear & Eye PPE' },
  { id: 'storage', label: 'Safes & Range Gear' },
  { id: 'optics-lights', label: 'Optics, Lights & Tools' },
  { id: 'security-prep', label: 'Home Security & Prep' }
];

const VALID_CATEGORY_IDS = new Set(['ppe', 'storage', 'optics-lights', 'security-prep']);
const VALID_BADGE_TONES = new Set(['amber', 'emerald', 'blue', 'rose']);
const VALID_ICONS = new Set([
  'headphones',
  'shield-check',
  'lock',
  'briefcase',
  'wrench',
  'flashlight',
  'crosshair',
  'fingerprint',
  'video',
  'battery-charging',
  'zap',
  'heart-pulse',
  'tag',
  'eye',
  'radio',
  'package'
]);

const DEFAULT_CATEGORY_ICONS = {
  ppe: 'headphones',
  storage: 'lock',
  'optics-lights': 'flashlight',
  'security-prep': 'shield-check'
};

const INTERACTIONS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1/interactions';
const INTERACTIONS_API_REVISION = '2026-05-20';
const DEFAULT_GEMINI_MODEL = 'gemini-helium';

const DEALS_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    deals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          brand: { type: 'string' },
          category: { type: 'string', enum: Array.from(VALID_CATEGORY_IDS) },
          retailer_type: { type: 'string', enum: ['amazon', 'direct'] },
          retailer_name: { type: 'string' },
          discount_badge: { type: 'string' },
          deal_highlight: { type: 'string' },
          badge_tone: { type: 'string', enum: Array.from(VALID_BADGE_TONES) },
          icon: { type: 'string', enum: Array.from(VALID_ICONS) },
          price_tier: { type: 'string' },
          verified_date: { type: 'string' },
          verified_note: { type: 'string' },
          summary: { type: 'string' },
          sale_price: { type: 'string' },
          list_price: { type: 'string' },
          promo_code: { type: 'string' },
          deal_url: { type: 'string' },
          amazon_asin: { type: 'string' },
          amazon_search_query: { type: 'string' },
          source_url: { type: 'string' }
        },
        required: [
          'id',
          'name',
          'brand',
          'category',
          'retailer_type',
          'retailer_name',
          'discount_badge',
          'deal_highlight',
          'badge_tone',
          'icon',
          'price_tier',
          'verified_date',
          'verified_note',
          'summary',
          'sale_price',
          'list_price',
          'promo_code',
          'deal_url',
          'amazon_asin',
          'amazon_search_query',
          'source_url'
        ]
      }
    }
  },
  required: ['deals']
};

function extractInteractionText(interaction) {
  if (!interaction || typeof interaction !== 'object') {
    throw new Error('Invalid Interactions API response payload.');
  }
  if (interaction.status && interaction.status !== 'completed') {
    throw new Error(
      `Gemini interaction did not complete (status: ${interaction.status}, error: ${JSON.stringify(interaction.error || null)}).`
    );
  }
  const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
  let outputSteps = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step && step.type === 'model_output') {
      outputSteps.unshift(step);
    } else if (outputSteps.length > 0) {
      break;
    }
  }
  const parts = [];
  for (const step of outputSteps) {
    if (!Array.isArray(step.content)) continue;
    for (const part of step.content) {
      if (part && part.type === 'text' && typeof part.text === 'string') {
        parts.push(part.text);
      }
    }
  }
  return parts.join('').trim();
}

const AUTHORIZED_MEDICAL_HOSTS = [
  'narescue.com',
  'rescue-essentials.com',
  'tacmedsolutions.com',
  'darkangelmedical.com',
  'mymedic.com',
  'blueforcegear.com',
  'liveactionsafety.com'
];

const AMAZON_HOSTS = [
  'amazon.com',
  'amzn.to',
  'a.co',
  'media-amazon.com',
  'ssl-images-amazon.com',
  'amazon-adsystem.com'
];

function hostMatchesDomain(hostname, domain) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  const target = String(domain || '').toLowerCase();
  return host === target || host.endsWith('.' + target);
}

function isAmazonUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return AMAZON_HOSTS.some(domain => hostMatchesDomain(parsed.hostname, domain));
  } catch {
    return false;
  }
}

function isAuthorizedMedicalHost(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    return AUTHORIZED_MEDICAL_HOSTS.some(domain => hostMatchesDomain(parsed.hostname, domain));
  } catch {
    return false;
  }
}

function sanitizeHttpsUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {}
  return '';
}

function sanitizeImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (/^assets\/[a-zA-Z0-9/_.-]+$/.test(trimmed)) {
    const absPath = path.join(REPO_ROOT, trimmed);
    if (fs.existsSync(absPath)) return trimmed;
    return '';
  }
  const safeHttps = sanitizeHttpsUrl(trimmed);
  if (!safeHttps || isAmazonUrl(safeHttps)) return '';
  return safeHttps;
}

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function normalizeTokens(str) {
  return new Set(
    String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 2)
  );
}

function tokenOverlapScore(strA, strB) {
  const a = normalizeTokens(strA);
  const b = normalizeTokens(strB);
  if (a.size === 0 || b.size === 0) return { overlap: 0, shared: 0 };
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  const minSize = Math.min(a.size, b.size);
  return { overlap: minSize === 0 ? 0 : shared / minSize, shared };
}

function isTraumaItem(deal) {
  const haystack = `${deal.name || ''} ${deal.brand || ''} ${deal.summary || ''} ${deal.amazon_search_query || ''}`.toLowerCase();
  return /\b(tourniquet|c-a-t\b|cat\s*gen\s*7|softt|quikclot|celox|hemostatic|chest\s*seal|hyfin|ifak|bleeding\s*control|trauma\s*kit)\b/i.test(
    haystack
  );
}

function isBlockedItem(deal) {
  const haystack = `${deal.name || ''} ${deal.brand || ''} ${deal.summary || ''}`.toLowerCase();
  // Exclude serialized firearms, lowers/receivers, live ammunition, suppressors, and >10rd magazines
  if (
    /\b(9mm\s+fmj|5\.56\s+nato\s+ammo|223\s+rem\s+ammo|bulk\s+ammo|ammunition\s+\d+\s*rds|\d+\s*rounds?\s+of\s+(?:9mm|5\.56|223|308|45|22lr)|stripped\s+lower|lower\s+receiver|complete\s+upper|handgun\s+for\s+sale|glock\s+19\s+gen|sig\s+p365\s+pistol|ar-15\s+rifle|suppressor|silencer|30-?round\s+mag|standard\s+capacity\s+mag)\b/i.test(
      haystack
    )
  ) {
    return true;
  }
  return false;
}

function sanitizeDollarPrice(raw) {
  const s = String(raw || '').trim();
  const match = s.match(/^\$\d{1,4}(?:,\d{3})*(?:\.\d{2})?$/);
  return match ? match[0] : '';
}

function sanitizeDiscountBadge(raw, retailerType) {
  let badge = String(raw || '').trim().toUpperCase().slice(0, 22);
  if (!badge) return retailerType === 'amazon' ? 'PRICE DROP' : 'WEEKLY DEAL';
  // Amazon Associates compliance: never display static dollar amounts in Amazon discount badges
  if (retailerType === 'amazon' && /\$\s*\d/.test(badge)) {
    return 'PRICE DROP';
  }
  return badge;
}

function sanitizePriceTier(raw) {
  const s = String(raw || '').trim();
  if (!s) return '$$ • Value Pick';
  // Reject explicit dollar numbers like $49.99; allow $ to $$$$ tiers
  if (/\$\d/.test(s)) return '$$ • Value Pick';
  return s.slice(0, 32);
}

function sanitizePromoCode(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return '';
  return /^[A-Z0-9_-]{2,24}$/.test(s) ? s : '';
}

function readJsonSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    }
  } catch (err) {
    console.warn(`Could not parse ${filePath}: ${err.message}`);
  }
  return fallback;
}

function loadAuthorizedImageCatalog() {
  const catalog = [];
  const ppe = readJsonSafe(PPE_FILE_PATH, { products: [] });
  const rangeGear = readJsonSafe(RANGE_GEAR_FILE_PATH, { products: [] });
  const bf = readJsonSafe(BLACK_FRIDAY_FILE_PATH, { deals: [] });

  for (const item of [...(ppe.products || []), ...(rangeGear.products || [])]) {
    const img = sanitizeImageUrl(item.image_url);
    if (img) {
      catalog.push({
        brand: String(item.brand || ''),
        name: String(item.name || ''),
        image_url: img,
        image_credit: String(item.image_credit || (item.brand ? `Image: ${item.brand}` : ''))
      });
    }
  }

  for (const item of bf.deals || []) {
    const img = sanitizeImageUrl(item.image_url);
    if (img) {
      catalog.push({
        brand: String(item.brand || ''),
        name: String(item.name || ''),
        image_url: img,
        image_credit: String(item.image_credit || (item.brand ? `Image: ${item.brand}` : ''))
      });
    }
  }

  return catalog;
}

function extractModelCodes(str) {
  const matches = String(str || '').toLowerCase().match(/\b[a-z]{0,4}\d+[a-z0-9.-]*\b/g) || [];
  return new Set(matches.filter(m => !/^(?:20\d{2}|100|2k|4k|1080p|20v|18|24|48)$/.test(m)));
}

function matchCatalogImage(deal, catalog) {
  const existingImg = sanitizeImageUrl(deal.image_url);
  if (existingImg) {
    return {
      image_url: existingImg,
      image_credit: String(deal.image_credit || (deal.brand ? `Image: ${deal.brand}` : ''))
    };
  }

  const dealBrand = String(deal.brand || '').toLowerCase().trim();
  const dealText = `${deal.brand || ''} ${deal.name || ''}`;
  const dealCodes = extractModelCodes(deal.name);
  const dealTokens = normalizeTokens(dealText);
  let best = null;
  let bestScore = 0;

  for (const entry of catalog) {
    const entryBrand = entry.brand.toLowerCase().trim();
    const brandMatch =
      dealBrand &&
      entryBrand &&
      (dealBrand.includes(entryBrand) || entryBrand.includes(dealBrand));
    if (!brandMatch) continue;

    // If both deal and catalog entry specify alphanumeric model numbers (e.g. S220 vs S340, C1000 vs S2000),
    // require at least one shared model code so we never show the wrong model's photo.
    const entryCodes = extractModelCodes(entry.name);
    if (dealCodes.size > 0 && entryCodes.size > 0) {
      let codeOverlap = false;
      for (const c of dealCodes) if (entryCodes.has(c)) codeOverlap = true;
      if (!codeOverlap) continue;
    }

    const entryTokens = normalizeTokens(`${entry.brand} ${entry.name}`);
    let shared = 0;
    for (const t of dealTokens) if (entryTokens.has(t)) shared++;
    const union = dealTokens.size + entryTokens.size - shared;
    const jaccard = union === 0 ? 0 : shared / union;
    const minSize = Math.min(dealTokens.size, entryTokens.size);
    const overlap = minSize === 0 ? 0 : shared / minSize;

    // Require strong model-level match (at least 3 shared tokens + >= 0.45 Jaccard, or exact >= 0.65 overlap with >= 3 shared)
    if (shared >= 3 && (jaccard >= 0.45 || overlap >= 0.65) && jaccard > bestScore) {
      bestScore = jaccard;
      best = entry;
    }
  }

  if (best) {
    return {
      image_url: best.image_url,
      image_credit: best.image_credit
    };
  }
  return { image_url: '', image_credit: '' };
}

function sanitizeDeal(raw, options = {}) {
  const { todayIso, catalog = [], isPinned = false } = options;
  if (!raw || typeof raw !== 'object') return null;

  const name = String(raw.name || '').trim();
  const brand = String(raw.brand || '').trim();
  const summary = String(raw.summary || '').trim();
  if (!name || !brand || !summary) return null;

  if (isBlockedItem(raw)) {
    return null;
  }

  const category = VALID_CATEGORY_IDS.has(raw.category) ? raw.category : 'security-prep';
  const retailerType = raw.retailer_type === 'direct' ? 'direct' : 'amazon';

  // Counterfeit trauma safety guardrail: trauma/tourniquet gear must NEVER link to Amazon
  if (isTraumaItem(raw)) {
    if (retailerType !== 'direct' || !isAuthorizedMedicalHost(raw.deal_url)) {
      return null;
    }
  }

  let dealUrl = '';
  let amazonAsin = '';
  let amazonSearchQuery = '';
  let salePrice = '';
  let listPrice = '';
  let promoCode = '';
  let retailerName = String(raw.retailer_name || '').trim();

  if (retailerType === 'direct') {
    dealUrl = sanitizeHttpsUrl(raw.deal_url);
    if (!dealUrl || isAmazonUrl(dealUrl)) {
      return null;
    }
    if (!retailerName || retailerName.toLowerCase() === 'amazon') {
      try {
        retailerName = new URL(dealUrl).hostname.replace(/^www\./, '');
      } catch {
        retailerName = 'Direct Store';
      }
    }
    salePrice = sanitizeDollarPrice(raw.sale_price);
    listPrice = sanitizeDollarPrice(raw.list_price);
    promoCode = sanitizePromoCode(raw.promo_code);
  } else {
    retailerName = 'Amazon';
    const rawAsin = String(raw.amazon_asin || '').trim().toUpperCase();
    amazonAsin = /^[A-Z0-9]{10}$/.test(rawAsin) ? rawAsin : '';
    amazonSearchQuery = String(raw.amazon_search_query || `${brand} ${name}`).trim().slice(0, 120);
    if (!amazonAsin && !amazonSearchQuery) return null;
    // Amazon Associates policy: never persist static dollar prices on weekly Amazon cards
    salePrice = '';
    listPrice = '';
    promoCode = '';
  }

  const verifiedDateRaw = String(raw.verified_date || todayIso || '').trim();
  const verifiedDate = /^\d{4}-\d{2}-\d{2}$/.test(verifiedDateRaw) ? verifiedDateRaw : todayIso;
  const shortDate = formatShortMonthDay(verifiedDate);

  const badgeTone = VALID_BADGE_TONES.has(raw.badge_tone)
    ? raw.badge_tone
    : retailerType === 'direct'
      ? 'blue'
      : 'amber';

  const icon = VALID_ICONS.has(raw.icon) ? raw.icon : DEFAULT_CATEGORY_ICONS[category] || 'tag';
  const matchedImg = matchCatalogImage(raw, catalog);
  const sourceUrl = sanitizeHttpsUrl(raw.source_url);

  return {
    id: slugify(raw.id || `${brand}-${name}`) || `deal-${Date.now()}`,
    name: name.slice(0, 110),
    brand: brand.slice(0, 48),
    category,
    retailer_type: retailerType,
    retailer_name: retailerName.slice(0, 48),
    discount_badge: sanitizeDiscountBadge(raw.discount_badge, retailerType),
    deal_highlight: String(raw.deal_highlight || (retailerType === 'amazon' ? 'Weekly Amazon Drop' : 'Direct Store Promo'))
      .trim()
      .replace(/\$\s*\d+(?:,\d{3})*(?:\.\d{2})?/g, retailerType === 'amazon' ? 'Savings' : '$&')
      .slice(0, 48),
    badge_tone: badgeTone,
    icon,
    price_tier: sanitizePriceTier(raw.price_tier),
    verified_date: verifiedDate,
    verified_note: String(
      raw.verified_note ||
        `Checked ${shortDate} • ${retailerType === 'amazon' ? 'Amazon Price Drop' : retailerName}`
    )
      .trim()
      .slice(0, 72),
    summary: summary.slice(0, 260),
    sale_price: salePrice,
    list_price: listPrice,
    promo_code: promoCode,
    deal_url: dealUrl,
    amazon_asin: amazonAsin,
    amazon_search_query: amazonSearchQuery,
    image_url: matchedImg.image_url,
    image_credit: matchedImg.image_credit,
    source_url: sourceUrl && !isAmazonUrl(sourceUrl) ? sourceUrl : '',
    pinned: Boolean(isPinned)
  };
}

function formatShortMonthDay(isoDate) {
  try {
    const dt = new Date(`${isoDate}T12:00:00Z`);
    if (Number.isNaN(dt.getTime())) return isoDate;
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  } catch {
    return isoDate;
  }
}

function isDuplicateDeal(a, b) {
  if (a.id && b.id && a.id === b.id) return true;
  const normA = `${a.brand} ${a.name}`.toLowerCase().replace(/[^a-z0-9]/g, '');
  const normB = `${b.brand} ${b.name}`.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normA && normB && normA === normB) return true;
  const { overlap, shared } = tokenOverlapScore(`${a.brand} ${a.name}`, `${b.brand} ${b.name}`);
  return shared >= 3 && overlap >= 0.7;
}

function deduplicateDeals(deals) {
  const kept = [];
  for (const deal of deals) {
    if (!kept.some(existing => isDuplicateDeal(existing, deal))) {
      kept.push(deal);
    }
  }
  return kept;
}

async function isUrlReachable(urlStr) {
  const safeUrl = sanitizeHttpsUrl(urlStr);
  if (!safeUrl) return { ok: false, reason: 'Invalid HTTPS URL' };

  const headers = {
    'User-Agent': 'SikhRPA-GearDeals/1.0 (+https://sikhrpa.org; president@sikhrpa.org)',
    Accept: 'text/html,application/xhtml+xml,*/*;q=0.8'
  };

  async function probe(method) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), URL_CHECK_TIMEOUT_MS);
    try {
      const res = await fetch(safeUrl, {
        method,
        redirect: 'follow',
        headers,
        signal: controller.signal
      });
      return res.status;
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    let status = await probe('HEAD');
    if (status === 405 || status === 403 || status === 501) {
      status = await probe('GET');
    }
    if ((status >= 200 && status < 400) || status === 403 || status === 429) {
      return { ok: true, status };
    }
    return { ok: false, status, reason: `HTTP ${status}` };
  } catch (err) {
    return { ok: false, reason: err.name === 'AbortError' ? 'Timeout' : err.message };
  }
}

async function fetchWeeklyDeals() {
  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (!GEMINI_API_KEY) {
    console.error('Error: GEMINI_API_KEY environment variable is missing.');
    process.exit(1);
  }

  const GEMINI_MODEL = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

  const now = new Date();
  const todayIso = now.toISOString().split('T')[0];
  const catalog = loadAuthorizedImageCatalog();

  const existingData = readJsonSafe(DEALS_FILE_PATH, { affiliate_config: DEFAULT_AFFILIATE_CONFIG, deals: [] });
  const pinnedRaw = readJsonSafe(PINNED_FILE_PATH, { deals: [] });
  const pinnedDeals = (Array.isArray(pinnedRaw.deals) ? pinnedRaw.deals : [])
    .map(d => sanitizeDeal(d, { todayIso, catalog, isPinned: true }))
    .filter(Boolean);

  console.log(`Loaded ${catalog.length} authorized catalog images and ${pinnedDeals.length} officer-pinned deal(s).`);
  console.log(`Querying Gemini (${GEMINI_MODEL}) via Interactions API with Google Search Grounding for weekly gear deals as of ${todayIso}...`);

  const prompt = `
You are a gear research editor for the Sikh Rifle and Pistol Association (SikhRPA), a California 501(c)(3) educational nonprofit focused on firearm safety, California compliance, Dastar-friendly range PPE, safe storage, and home/emergency preparedness.

Task:
Perform live web searches as of ${todayIso} to find 12 to 16 GENUINE, CURRENTLY ACTIVE weekly deals or notable price drops across these 4 balanced categories (3 to 4 items per category):

1. "ppe" — Ear & Eye PPE:
   - Electronic earmuffs & in-ear shooting earbuds (ISOtunes Sport, Walker's, Howard Leight, 3M PELTOR, Sordin, Decibullz, SureFire EP4, NoiseFighters gel pads), ANSI Z87+ shooting eyewear (ESS, Wiley X, 3M SecureFit, NoCry).
2. "storage" — Safes & Range Gear:
   - Handgun lockboxes & CA DOJ-style safes (Vaultek, Hornady RAPiD, Fort Knox, SnapSafe), lockable range bags & hard cases (Savior Equipment, Pelican, Plano), ammo cans & dehumidifiers (MTM, Eva-Dry), cleaning/lead-safety gear (Break-Free CLP, Hoppe's, Otis, Real Avid, D-Lead), dry-fire training gear (Mantis, Tipton, PACT).
3. "optics-lights" — Optics, Lights & Tools:
   - Red dots & optics (Holosun, Vortex, Primary Arms, Sig Romeo, OSIGHT), weapon & EDC flashlights (Streamlight, SureFire, Olight), bench torque drivers & multitools (Wheeler F.A.T. Wrench, Fix It Sticks, Leatherman).
4. "security-prep" — Home Security & Emergency Prep:
   - Smart locks & security cameras (eufy Security, Reolink, Schlage, Ultraloq, Blink, Arlo), portable power stations & jump starters for CA PSPS outages (Anker SOLIX, EcoFlow, BLUETTI, NOCO), personal safety alarms (She's Birdie), or DIRECT-ONLY genuine trauma kits/tourniquets from North American Rescue (narescue.com) or Rescue Essentials (rescue-essentials.com).

RETAILER MIX & STRICT COMPLIANCE RULES:
- Include a healthy mix of BOTH:
  a) "retailer_type": "amazon" (60–70% of items) — active Amazon deals verified via current deal trackers/roundups (CamelCamelCamel, Pew Pew Tactical, Outdoor Life, Slickdeals, PCMag, Wirecutter, etc.).
     * CRITICAL AMAZON ASSOCIATES RULE: For "amazon" items, set "sale_price": "" and "list_price": "" (NEVER put dollar amounts in sale_price, list_price, discount_badge, or deal_highlight). Instead, put the percentage/signal in "discount_badge" (e.g., "30% OFF", "90-DAY LOW", "PRICE DROP", "WEEKLY PICK") and a tier in "price_tier" (e.g., "$ • Budget", "$$ • Mid-Range", "$$$ • Pro").
     * Provide an accurate "amazon_search_query" and optionally the verified 10-character "amazon_asin" (leave "" if unsure).
  b) "retailer_type": "direct" (30–40% of items) — active promotions directly from official manufacturers or major shooting/outdoor retailers (e.g., Primary Arms, OpticsPlanet, Brownells, MidwayUSA, Vaultek, ISOtunes, Savior Equipment, North American Rescue, Anker, eufy).
     * Provide a REAL, LIVE, directly verifiable "deal_url" (HTTPS URL found in Google Search results — never fabricate URLs).
     * Include verified "sale_price" (e.g., "$149.99") and optional "list_price" and "promo_code" if currently advertised.
- STRICTLY PROHIBITED ITEMS (NEVER INCLUDE):
  - NO firearms, pistols, rifles, shotguns, receivers, lowers, uppers, ammunition, or magazines >10 rounds.
  - NO tourniquets, hemostatic gauze, chest seals, or IFAKs from Amazon ("retailer_type": "amazon"). Trauma gear is ONLY allowed with "retailer_type": "direct" from narescue.com, rescue-essentials.com, tacmedsolutions.com, or darkangelmedical.com.
- Set "verified_date" to "${todayIso}".

Output Format:
Return ONLY valid JSON matching the required schema (no markdown backticks, no commentary):
{
  "deals": [
    {
      "id": "unique-kebab-slug",
      "name": "Product Name",
      "brand": "Brand Name",
      "category": "ppe" | "storage" | "optics-lights" | "security-prep",
      "retailer_type": "amazon" | "direct",
      "retailer_name": "Amazon" or "Primary Arms" / "Vaultek Direct" / etc.,
      "discount_badge": "e.g. 30% OFF | PRICE DROP | 90-DAY LOW | DIRECT PROMO",
      "deal_highlight": "Short 3-5 word highlight (no $ prices for Amazon)",
      "badge_tone": "amber" | "emerald" | "blue" | "rose",
      "icon": "headphones" | "shield-check" | "lock" | "briefcase" | "wrench" | "flashlight" | "crosshair" | "fingerprint" | "video" | "battery-charging" | "zap" | "heart-pulse" | "tag",
      "price_tier": "$ • Budget" | "$$ • Mid-Range" | "$$$ • Pro" | "$$$$ • Premium",
      "verified_date": "${todayIso}",
      "verified_note": "e.g. Checked ${formatShortMonthDay(todayIso)} • Amazon Price Drop",
      "summary": "1-2 concise sentences on why this gear is useful for safety/range/prep and the current deal.",
      "sale_price": "" (for amazon) or "$129.99" (for direct if verified),
      "list_price": "" (for amazon) or "$179.99" (for direct if verified),
      "promo_code": "" or "SAVE10" (direct only),
      "deal_url": "" (for amazon) or "https://verified-direct-url..." (for direct),
      "amazon_asin": "" or "B0XXXXXXXX" (amazon only, leave blank if unsure),
      "amazon_search_query": "Targeted Amazon search terms" (amazon only),
      "source_url": "" or "https://verified-editorial-or-promo-source..."
    }
  ]
}
`;

  const payload = {
    model: GEMINI_MODEL,
    store: false,
    input: prompt,
    tools: [{ type: 'google_search' }],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: DEALS_RESPONSE_SCHEMA
    }
  };

  try {
    const response = await fetch(INTERACTIONS_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': GEMINI_API_KEY,
        'Api-Revision': INTERACTIONS_API_REVISION
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`API Error HTTP ${response.status}: ${errText}`);
    }

    const result = await response.json();
    const rawContent = extractInteractionText(result);
    if (!rawContent) {
      console.error('Empty interaction response received:', JSON.stringify(result, null, 2));
      throw new Error(`Empty response from Gemini (status: ${result.status || 'UNKNOWN'}).`);
    }

    const cleanJsonText = rawContent
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const parsed = JSON.parse(cleanJsonText);
    const incomingRaw = Array.isArray(parsed) ? parsed : parsed?.deals;
    if (!Array.isArray(incomingRaw) || incomingRaw.length === 0) {
      throw new Error('Gemini response was not a valid non-empty JSON array.');
    }

    const sanitizedCandidates = incomingRaw
      .map(item => sanitizeDeal(item, { todayIso, catalog, isPinned: false }))
      .filter(Boolean);

    // Verify direct retailer URLs are reachable
    const verifiedDeals = [];
    for (const deal of sanitizedCandidates) {
      if (deal.retailer_type === 'direct') {
        const check = await isUrlReachable(deal.deal_url);
        if (!check.ok) {
          console.warn(`Skipping direct deal with unreachable URL (${check.reason}): ${deal.name} -> ${deal.deal_url}`);
          continue;
        }
      }
      if (deal.source_url && deal.source_url !== deal.deal_url) {
        const srcCheck = await isUrlReachable(deal.source_url);
        if (!srcCheck.ok) {
          deal.source_url = '';
        }
      }
      verifiedDeals.push(deal);
    }

    if (verifiedDeals.length < MIN_NEW_DEALS) {
      throw new Error(
        `Only ${verifiedDeals.length} valid deals verified (minimum required: ${MIN_NEW_DEALS}). Keeping existing data/gear-deals.json unchanged.`
      );
    }

    const merged = deduplicateDeals([...pinnedDeals, ...verifiedDeals]).slice(0, MAX_TOTAL_DEALS);

    const formattedDate = now.toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'America/Los_Angeles'
    });
    const formattedTime = now.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
      timeZone: 'America/Los_Angeles'
    });
    const weekLabel = `Week of ${now.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'America/Los_Angeles'
    })}`;

    const outputData = {
      version: '1.0',
      last_updated: now.toISOString(),
      updated_formatted: `${formattedDate} • ${formattedTime}`,
      week_label: weekLabel,
      next_update_note: 'Automatically refreshed every Friday at 7:00 AM PT via GitHub Actions',
      affiliate_config: existingData.affiliate_config || DEFAULT_AFFILIATE_CONFIG,
      categories: CATEGORIES,
      deals: merged
    };

    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    const cliArgs = process.argv.slice(2);
    const isDraftMode = cliArgs.includes('--draft');
    const reviewHoursIdx = cliArgs.indexOf('--review-hours');
    const parsedHours = reviewHoursIdx !== -1 ? Number(cliArgs[reviewHoursIdx + 1]) : 12;
    const reviewWindowHours = Number.isFinite(parsedHours) && parsedHours > 0 ? parsedHours : 12;

    if (isDraftMode) {
      const publishAfter = new Date(now.getTime() + reviewWindowHours * 60 * 60 * 1000);
      const draftWrapper = {
        status: 'pending',
        drafted_at: now.toISOString(),
        publish_after: publishAfter.toISOString(),
        published_at: null,
        rejected_at: null,
        review_window_hours: reviewWindowHours,
        payload: outputData
      };
      fs.writeFileSync(DRAFT_FILE_PATH, JSON.stringify(draftWrapper, null, 2) + '\n', 'utf-8');
      console.log(
        `Staged ${merged.length} weekly gear deals in ${DRAFT_FILE_PATH} (${reviewWindowHours}h review window, auto-publish after ${publishAfter.toISOString()}).`
      );
    } else {
      fs.writeFileSync(DEALS_FILE_PATH, JSON.stringify(outputData, null, 2) + '\n', 'utf-8');
      console.log(
        `Successfully updated ${DEALS_FILE_PATH} with ${merged.length} deals (${pinnedDeals.length} pinned, ${merged.length - pinnedDeals.length} weekly).`
      );
    }
  } catch (error) {
    console.error('Failed to update weekly gear deals:', error);
    process.exit(1);
  }
}

module.exports = {
  DEALS_RESPONSE_SCHEMA,
  extractInteractionText,
  hostMatchesDomain,
  isAmazonUrl,
  isAuthorizedMedicalHost,
  sanitizeHttpsUrl,
  sanitizeImageUrl,
  isTraumaItem,
  isBlockedItem,
  sanitizeDollarPrice,
  sanitizeDiscountBadge,
  sanitizePriceTier,
  sanitizePromoCode,
  matchCatalogImage,
  sanitizeDeal,
  deduplicateDeals,
  isUrlReachable
};

if (require.main === module) {
  fetchWeeklyDeals();
}
