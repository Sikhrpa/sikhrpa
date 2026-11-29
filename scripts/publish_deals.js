const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DEALS_FILE_PATH = path.join(DATA_DIR, 'gear-deals.json');
const DRAFT_FILE_PATH = path.join(DATA_DIR, 'gear-deals-draft.json');

// 15-minute grace window so GitHub Actions cron jitter never delays a scheduled 12h publish by 6+ hours
const CRON_JITTER_GRACE_MS = 15 * 60 * 1000;

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

function validatePayload(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.deals)) {
    throw new Error('Draft payload is missing a valid deals array.');
  }
  if (payload.deals.length < 4) {
    throw new Error(`Draft payload has only ${payload.deals.length} deals (minimum required: 4).`);
  }
  for (const d of payload.deals) {
    if (d.retailer_type === 'amazon' && (d.sale_price || d.list_price)) {
      throw new Error(`Amazon deal must not include static dollar prices: ${d.id}`);
    }
    if (d.retailer_type === 'direct' && (!d.deal_url || !String(d.deal_url).startsWith('https://'))) {
      throw new Error(`Direct deal missing valid https:// deal_url: ${d.id}`);
    }
  }
}

function evaluateDraftAction(draft, mode, nowMs = Date.now()) {
  if (!draft || typeof draft !== 'object') {
    return { action: 'noop', reason: 'Draft file is empty or missing.' };
  }

  const status = String(draft.status || 'idle').toLowerCase().trim();

  if (mode === 'reject') {
    if (status === 'published' || status === 'idle') {
      return { action: 'noop', reason: `No pending draft to reject (current status: ${status}).` };
    }
    return { action: 'reject', reason: 'Draft marked rejected by officer.' };
  }

  if (status === 'rejected') {
    return { action: 'noop', reason: 'Draft was rejected; skipping publish.' };
  }
  if (status === 'published' || status === 'idle') {
    return { action: 'noop', reason: `No pending draft to publish (current status: ${status}).` };
  }
  if (!draft.payload) {
    return { action: 'noop', reason: 'Draft has no payload to publish.' };
  }

  if (mode === 'force' || status === 'approved') {
    return { action: 'publish', reason: mode === 'force' ? 'Immediate publish requested.' : 'Draft approved by officer.' };
  }

  // mode === 'if-due' and status === 'pending'
  const publishAfterMs = draft.publish_after ? Date.parse(draft.publish_after) : NaN;
  if (!Number.isFinite(publishAfterMs)) {
    return { action: 'publish', reason: 'No publish_after timestamp set; publishing pending draft.' };
  }

  if (nowMs + CRON_JITTER_GRACE_MS >= publishAfterMs) {
    return { action: 'publish', reason: '12-hour review window elapsed with no rejection; assuming approval.' };
  }

  const remainingMin = Math.ceil((publishAfterMs - nowMs) / 60000);
  return {
    action: 'wait',
    reason: `Review window still active (${remainingMin} minutes remaining until ${draft.publish_after}).`
  };
}

function main() {
  const args = new Set(process.argv.slice(2));
  let mode = 'if-due';
  if (args.has('--force') || args.has('--publish-now')) mode = 'force';
  else if (args.has('--reject')) mode = 'reject';

  if (!fs.existsSync(DRAFT_FILE_PATH)) {
    console.log('No data/gear-deals-draft.json found. Nothing to do.');
    return;
  }

  const draft = readJson(DRAFT_FILE_PATH);
  const now = new Date();
  const decision = evaluateDraftAction(draft, mode, now.getTime());

  console.log(`[publish_deals] mode=${mode} status=${draft.status} -> ${decision.action}: ${decision.reason}`);

  if (decision.action === 'reject') {
    draft.status = 'rejected';
    draft.rejected_at = now.toISOString();
    writeJson(DRAFT_FILE_PATH, draft);
    console.log('Updated data/gear-deals-draft.json to status="rejected". Live data/gear-deals.json unchanged.');
    return;
  }

  if (decision.action === 'publish') {
    validatePayload(draft.payload);
    writeJson(DEALS_FILE_PATH, draft.payload);

    draft.status = 'published';
    draft.published_at = now.toISOString();
    writeJson(DRAFT_FILE_PATH, draft);
    console.log(`Published ${draft.payload.deals.length} weekly gear deals to ${DEALS_FILE_PATH}.`);
    return;
  }
}

module.exports = {
  evaluateDraftAction,
  validatePayload,
  CRON_JITTER_GRACE_MS
};

if (require.main === module) {
  main();
}
