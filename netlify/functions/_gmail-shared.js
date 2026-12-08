// Shared Gmail helpers used by gmail.js, gmail-webhook.js and gmail-watch-rearm.js.
// Files prefixed with _ are not deployed as individual functions.
const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";
const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

// Sweep guardrails (added after the 2026-07-30 storm). A sweep files inbox mail,
// which makes Gmail emit a new push notification → another sweep; combined with
// aggressive Pub/Sub retries this snowballed until the Supabase pool was pinned.
// These cap how often a user can be swept and stop two sweeps overlapping.
const SWEEP_MIN_INTERVAL_MS = 30_000;   // at most one sweep per user per 30s
const SWEEP_STALE_MS = 5 * 60_000;      // an in-progress lock older than this is treated as dead
const { userGroupQuery } = require("./_group-lookup.js");
const TaxInbox = require("./_tax-inbox.js");
const { authUserFetch } = require("./_auth-user.js");
const { scanBookingFromEmailText } = require("../../booking-scan");
const { claudeCall } = require("./_claude");
const { recipeSourceForSender, extractRecipes, handleExtractedRecipes, aiTrashTestMode, findAiTrashLabelId, disposeProcessedEmail, enabledRecipeSources } = require("./_recipe-digest");
const MailJobs = require("./_mail-jobs");
const { emailSenderDomain, conversionSourceFor, conversionTooShort, convertNewsEmailToArticle, saveArticleToMediaSection } = require("./_news-articles");
const MusicShow = require("./_music-show");
const NewsLinks = require("./_news-links");

// ─── Token storage (Supabase tableplan_states, id = gmail_<userId>) ──────────

async function loadUserGmailTokens(serviceKey, userId) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.gmail_${userId}&select=state`, {
    headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, accept: "application/json" }
  });
  const rows = await res.json().catch(() => []);
  return rows[0]?.state || null;
}

async function saveUserGmailTokens(serviceKey, userId, tokens) {
  await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      authorization: `Bearer ${serviceKey}`,
      "content-type": "application/json",
      prefer: "resolution=merge-duplicates,return=minimal"
    },
    body: JSON.stringify({ id: `gmail_${userId}`, state: tokens })
  });
  // Maintain the email→userId mapping (isolated mail_accounts table) so the
  // Pub/Sub webhook can resolve this user from just the notification's address.
  if (tokens?.email) {
    try { await MailJobs.upsertAccount(serviceKey, tokens.email, userId); } catch { /* best effort */ }
  }
}

async function deleteUserGmailTokens(serviceKey, userId) {
  await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.gmail_${userId}`, {
    method: "DELETE",
    headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}` }
  });
}

// All connected Gmail users: [{ userId, tokens }]
async function listGmailUsers(serviceKey) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?id=like.gmail_*&select=id,state`, {
    headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, accept: "application/json" }
  });
  const rows = await res.json().catch(() => []);
  return rows
    .filter((r) => r.id.startsWith("gmail_") && r.state?.refreshToken)
    .map((r) => ({ userId: r.id.slice("gmail_".length), tokens: r.state }));
}

async function getUserId(accessToken, serviceKey) {
  try {
    const res = await authUserFetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${accessToken}` }
    });
    if (!res.ok) return null;
    const user = await res.json();
    return user.id || null;
  } catch { return null; }
}

async function getValidAccessToken(tokens, serviceKey, userId) {
  if (tokens.accessToken && tokens.expiresAt > Date.now() + 60000) return { token: tokens.accessToken };

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return {};

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: tokens.refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token" })
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    console.error("Gmail token refresh failed:", res.status, JSON.stringify(e));
    if (e.error === "invalid_grant") {
      // Refresh token expired or revoked — clear it so the app returns to the Connect view
      await deleteUserGmailTokens(serviceKey, userId);
      return { invalidGrant: true };
    }
    return {};
  }
  const data = await res.json();
  tokens.accessToken = data.access_token;
  tokens.expiresAt = Date.now() + (data.expires_in || 3600) * 1000;
  await saveUserGmailTokens(serviceKey, userId, tokens);
  return { token: data.access_token };
}

// ─── Gmail API helpers ────────────────────────────────────────────────────────

// ─── Gmail rate limits: one safe retry ───────────────────────────────────────
// Gmail enforces a per-user quota over a short moving window, so a quick burst
// (e.g. switching folders fast) can be refused with 429, or 403 with a
// rateLimitExceeded reason. A refused request did nothing, so repeating it is
// safe. We retry exactly ONCE, after the delay Gmail asks for (Retry-After,
// clamped) or ~1–1.5s. The worst case is one extra request per call — bounded,
// never a loop, so it can't snowball into a storm.
const RATE_LIMIT_REASONS = /^(rateLimitExceeded|userRateLimitExceeded)$/;
const RATE_LIMIT_MIN_MS = 500;
const RATE_LIMIT_MAX_MS = 4000;
let sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function isRateLimited(res) {
  if (!res) return false;
  if (res.status === 429) return true;
  if (res.status !== 403) return false;
  // A 403 is also used for real permission errors — only count it when Gmail
  // says it's a rate limit. Read a clone so the caller can still read the body.
  if (typeof res.clone !== "function") return false;
  const b = await res.clone().json().catch(() => null);
  const reasons = (b?.error?.errors || []).map((e) => e?.reason);
  return reasons.some((r) => RATE_LIMIT_REASONS.test(String(r || ""))) || /quota exceeded/i.test(b?.error?.message || "");
}

function rateLimitDelayMs(res) {
  const ra = Number(res?.headers?.get?.("retry-after"));
  if (Number.isFinite(ra) && ra > 0) return Math.min(RATE_LIMIT_MAX_MS, Math.max(RATE_LIMIT_MIN_MS, ra * 1000));
  return 1000 + Math.floor(Math.random() * 500);
}

async function fetchWithRateLimitRetry(url, opts) {
  const res = await fetch(url, opts);
  if (!(await isRateLimited(res))) return res;
  const wait = rateLimitDelayMs(res);
  console.warn(`[gmail] rate limited (${res.status}); one retry in ${wait}ms`);
  await sleep(wait);
  return fetch(url, opts); // second answer is final, whatever it is
}

function gFetch(token, path, method = "GET", body) {
  const opts = { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } };
  if (body) opts.body = JSON.stringify(body);
  return fetchWithRateLimitRetry(`${GMAIL_BASE}${path}`, opts);
}

// Bundle many GET sub-requests into ONE HTTP call to Gmail's batch endpoint.
// `paths` are the same GMAIL_BASE-relative paths gFetch takes (e.g.
// "/threads/ID?format=metadata"). Returns an array aligned to `paths`: each
// entry is the parsed JSON body, or null if that sub-request failed/couldn't be
// matched. This turns a 50-row inbox page (50 round trips) into a single one.
// Gmail caps a batch at 100 sub-requests, so we chunk; on a transport-level
// failure we fall back to individual gFetch calls so a bad batch never blanks
// the list.
//
// Rate limits are handled differently from other failures, because the old
// fallback (fire every sub-request individually, in parallel) is the worst
// possible answer to "slow down": a rate-limited batch, or rate-limited
// sub-requests inside a 200 batch, get ONE delayed retry and are otherwise left
// null. Callers show null rows as "couldn't load" rather than dropping them.
async function gBatchGet(token, paths, { _retry = true } = {}) {
  if (!paths.length) return [];
  const CHUNK = 100;
  if (paths.length > CHUNK) {
    const out = [];
    for (let i = 0; i < paths.length; i += CHUNK) {
      out.push(...await gBatchGet(token, paths.slice(i, i + CHUNK), { _retry }));
    }
    return out;
  }

  const boundary = "batch_" + Math.random().toString(36).slice(2);
  const body = paths.map((p, i) =>
    `--${boundary}\r\n` +
    `Content-Type: application/http\r\n` +
    `Content-ID: <item-${i}>\r\n\r\n` +
    `GET /gmail/v1/users/me${p}\r\n`
  ).join("") + `--${boundary}--`;

  // Slower, correct path: fetch each sub-request on its own. This is the
  // pre-batch behaviour, used as a safety net whenever the batch can't be
  // trusted (transport error, or a 200 whose body we couldn't parse) — never
  // for a rate limit.
  const fetchIndividually = () => Promise.all(paths.map(async (p) => {
    try { const r = await gFetch(token, p); return r.ok ? await r.json() : null; }
    catch { return null; }
  }));

  let res = null;
  try {
    const opts = {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/mixed; boundary=${boundary}` },
      body
    };
    // The whole batch being refused gets the same single safe retry as gFetch.
    res = _retry
      ? await fetchWithRateLimitRetry("https://gmail.googleapis.com/batch/gmail/v1", opts)
      : await fetch("https://gmail.googleapis.com/batch/gmail/v1", opts);
  } catch { res = null; }

  if (res && !res.ok && await isRateLimited(res)) {
    console.warn(`[gmail] batch of ${paths.length} still rate limited after retry; rows left unloaded`);
    return new Array(paths.length).fill(null);
  }
  if (!res || !res.ok) return fetchIndividually();

  const text = await res.text();
  const ctMatch = (res.headers?.get?.("content-type") || "").match(/boundary=([^;]+)/);
  const respBoundary = ctMatch ? ctMatch[1].trim().replace(/^"|"$/g, "") : null;
  if (!respBoundary) return fetchIndividually();

  const out = new Array(paths.length).fill(null);
  const limited = []; // indexes Gmail refused for rate limiting
  let parsedAny = false;
  for (const part of text.split(`--${respBoundary}`)) {
    if (!part.trim() || part.trim() === "--") continue;
    // Gmail echoes each request's Content-ID back prefixed with "response-",
    // which is how we realign responses to request order.
    const idMatch = part.match(/Content-ID:\s*<?(?:response-)?item-(\d+)>?/i);
    const idx = idMatch ? Number(idMatch[1]) : -1;
    if (idx < 0 || idx >= out.length) continue;
    parsedAny = true;
    // The sub-response's own status line, e.g. "HTTP/1.1 429 Too Many Requests".
    const statusMatch = part.match(/HTTP\/\d(?:\.\d)?\s+(\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 200;
    // The sub-response is HTTP headers, a blank line, then the JSON body; no
    // braces appear before the body, so first "{" … last "}" is the payload.
    const start = part.indexOf("{");
    const end = part.lastIndexOf("}");
    let json = null;
    if (start >= 0 && end > start) { try { json = JSON.parse(part.slice(start, end + 1)); } catch { /* leave null */ } }
    if (status >= 200 && status < 300) { out[idx] = json; continue; }
    const reasons = (json?.error?.errors || []).map((e) => String(e?.reason || ""));
    if (status === 429 || (status === 403 && (reasons.some((r) => RATE_LIMIT_REASONS.test(r)) || /quota exceeded/i.test(json?.error?.message || "")))) {
      limited.push(idx);
    }
    // Any other error (404 for a thread deleted mid-list, …) stays null.
  }

  // Fail safe: if we matched NOTHING out of a non-empty batch, the response
  // format wasn't what we expected — fall back rather than return an empty
  // inbox. (A batch where every sub-request legitimately 404s is rare and would
  // just re-fail individually, i.e. no worse.)
  if (!parsedAny) return fetchIndividually();

  // Rate-limited sub-requests: one delayed retry, as a smaller batch, and only
  // once (the retry itself never retries).
  if (limited.length && _retry) {
    const wait = 1000 + Math.floor(Math.random() * 500);
    console.warn(`[gmail] ${limited.length} of ${paths.length} batch rows rate limited; one retry in ${wait}ms`);
    await sleep(wait);
    const again = await gBatchGet(token, limited.map((i) => paths[i]), { _retry: false });
    limited.forEach((i, k) => { out[i] = again[k] ?? null; });
  }
  return out;
}

function headersMap(headers = []) {
  return Object.fromEntries(headers.map((h) => [h.name.toLowerCase(), h.value]));
}

function extractBody(payload) {
  if (!payload) return "";
  if (payload.body?.data) {
    if (payload.mimeType === "text/plain" || payload.mimeType === "text/html") return decodeB64(payload.body.data);
  }
  if (payload.parts) {
    const html = payload.parts.find((p) => p.mimeType === "text/html");
    if (html?.body?.data) return decodeB64(html.body.data);
    const plain = payload.parts.find((p) => p.mimeType === "text/plain");
    if (plain?.body?.data) return decodeB64(plain.body.data);
    for (const part of payload.parts) { const t = extractBody(part); if (t) return t; }
  }
  return "";
}

function decodeB64(encoded) {
  return Buffer.from(encoded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf-8");
}

function htmlToText(html) {
  if (!html) return "";
  if (!/<[a-z][\s\S]*>/i.test(html)) return cleanInvisible(html);
  return cleanInvisible(html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(style|script|head|title)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"'));
}

// Marketing and receipt emails pad their preview line with hundreds of invisible
// characters (&#847; &zwnj; &#8199; &shy; …). Left in, they ate the reader's
// 9,000-character window before the order total (Anthropic's Stripe receipt,
// 2026-11-24). Decode numeric entities, drop the invisible ones, squeeze spaces.
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u2028-\u202F\u205F-\u206F\u3164\uFEFF\uFFA0]/g;
function cleanInvisible(text) {
  return String(text || "")
    .replace(/&#x([0-9a-f]{1,6});/gi, (m, h) => safeChar(parseInt(h, 16), m))
    .replace(/&#(\d{1,7});/g, (m, d) => safeChar(parseInt(d, 10), m))
    .replace(/&(zwnj|zwj|shy|lrm|rlm|ensp|emsp|thinsp|hairsp|nbsp);/gi, " ")
    .replace(INVISIBLE, "")
    .replace(/[ \t\u00A0\u2000-\u200A\u3000]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
function safeChar(code, fallback) {
  try { return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : fallback; } catch { return fallback; }
}

function cleanSnippet(raw) {
  if (!raw) return "";
  return raw
    .replace(/&(zwnj|zwj|lrm|rlm|shy|#8203|#8204|#8205|#xfeff|#x200[bcdef]);/gi, "")
    .replace(/[​‌‍‎‏﻿­]/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// ─── Suggestions storage (Supabase tableplan_states, id = mailsugg_<userId>) ──

async function loadMailSuggestions(serviceKey, userId) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.mailsugg_${userId}&select=state`, {
    headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, accept: "application/json" }
  });
  const rows = await res.json().catch(() => []);
  const state = rows[0]?.state || {};
  return {
    lastHistoryId: state.lastHistoryId || "",
    watchExpiration: state.watchExpiration || 0,
    processedIds: Array.isArray(state.processedIds) ? state.processedIds : [],
    retryIds: Array.isArray(state.retryIds) ? state.retryIds : [],
    attempts: (state.attempts && typeof state.attempts === "object" && !Array.isArray(state.attempts)) ? state.attempts : {},
    suggestions: Array.isArray(state.suggestions) ? state.suggestions : [],
    lastSweepAt: state.lastSweepAt || 0,      // when the last sweep finished (debounce)
    sweepStartedAt: state.sweepStartedAt || 0 // in-progress lock; 0 = no sweep running
  };
}

// Returns true on success. The sweep's concurrency lock and checkpoint both
// rely on this write landing, so callers check the result and fail closed.
async function saveMailSuggestions(serviceKey, userId, data) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?on_conflict=id`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      authorization: `Bearer ${serviceKey}`,
      "content-type": "application/json",
      prefer: "resolution=merge-duplicates,return=minimal"
    },
    body: JSON.stringify({ id: `mailsugg_${userId}`, state: data, updated_at: new Date().toISOString() })
  });
  // A silently-failing checkpoint write is exactly what let the sweep reprocess
  // (and re-spend on) the same emails — surface it loudly.
  if (!res.ok) console.error(`[sweep] checkpoint save failed ${res.status} for ${userId}`);
  return res.ok;
}

// ─── AI triage ────────────────────────────────────────────────────────────────

// Mail AI toggle for automatic triage (todo/booking suggestions). Default on.
function inboxTriageEnabled(mailAiSettings) {
  return (mailAiSettings || {}).inboxTriageSuggestions !== false;
}

async function triageEmail(anthropicKey, { subject, from, date, bodyText }) {
  const system = [
    "You triage incoming emails for a personal life-management app and suggest concrete in-app actions.",
    'Reply with ONLY valid JSON, no markdown: {"suggestions": [...]}',
    'Each suggestion: {"kind": "add_todo" | "add_booking", "title": "short imperative action", "details": "one line of context", "dueDate": "YYYY-MM-DD" or ""}',
    '"add_booking" is ONLY for confirmations of travel bookings (lodging, flights, rental cars, trains, ferries) worth saving to a trip planner.',
    '"add_todo" is ONLY for things the recipient personally must act on: bills to pay, RSVPs to answer, appointments to confirm or attend, forms or documents to submit or sign, expiring renewals, deliveries requiring action.',
    'Return {"suggestions": []} for marketing, newsletters, promotions, social notifications, receipts that need no action, FYI-only messages, and anything ambiguous.',
    "Be conservative: fewer, higher-confidence suggestions. Most emails deserve none."
  ].join("\n");
  const user = `Subject: ${subject}\nFrom: ${from}\nDate: ${date}\n\n${(bodyText || "").slice(0, 8000)}`;
  const text = await claudeCall(anthropicKey, { system, user, maxTokens: 512 });
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return [];
  let parsed;
  try { parsed = JSON.parse(m[0]); } catch { return []; }
  return (Array.isArray(parsed.suggestions) ? parsed.suggestions : [])
    .filter((s) => ["add_todo", "add_booking"].includes(s.kind) && s.title)
    .slice(0, 3)
    .map((s) => ({
      kind: s.kind,
      title: String(s.title).slice(0, 140),
      details: String(s.details || "").slice(0, 200),
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(s.dueDate) ? s.dueDate : ""
    }));
}

// ─── Email receipt extraction (mailAiSettings.receiptExtract, default on) ────
// Order-confirmation emails get itemized by Claude, each item assigned one of
// the household's budget categories, and the result stored per household in
// the service-only row finreceipts_<groupId>. The Finance page matches
// receipts to bank transactions by total+date and prefills the split editor.
const RECEIPT_HINT_RE = /receipt|your order|order confirm|order #|purchase confirmation|thanks for (your |shopping)|e-receipt|order has (shipped|been placed)/i;

async function loadReceiptContext(serviceKey, userId, mailAi) {
  if (mailAi.receiptExtract === false) return null;
  try {
    const headers = { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, accept: "application/json" };
    const gRes = await fetch(`${SUPABASE_URL}/rest/v1/${userGroupQuery(userId)}`, { headers });
    if (!gRes.ok) return null;
    const groupId = (await gRes.json())[0]?.group_id;
    if (!groupId) return null;
    const fRes = await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.${encodeURIComponent(groupId + ":finance")}&select=state`, { headers });
    const rows = fRes.ok ? await fRes.json() : [];
    const groups = rows[0]?.state?.financeBudgetGroups || [];
    const categories = groups.flatMap((g) => (g.categories || []).map((c) => ({ key: `cat:${g.id}:${c.id}`, name: `${g.label} · ${c.name}` })));
    return categories.length ? { groupId, categories } : null;
  } catch { return null; }
}

async function extractReceipt(anthropicKey, { subject, from, date, bodyText, categories }) {
  const cats = Array.isArray(categories) ? categories : [];
  const system = [
    "You extract purchase receipts / order confirmations from emails for a household budget app.",
    'Reply with ONLY valid JSON, no markdown: {"receipt": {...}} or {"receipt": null}.',
    "Return a receipt for any email that confirms a purchase, order, subscription or membership charge, or a paid invoice, and shows the amount charged. Return null for marketing, shipping-only updates and unpaid quotes.",
    "A total of 0 (fully discounted, free with a promotion) is still a receipt: return it with total 0.",
    "If the email lists no separate items (a subscription or plan, for example), return one item named after the plan or product with its price.",
    'Receipt shape: {"merchant": "...", "date": "YYYY-MM-DD", "subtotal": 10.00, "tax": 0.80, "total": 12.34, "cardLast4": "1234" or null, "orderNumber": "..." or null, "items": [{"name": "...", "price": 1.23, "category": "<key>" or null}]}',
    "total = the amount actually charged (after tax, shipping, discounts). date = the order or purchase date.",
    "cardLast4 = the last 4 digits of the payment card only when the email prints them; orderNumber = the store's order number when shown.",
    cats.length ? "Assign each item the best-fitting budget category key from this list; use null when unsure:" : "Use null for every item's category.",
    cats.map((c) => `${c.key} = ${c.name}`).join("\n")
  ].join("\n");
  const user = `Subject: ${subject}\nFrom: ${from}\nDate: ${date}\n\n${(bodyText || "").slice(0, 9000)}`;
  const text = await claudeCall(anthropicKey, { system, user, maxTokens: 1800 });
  return parseReceiptReply(text, cats);
}

// The reader's JSON reply → a receipt for the finreceipts_ inbox, or null.
// Pure (no network), so tests can check it.
function parseReceiptReply(text, categories = []) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  let parsed;
  try { parsed = JSON.parse(m[0]); } catch { return null; }
  const r = parsed && parsed.receipt;
  // A $0 total is a real receipt (a membership free with a promotion, Luke
  // 2026-11-24); only a missing or unreadable total means there's no receipt.
  if (!r || r.total === null || r.total === undefined || r.total === "" || !Number.isFinite(Number(r.total)) || Number(r.total) < 0) return null;
  const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const validKeys = new Set(categories.map((c) => c.key));
  const items = (Array.isArray(r.items) ? r.items : []).slice(0, 60).map((it) => ({
    name: String(it?.name || "").slice(0, 80),
    price: money(it?.price),
    category: validKeys.has(it?.category) ? it.category : ""
  }));
  // Portions = per-category item sums; uncategorized items plus the
  // tax/shipping remainder form one unlabeled portion for the user to assign.
  const byCat = {};
  let assigned = 0;
  for (const it of items) {
    if (!it.category || !it.price) continue;
    byCat[it.category] = Math.round(((byCat[it.category] || 0) + it.price) * 100) / 100;
    assigned += it.price;
  }
  const portions = Object.entries(byCat).map(([label, amount]) => ({ label, amount }));
  const remainder = Math.round((Number(r.total) - assigned) * 100) / 100;
  if (remainder > 0.02) portions.push({ label: "", amount: remainder });
  const last4 = String(r.cardLast4 ?? "").replace(/\D/g, "");
  return {
    merchant: String(r.merchant || "").slice(0, 60),
    date: /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : "",
    subtotal: Math.max(0, money(r.subtotal)),
    tax: Math.max(0, money(r.tax)),
    total: money(r.total),
    cardLast4: last4.length === 4 ? last4 : "",
    orderNumber: String(r.orderNumber ?? "").trim().slice(0, 60),
    items,
    portions,
    at: new Date().toISOString()
  };
}

async function saveFinanceReceipts(serviceKey, groupId, newReceipts) {
  const { updateRawRow } = require("./_state-sections.js");
  await updateRawRow(serviceKey, `finreceipts_${groupId}`, (s) => {
    const existing = s.receipts || [];
    const seen = new Set(existing.map((r) => r.id));
    return { receipts: [...newReceipts.filter((r) => !seen.has(r.id)), ...existing].slice(0, 40) };
  });
}

// ─── History delta + inbox sweep ─────────────────────────────────────────────

// Returns { ids, historyId } of INBOX messages added since startHistoryId,
// or null when the checkpoint is too old (Gmail returns 404).
async function fetchHistoryDelta(gToken, startHistoryId) {
  const ids = new Set();
  let pageToken;
  let latest = String(startHistoryId);
  do {
    const params = new URLSearchParams({
      startHistoryId: String(startHistoryId),
      historyTypes: "messageAdded",
      labelId: "INBOX",
      maxResults: "100"
    });
    if (pageToken) params.set("pageToken", pageToken);
    const r = await gFetch(gToken, `/history?${params}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Gmail history failed (${r.status})`);
    const data = await r.json();
    for (const h of data.history || []) {
      for (const m of h.messagesAdded || []) {
        if ((m.message?.labelIds || []).includes("INBOX")) ids.add(m.message.id);
      }
    }
    if (data.historyId) latest = data.historyId;
    pageToken = data.nextPageToken;
  } while (pageToken);
  return { ids: [...ids], historyId: latest };
}

// Fetch new inbox mail since the durable checkpoint, triage each message with
// Claude, and append pending suggestions. Shared by the Pub/Sub webhook, the
// daily re-arm catch-up, and the manual "check now" action.
//
// Durability model (see supabase-mail-jobs.sql + _mail-jobs.js): a single ATOMIC
// claim gates all work; per-message idempotency + bounded retries live in the
// mail_processed table; a per-user rate cap is the circuit breaker. This runs
// against dedicated, isolated tables so a notification burst can never become a
// read storm on tableplan_states again.
async function runInboxSweep(tokens, serviceKey, userId, { anthropicKey, preClaimed } = {}) {
  if (!anthropicKey) throw new Error("ANTHROPIC_API_KEY not configured.");

  // The one gate. Unless the caller already claimed (the webhook does, so it
  // only spawns this function when a sweep is actually due), win the atomic
  // claim or return immediately — debounced / in-progress / rate-capped all
  // resolve here in a single cheap conditional on an isolated table.
  if (!preClaimed) {
    const claimed = await MailJobs.claimSweep(serviceKey, userId);
    if (!claimed) return { scanned: 0, added: 0, skipped: "not-claimed" };
  }

  const t0 = Date.now();
  let newHistoryId = "";
  let scanned = 0, addedCount = 0, disposed = 0;
  try {
    const { token: gToken, invalidGrant } = await getValidAccessToken(tokens, serviceKey, userId);
    if (invalidGrant) throw new Error("Gmail connection expired — please reconnect.");
    if (!gToken) throw new Error("Could not get Gmail access token.");

    // New inbox mail since the durable history checkpoint (mail_sweep_state).
    const checkpoint = await MailJobs.getSweepCheckpoint(serviceKey, userId);
    let messageIds = [];
    if (checkpoint) {
      const delta = await fetchHistoryDelta(gToken, checkpoint);
      if (delta) { messageIds = delta.ids; newHistoryId = delta.historyId; }
    }
    if (!newHistoryId) {
      // First run, or the checkpoint expired: look at the last day of inbox mail.
      const params = new URLSearchParams({ maxResults: "10", q: "in:inbox newer_than:1d" });
      const r = await gFetch(gToken, `/messages?${params}`);
      if (!r.ok) throw new Error(`Gmail list failed (${r.status})`);
      const data = await r.json();
      messageIds = (data.messages || []).map((m) => m.id);
      const profRes = await gFetch(gToken, "/profile");
      const prof = await profRes.json().catch(() => ({}));
      newHistoryId = String(prof.historyId || "");
    }

    // Mail AI feature flags (config state section) + suggestions list — read
    // once, only after the claim wins (never per notification).
    const appCfg = await loadAppConfig(serviceKey, userId);
    const mailAi = appCfg?.mailAiSettings || {};
    const testMode = aiTrashTestMode(mailAi);
    const autoDeleteSimplefin = mailAi.autoDeleteSimplefin !== false;
    // Mail AI → "Inbox triage suggestions" (default ON: only an explicit false
    // disables it). Gates the per-email triage call and the booking scan.
    const triageOn = inboxTriageEnabled(mailAi);
    // Mail AI → "Tax forms to Document" (default ON; no AI involved).
    const taxDocsOn = TaxInbox.taxDocumentsEnabled(mailAi);
    const newsEnabled = NewsLinks.enabledNewsLinkSources(mailAi).length > 0;
    // News mail is ALWAYS filed to Apps/AI trash (Luke, 2026-09-27), regardless
    // of test mode, so the label is needed whenever a news paper is enabled.
    const aiTrashLabelId = (((enabledRecipeSources(mailAi).length || autoDeleteSimplefin) && testMode) || newsEnabled)
      ? await findAiTrashLabelId(gFetch, gToken)
      : null;
    // The news seen record, read once per sweep (not per message). A failed
    // read just means cross-sweep dedup happens at merge time instead.
    let newsSeenAtStart = {};
    // Which papers Luke is signed in to (NEWS_PAGE_DESIGN.md §4) — a paper's links
    // are collected only while it is. A failed read leaves news mail pending for
    // the next sweep (below) rather than triaging it, which would lose it for good.
    let newsSignIns = {};
    let newsSignInsFailed = false;
    if (newsEnabled) {
      try { newsSeenAtStart = await NewsLinks.loadNewsSeen(serviceKey, userId); }
      catch (e) { console.error("[news-links] seen load failed:", e.message); }
      try { newsSignIns = await NewsLinks.loadNewsSignIns(serviceKey, userId); }
      catch (e) { newsSignInsFailed = true; console.error("[news-links] sign-in status load failed — news mail left for retry:", e.message); }
    }
    const receiptCtx = await loadReceiptContext(serviceKey, userId, mailAi);
    const sugg = await loadMailSuggestions(serviceKey, userId);

    // Bounded, DB-claimed, idempotent batch: new candidates + carried-over
    // still-pending, oldest first, attempts recorded, over-cap quarantined.
    const fresh = await MailJobs.takeMessages(serviceKey, userId, messageIds, {
      max: MailJobs.MSG_MAX_ATTEMPTS, limit: MailJobs.MSG_BATCH_LIMIT
    });
    scanned = fresh.length;

    // Messages are processed in parallel so the sweep stays within the Netlify
    // function time limit even at the batch cap. Each returns
    // { suggestions, retry?, receipt?, disposed? } — retry leaves the message
    // pending (retried next sweep until the DB quarantines it at the cap).
    const perMessage = await Promise.all(fresh.map(async (messageId) => {
      const r = await gFetch(gToken, `/messages/${messageId}?format=full`);
      if (!r.ok) {
        // 404/410 → deleted: treat as handled so it ages out. Others transient.
        const gone = r.status === 404 || r.status === 410;
        return { suggestions: [], retry: !gone };
      }
      const msg = await r.json();
      const hdrs = headersMap(msg.payload?.headers);
      const fromSelf = tokens.email && (hdrs.from || "").toLowerCase().includes(tokens.email.toLowerCase());
      if (fromSelf) return { suggestions: [] };

      // Opt-in: auto-delete SimpleFIN Bridge's "Transaction data accessed from
      // new IP" alerts. Matched narrowly so no other SimpleFIN mail is touched.
      if (autoDeleteSimplefin &&
          /(^|[<@.])simplefin\.org\b/i.test(hdrs.from || "") &&
          /transaction data accessed/i.test(hdrs.subject || "")) {
        const filed = await disposeProcessedEmail(gFetch, gToken, messageId, { testMode, aiTrashLabelId });
        if (!filed) return { suggestions: [], retry: true };
        console.log(`[simplefin-autodelete] disposed ${messageId} (${testMode ? "AI trash" : "trash"})`);
        return { suggestions: [], disposed: true };
      }

      // Sign-in status unknown this sweep: leave mail from an enabled paper pending.
      if (newsSignInsFailed && NewsLinks.newsLinkSourceForSender(hdrs.from, mailAi)) return { suggestions: [], retry: true };

      const rawBody = extractBody(msg.payload) || "";

      // One email can feed several outputs (NEWS_INTAKE_DESIGN.md §3.1): recipe
      // links, news-article cards, and a listenable newsletter article. Each is
      // idempotent on retry (recipes URL-keyed, news via the seen record, the
      // article by id news-<messageId>). If ANY produced something, the email is
      // filed; otherwise it falls through to normal triage.
      const recipeSource = recipeSourceForSender(hdrs.from, mailAi);
      const newsLinkSource = NewsLinks.newsLinkSourceForSender(hdrs.from, mailAi, { signIns: newsSignIns });
      const convSource = conversionSourceFor(hdrs.from, hdrs.subject, mailAi);
      let recipeHandled = false;

      // Recipe digests: collect recipe links first.
      if (recipeSource) {
        try {
          const recipes = await extractRecipes(rawBody, recipeSource);
          if (recipes.length) {
            const result = await handleExtractedRecipes(serviceKey, userId, mailAi, anthropicKey, recipes);
            recipeHandled = true;
            console.log(`[recipe-digest] ${recipeSource.name}: queued ${result.queued}, filtered ${result.filtered}, health ${result.health} from ${messageId}`);
          }
        } catch (e) {
          console.error(`[recipe-digest] ${recipeSource.name} failed — left for retry:`, e.message);
          return { suggestions: [], retry: true };
        }
      }

      // News links → cards. Collected here, written ONCE for the whole batch
      // after all messages finish (parallel per-message writes would race).
      let news = null;
      if (newsLinkSource) {
        // A paper's main newsletter (one the briefing conversion takes) supplies
        // the Front page lead: its first linked article.
        const lead = !!convSource && !(convSource.generic && recipeHandled) && !conversionTooShort(convSource, rawBody);
        news = await NewsLinks.collectNewsCards(rawBody, newsLinkSource, { emailDate: hdrs.date || "", seen: newsSeenAtStart, lead });
        console.log(`[news-links] ${newsLinkSource.name}: ${news.cards.length} new of ${news.seenIds.length} unseen from ${messageId}`);
      }

      // News → listenable article, saved before the email is filed away.
      let converted = false;

      // A playlist newsletter (The Amplifier) becomes a music show for the Listen
      // bell instead of a plain article (AMPLIFIER_DESIGN.md). No AI: it's parsed.
      // If it doesn't parse as a playlist, the generic conversion below takes it.
      const showSource = MusicShow.musicShowSourceFor(hdrs.from, hdrs.subject, mailAi);
      if (showSource) {
        const show = MusicShow.parseMusicShow(rawBody);
        if (show) {
          try {
            await MusicShow.resolveShowSongs(show);
            const article = { ...MusicShow.musicShowArticle(show, showSource, { messageId, subject: hdrs.subject || "", date: hdrs.date || "" }), senderDomain: emailSenderDomain(hdrs.from) };
            await saveArticleToMediaSection(serviceKey, userId, article);
            converted = true;
            const found = show.songs.filter((s) => s.appleMusicId).length;
            console.log(`[music-show] ${showSource.name}: saved "${article.title}" (${show.songs.length} songs, ${found} Apple Music ids)`);
          } catch (e) {
            console.error(`[music-show] ${showSource.name} failed — left for retry:`, e.message);
            return { suggestions: [], retry: true };
          }
        } else {
          console.log(`[music-show] ${showSource.name}: not a playlist issue — using the article conversion`);
        }
      }

      // A recipe email (NYT Cooking) is never converted by the generic path.
      if (!converted && convSource && !(convSource.generic && recipeHandled) && !conversionTooShort(convSource, rawBody)) {
        try {
          const articleHtml = await convertNewsEmailToArticle(anthropicKey, convSource, {
            subject: hdrs.subject || "", date: hdrs.date || "", html: rawBody
          });
          const article = {
            id: "news-" + messageId,
            url: null,
            title: hdrs.subject || convSource.name,
            author: convSource.publication,
            date: hdrs.date ? new Date(hdrs.date).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "",
            publication: "email",
            senderDomain: emailSenderDomain(hdrs.from),
            savedAt: (hdrs.date && !isNaN(new Date(hdrs.date)) ? new Date(hdrs.date) : new Date()).toISOString(),
            text: articleHtml
          };
          await saveArticleToMediaSection(serviceKey, userId, article);
          converted = true;
          console.log(`[news-article] ${convSource.name}: saved "${article.title}"`);
        } catch (e) {
          console.error(`[news-article] ${convSource.name} failed — left for retry:`, e.message);
          return { suggestions: [], retry: true };
        }
      }

      const newsHandled = !!news && news.found > 0;
      if (recipeHandled || newsHandled || converted) {
        // News mail (it linked articles) is filed after the batch's news write
        // (below), always to Apps/AI trash; everything else is filed now, as before.
        if (newsHandled) return { suggestions: [], news, messageId };
        const filed = await disposeProcessedEmail(gFetch, gToken, messageId, { testMode, aiTrashLabelId });
        console.log(`[mail-ai] filed ${messageId} (${testMode ? "AI trash" : "trash"}${filed ? "" : " — FAILED"})`);
        return { suggestions: [], disposed: true };
      }

      // Triage only the NEW text (replies quote the whole thread).
      const bodyText = stripQuotedReply(htmlToText(rawBody));
      const emailMeta = { subject: hdrs.subject || "(no subject)", from: hdrs.from || "", date: hdrs.date || "" };

      let receipt = null;
      if (receiptCtx && RECEIPT_HINT_RE.test(`${emailMeta.subject} ${emailMeta.from}`)) {
        try {
          receipt = await extractReceipt(anthropicKey, { ...emailMeta, bodyText, categories: receiptCtx.categories });
          if (receipt) {
            receipt.id = messageId;
            console.log(`[receipt] extracted ${receipt.merchant || "?"} $${receipt.total} (${receipt.items.length} items)`);
          }
        } catch (e) {
          console.error("[receipt] extraction failed:", e.message);
        }
      }

      // Tax forms by email (TAX_DESIGN.md §2 #4): noted for the app to file; no AI call.
      let taxItems = [];
      if (taxDocsOn) {
        try { taxItems = await TaxInbox.taxItemsForMessage({ messageId, payload: msg.payload, ...emailMeta }); }
        catch (e) { console.error("[tax-inbox] check failed:", e.message); }
      }

      let ideas = [];
      if (triageOn) {
        try {
          ideas = await triageEmail(anthropicKey, { ...emailMeta, bodyText });
        } catch (e) {
          console.error("Triage failed for message", messageId, e.message);
          return { suggestions: [], retry: true, receipt, taxItems };
        }
      }

      const out = [];
      for (let i = 0; i < ideas.length; i++) {
        const idea = ideas[i];
        const suggestion = {
          id: `sg_${messageId}_${i}`,
          messageId,
          threadId: msg.threadId || "",
          kind: idea.kind,
          title: idea.title,
          details: idea.details,
          dueDate: idea.dueDate,
          emailSubject: emailMeta.subject,
          emailFrom: emailMeta.from,
          emailDate: emailMeta.date,
          status: "pending",
          createdAt: new Date().toISOString()
        };
        if (idea.kind === "add_booking") {
          if (!triageOn) continue;
          try {
            const emailText = `Subject: ${emailMeta.subject}\nFrom: ${emailMeta.from}\nDate: ${emailMeta.date}\n\n${bodyText}`;
            const booking = await scanBookingFromEmailText(emailText, { apiKey: anthropicKey });
            if (!booking) continue;
            suggestion.booking = booking;
          } catch (e) {
            console.error("Booking extraction failed for message", messageId, e.message);
            continue;
          }
        }
        out.push(suggestion);
      }
      return { suggestions: out, receipt, taxItems };
    }));

    // News cards from the whole batch → ONE row write (re-read fresh), then file
    // those emails to Apps/AI trash. If the write fails, the emails stay put and
    // are retried next sweep (the seen record makes the retry idempotent).
    const newsMsgs = perMessage.filter((r) => r.news);
    if (newsMsgs.length) {
      try {
        const { added } = await NewsLinks.saveNewsBatch(serviceKey, userId, newsMsgs.map((r) => r.news));
        console.log(`[news-links] batch: ${added} card(s) written to news_articles`);
        await Promise.all(newsMsgs.map(async (r) => {
          const filed = await disposeProcessedEmail(gFetch, gToken, r.messageId, { testMode: true, aiTrashLabelId });
          r.disposed = true;
          if (!filed) console.error(`[news-links] could not file ${r.messageId} to Apps/AI trash`);
        }));
      } catch (e) {
        console.error("[news-links] batch save failed — emails left for retry:", e.message);
        for (const r of newsMsgs) r.retry = true;
      }
    }

    // Successfully-handled messages → done; retry=true ones stay pending.
    const doneIds = fresh.filter((_, i) => !perMessage[i].retry);
    await MailJobs.markDone(serviceKey, doneIds);
    disposed = perMessage.filter((r) => r.disposed).length;

    // Tax-form attachments → taxinbox_<userId> (one write per sweep).
    const taxItems = perMessage.flatMap((r) => r.taxItems || []);
    if (taxItems.length) {
      try { await TaxInbox.addTaxItems(serviceKey, userId, taxItems); console.log(`[tax-inbox] noted ${taxItems.length} tax form(s)`); }
      catch (e) { console.error("[tax-inbox] save failed:", e.message); }
    }

    // Receipts → finance section (unchanged).
    const receipts = perMessage.map((r) => r.receipt).filter(Boolean);
    if (receipts.length && receiptCtx) {
      try { await saveFinanceReceipts(serviceKey, receiptCtx.groupId, receipts); }
      catch (e) { console.error("[receipt] save failed:", e.message); }
    }

    // Merge new suggestions (thread/title dedupe) and write the suggestions row
    // ONLY when it actually changed — no self-invalidating writes.
    const added = perMessage.flatMap((r) => r.suggestions);
    const existingIds = new Set(sugg.suggestions.map((s) => s.id));
    const normTitle = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const isDuplicate = (s) => sugg.suggestions.some((e) =>
      (s.threadId && e.threadId && e.threadId === s.threadId && e.kind === s.kind) ||
      (e.kind === s.kind && normTitle(e.title) === normTitle(s.title))
    );
    const newOnes = added.filter((s) => !existingIds.has(s.id) && !isDuplicate(s));
    addedCount = newOnes.length;
    if (newOnes.length) {
      const merged = [...newOnes, ...sugg.suggestions].slice(0, 100);
      await saveMailSuggestions(serviceKey, userId, { suggestions: merged, watchExpiration: sugg.watchExpiration });
    }

    MailJobs.logSweep({ user: String(userId).slice(0, 8), scanned, added: addedCount, disposed, ms: Date.now() - t0, result: "ok" });
    return { scanned, added: addedCount };
  } catch (e) {
    MailJobs.logSweep({ user: String(userId).slice(0, 8), scanned, ms: Date.now() - t0, result: "error", error: e.message });
    throw e;
  } finally {
    // Always release the lock + advance the checkpoint, even on error.
    await MailJobs.releaseSweep(serviceKey, userId, newHistoryId).catch(() => {});
    if (Math.random() < 0.05) await MailJobs.pruneProcessed(serviceKey, 14);
  }
}

// App config (the user's "<groupId>:config" state section — feature flags etc.)
async function loadAppConfig(serviceKey, userId) {
  const { getUserGroupId, loadSection } = require("./_state-sections.js");
  const groupId = await getUserGroupId(serviceKey, userId);
  if (!groupId) return null;
  const row = await loadSection(serviceKey, groupId, "config").catch(() => null);
  return row?.state || null;
}

// Cuts a plain-text email body at the first quoted-reply marker, leaving only
// what the sender newly wrote. Conservative: unrecognized formats pass whole.
function stripQuotedReply(text) {
  const t = String(text || "");
  const markers = [
    /\r?\nOn [^\r\n]{1,140} wrote:\s*\r?\n/, // Gmail/Apple "On Tue, Jul 15, 2026… <x> wrote:"
    /\r?\n-{2,}\s*Original Message\s*-{2,}/i, // Outlook classic
    /\r?\nFrom:\s[^\r\n]{1,200}\r?\n(Sent|Date):\s/i, // Outlook top-quote header
    /\r?\n>{1}\s?[^\r\n]*\r?\n(>{1}\s?[^\r\n]*\r?\n){3,}/ // long ">"-quoted run
  ];
  let cut = t.length;
  for (const re of markers) {
    const m = re.exec(t);
    if (m && m.index < cut) cut = m.index;
  }
  return t.slice(0, cut);
}

// ─── Snooze (emulated — the Gmail API has no native snooze) ──────────────────
// Snoozing removes INBOX and parks the thread under a user "Snoozed" label,
// recording a wake time in row mailsnooze_<userId>. processDueSnoozes (run by
// the every-15-min scheduled function) returns due threads to the inbox,
// marked unread so they surface, and drops the record.

async function loadSnoozes(serviceKey, userId) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.mailsnooze_${userId}&select=state`,
    { headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, accept: "application/json" } }
  );
  if (!res.ok) return [];
  const rows = await res.json();
  return Array.isArray(rows[0]?.state?.snoozes) ? rows[0].state.snoozes : [];
}

async function saveSnoozes(serviceKey, userId, snoozes) {
  await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?on_conflict=id`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      authorization: `Bearer ${serviceKey}`,
      "content-type": "application/json",
      prefer: "resolution=merge-duplicates,return=minimal"
    },
    body: JSON.stringify({ id: `mailsnooze_${userId}`, state: { snoozes }, updated_at: new Date().toISOString() })
  });
}

async function findOrCreateSnoozedLabel(gToken) {
  const r = await gFetch(gToken, "/labels");
  if (r.ok) {
    const data = await r.json();
    const hit = (data.labels || []).find((l) => l.type === "user" && (l.name || "").toLowerCase() === "snoozed");
    if (hit) return hit.id;
  }
  const c = await gFetch(gToken, "/labels", "POST", { name: "Snoozed", labelListVisibility: "labelShow", messageListVisibility: "show" });
  const made = await c.json().catch(() => ({}));
  return c.ok ? made.id : null;
}

async function modifyWholeThread(gToken, threadId, addLabelIds, removeLabelIds) {
  // Atomic thread-level modify — one request for every message in the thread,
  // so a wake/unsnooze can't partially apply (which used to strand a thread
  // half in/out of the inbox).
  const r = await gFetch(gToken, `/threads/${encodeURIComponent(threadId)}/modify`, "POST", { addLabelIds, removeLabelIds });
  if (!r.ok) throw new Error(`Thread modify failed (${r.status})`);
}

async function processDueSnoozes(serviceKey) {
  const users = await listGmailUsers(serviceKey);
  for (const { userId, tokens } of users) {
    try {
      const snoozes = await loadSnoozes(serviceKey, userId);
      const now = Date.now();
      const due = snoozes.filter((s) => new Date(s.wakeAt).getTime() <= now);
      if (!due.length) continue;
      const { token: gToken } = await getValidAccessToken(tokens, serviceKey, userId);
      if (!gToken) continue;
      const labelId = await findOrCreateSnoozedLabel(gToken);
      const remaining = [...snoozes];
      for (const s of due) {
        try {
          await modifyWholeThread(gToken, s.threadId, ["INBOX", "UNREAD"], labelId ? [labelId] : []);
          const i = remaining.findIndex((x) => x.threadId === s.threadId && x.wakeAt === s.wakeAt);
          if (i !== -1) remaining.splice(i, 1);
          console.log(`[snooze] woke thread ${s.threadId} for ${tokens.email}`);
        } catch (e) {
          // Leave the record in place: the next run retries the wake.
          console.error(`[snooze] wake failed for ${s.threadId}: ${e.message}`);
        }
      }
      if (remaining.length !== snoozes.length) await saveSnoozes(serviceKey, userId, remaining);
    } catch (e) {
      console.error(`[snooze] ${tokens?.email || userId}: ${e.message}`);
    }
  }
}

// ─── Watch (Pub/Sub push subscription) ───────────────────────────────────────

async function armGmailWatch(gToken, topicName) {
  const r = await gFetch(gToken, "/watch", "POST", {
    topicName,
    labelIds: ["INBOX"],
    labelFilterBehavior: "INCLUDE", // current param name; labelFilterAction is the deprecated spelling
    labelFilterAction: "include"
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error?.message || `Gmail watch failed (${r.status})`);
  return data; // { historyId, expiration }
}

module.exports = {
  SUPABASE_URL,
  GMAIL_BASE,
  loadUserGmailTokens,
  saveUserGmailTokens,
  deleteUserGmailTokens,
  listGmailUsers,
  getUserId,
  getValidAccessToken,
  gFetch,
  gBatchGet,
  isRateLimited,
  // Tests only: replace the retry wait so they don't sleep.
  _setSleepForTests: (fn) => { sleep = fn; },
  headersMap,
  extractBody,
  decodeB64,
  htmlToText,
  cleanSnippet,
  loadMailSuggestions,
  saveMailSuggestions,
  triageEmail,
  inboxTriageEnabled,
  fetchHistoryDelta,
  runInboxSweep,
  armGmailWatch,
  loadAppConfig,
  loadSnoozes,
  saveSnoozes,
  findOrCreateSnoozedLabel,
  modifyWholeThread,
  processDueSnoozes,
  RECEIPT_HINT_RE,
  loadReceiptContext,
  extractReceipt,
  parseReceiptReply
};
