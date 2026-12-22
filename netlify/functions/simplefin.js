// SimpleFIN Bridge integration — read-only bank balances & transactions.
//
// Security model (do not weaken):
// - The SimpleFIN access URL (credentials embedded) lives ONLY in the
//   tableplan_states row `simplefin_<groupId>`. Row ids without a ":" can
//   never match the RLS policies (they split on ":" and compare group/user
//   ids), so no client — not even a signed-in household member — can read
//   it via PostgREST. Only this function's service key reaches it.
// - The access URL is never returned to the client, never logged, and never
//   included in error messages. Clients get derived data only.
// - The token is read-only by protocol: it can list balances/transactions,
//   nothing else. Revocable any time at beta-bridge.simplefin.org.
const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";
const { userGroupQuery } = require("./_group-lookup.js");
const { authUserFetch } = require("./_auth-user.js");
const { ingestFeed, remapAccount, bridgeErrorsForDisplay, SIMPLEFIN_PULL_DAYS } = require("./_finance-ingest.js");
const { loadFinanceCategories } = require("./_finance-categories.js");
const { personalScopeId, loadAccountViews, splitAccounts, accountsForMember, ownsAny } = require("./_finance-split.js");
const { moveFinanceAccounts, claimRelinkedAccount } = require("./_finance-move.js");
const { receiptPrompt, modelText, receiptFromModel, receiptFingerprint, saveImportedReceipt } = require("./_receipt-extract.js");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return cors(json(200, {}));
  if (event.httpMethod !== "POST") return cors(json(405, { error: "Method not allowed" }));

  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!serviceKey) return cors(json(503, { error: "Not configured." }));

  const authHeader = event.headers.authorization || event.headers.Authorization || "";
  const accessToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken) return cors(json(401, { error: "Not authenticated." }));
  const userId = await getUserId(accessToken, serviceKey);
  if (!userId) return cors(json(401, { error: "Invalid session." }));
  const groupId = await getGroupId(serviceKey, userId);
  if (!groupId) return cors(json(403, { error: "No household group." }));

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return cors(json(400, { error: "Invalid JSON" })); }
  const action = body.action;

  try {
    if (action === "status") {
      const row = await loadSecretRow(serviceKey, groupId);
      // `moves`: this server can move accounts between Household and Personal
      // (action moveAccounts), so the app shows that screen only once it's deployed.
      return cors(json(200, { connected: Boolean(row?.state?.accessUrl), connectedAt: row?.state?.connectedAt || null, moves: true }));
    }

    if (action === "setup") {
      // One-time claim: the pasted setup token is a base64 claim URL; POSTing
      // to it returns the access URL and invalidates the token.
      const setupToken = String(body.setupToken || "").trim();
      if (!setupToken) return cors(json(400, { error: "setupToken required" }));
      let claimUrl;
      try {
        claimUrl = Buffer.from(setupToken, "base64").toString("utf8").trim();
      } catch { return cors(json(400, { error: "Setup token is not valid base64." })); }
      if (!/^https:\/\/[^\s]+$/i.test(claimUrl)) return cors(json(400, { error: "Setup token did not decode to an HTTPS URL." }));
      // Pin to the official bridge: keeps this endpoint from being used to
      // make the server call arbitrary URLs (SSRF), and guarantees the
      // stored access URL points at SimpleFIN and nothing else.
      let claimHost;
      try { claimHost = new URL(claimUrl).hostname; } catch { return cors(json(400, { error: "Setup token URL is malformed." })); }
      if (claimHost !== "simplefin.org" && !claimHost.endsWith(".simplefin.org")) {
        return cors(json(400, { error: "Setup token must come from simplefin.org." }));
      }
      const claim = await fetch(claimUrl, { method: "POST" });
      if (!claim.ok) return cors(json(502, { error: `Claim failed (${claim.status}) — setup tokens are single-use; generate a fresh one.` }));
      const accessUrl = (await claim.text()).trim();
      if (!/^https:\/\//i.test(accessUrl)) return cors(json(502, { error: "Bridge returned an unexpected claim response." }));
      await saveSecretRow(serviceKey, groupId, { accessUrl, connectedAt: new Date().toISOString(), connectedBy: userId });
      return cors(json(200, { ok: true }));
    }

    if (action === "disconnect") {
      await saveSecretRow(serviceKey, groupId, {});
      return cors(json(200, { ok: true }));
    }

    if (action === "history") {
      // Daily balance snapshots recorded by the briefing job (finhist_ row is
      // service-only; this is the sole client-facing read path). A member with
      // personal accounts also gets their own history (FINANCE_SPLIT_DESIGN.md).
      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.${encodeURIComponent(`finhist_${groupId}`)}&select=state`,
        { headers: svc(serviceKey), cache: "no-store" }
      );
      if (!res.ok) return cors(json(502, { error: "History load failed." }));
      const rows = await res.json();
      const out = { days: rows[0]?.state?.days || {} };
      const views = await loadAccountViews({ serviceKey, groupId });
      if (views.ok && ownsAny(views.map, userId)) {
        const mine = await loadRawCache(serviceKey, `finhist_${personalScopeId(userId)}`);
        out.personalDays = mine?.days || {};
      }
      return cors(json(200, out));
    }

    if (action === "scanReceipt") {
      // Photo of a paper receipt → itemized + categorized against the
      // household's budget → split portions. Same output shape as the
      // email-receipt extractor, so the split editor consumes both.
      const anthropicKey = (process.env.ANTHROPIC_API_KEY || "").trim();
      if (!anthropicKey) return cors(json(503, { error: "Scanning is not configured." }));
      // One receipt may span several photos (a long receipt) — `images` carries
      // them in order; `image` is the single-photo form the split editor uses.
      const rawImages = Array.isArray(body.images) ? body.images.slice(0, 4) : [body.image];
      const parts = rawImages.map((img) => String(img || "").match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/));
      if (!parts.length || parts.some((m) => !m)) return cors(json(400, { error: "image must be a base64 data URL." }));
      if (parts.reduce((n, m) => n + m[2].length, 0) > 6000000) return cors(json(413, { error: "Image too large." }));

      const categories = await loadFinanceCategories(serviceKey, groupId);
      if (!categories.length) return cors(json(409, { error: "No budget categories to assign." }));

      const ai = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_RECEIPT_SCAN_MODEL || "claude-haiku-4-5-20251001",
          max_tokens: 2000,
          temperature: 0,
          messages: [{
            role: "user",
            content: [
              { type: "text", text: receiptPrompt("photos", categories) },
              ...parts.map((m) => ({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } }))
            ]
          }]
        })
      });
      if (!ai.ok) return cors(json(502, { error: `Scan failed (${ai.status}).` }));
      const receipt = receiptFromModel(await modelText(ai), categories);
      return cors(json(200, { receipt }));
    }

    if (action === "importReceipt") {
      // Rendered page text from the browser extension (Target purchase
      // history, Amazon orders, …) → itemized + categorized → stored with
      // the email receipts so transaction matching picks it up.
      const anthropicKey = (process.env.ANTHROPIC_API_KEY || "").trim();
      if (!anthropicKey) return cors(json(503, { error: "Extraction is not configured." }));
      const text = String(body.text || "").slice(0, 20000);
      if (text.length < 40) return cors(json(400, { error: "No readable receipt text on this page." }));
      const categories = await loadFinanceCategories(serviceKey, groupId);
      if (!categories.length) return cors(json(409, { error: "No budget categories to assign." }));

      const ai = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_RECEIPT_SCAN_MODEL || "claude-haiku-4-5-20251001",
          max_tokens: 2000,
          temperature: 0,
          messages: [{ role: "user", content: [{ type: "text", text: `${receiptPrompt("web order/purchase-history pages", categories)}\n\nPAGE TEXT:\n${text}` }] }]
        })
      });
      if (!ai.ok) return cors(json(502, { error: `Extraction failed (${ai.status}).` }));
      const receipt = receiptFromModel(await modelText(ai), categories);
      if (!receipt) return cors(json(200, { receipt: null }));
      // Stable id from merchant+date+total so re-importing the same page
      // doesn't duplicate the receipt.
      receipt.id = `imp_${receiptFingerprint(receipt)}`;
      receipt.source = "extension";
      await saveImportedReceipt(serviceKey, groupId, receipt);
      return cors(json(200, { ok: true, receipt: { merchant: receipt.merchant, date: receipt.date, total: receipt.total, items: receipt.items.length } }));
    }

    if (action === "guessMerchants") {
      // A first guess for merchants the app has never seen (FINANCE_JOURNEY_AUDIT.md,
      // The owner 2026-11-23): bank text in, a budget category key (or null) out. Only
      // asked for merchants with no history and no built-in match; the app keeps
      // the answers, so each merchant is asked once. Nothing is filed from this:
      // it only pre-fills the review card.
      const anthropicKey = (process.env.ANTHROPIC_API_KEY || "").trim();
      if (!anthropicKey) return cors(json(200, { guesses: {} }));
      const merchants = (Array.isArray(body.merchants) ? body.merchants : []).slice(0, body.kind === "items" ? 40 : 20)
        .map((m) => ({ key: String(m?.key || "").slice(0, 80), text: String(m?.text || "").slice(0, 120) }))
        .filter((m) => m.key && m.text);
      if (!merchants.length) return cors(json(200, { guesses: {} }));
      const categories = await loadFinanceCategories(serviceKey, groupId);
      if (!categories.length) return cors(json(200, { guesses: {} }));
      // kind "items": item names from store receipts (owner, 2026-12-01) — food,
      // drinks, household goods — asked the same way, one category each.
      const items = body.kind === "items";
      const prompt = [
        items
          ? "Each line below is an item name as printed on a store receipt (often abbreviated) from a US household (Minneapolis)."
          : "Each line below is a card or bank charge's description from a US household's statement (Minneapolis).",
        items
          ? "Pick the budget category key the item most likely belongs to (food to eat at home, alcohol, household supplies, personal care, clothing…), or null when you can't tell what it is."
          : "Pick the budget category key it most likely belongs to, or null when you can't tell (a person's name, a generic payment, an unknown business).",
        'Reply with JSON only: {"<id>": "<category key>" or null, ...}',
        "",
        "Categories:",
        categories.map((c) => `${c.key} = ${c.name}`).join("\n"),
        "",
        items ? "Items:" : "Charges:",
        merchants.map((m, i) => `${i + 1}. ${m.text}`).join("\n"),
        "",
        items ? "Use the item numbers as ids." : "Use the charge numbers as ids.",
      ].join("\n");
      const ai = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_RECEIPT_SCAN_MODEL || "claude-haiku-4-5-20251001",
          max_tokens: items ? 1400 : 800,
          temperature: 0,
          messages: [{ role: "user", content: [{ type: "text", text: prompt }] }]
        })
      });
      if (!ai.ok) return cors(json(200, { guesses: {} }));
      const valid = new Set(categories.map((c) => c.key));
      let parsed = {};
      try { parsed = JSON.parse((String(await modelText(ai)).match(/\{[\s\S]*\}/) || ["{}"])[0]) || {}; } catch { parsed = {}; }
      const guesses = {};
      merchants.forEach((m, i) => {
        const k = parsed[String(i + 1)];
        guesses[m.key] = typeof k === "string" && valid.has(k) ? k : null;
      });
      return cors(json(200, { guesses }));
    }

    if (action === "receipts") {
      // Email receipts extracted by the mail sweep (finreceipts_ is a
      // service-only row; this is the sole client-facing read path).
      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.${encodeURIComponent(`finreceipts_${groupId}`)}&select=state`,
        { headers: svc(serviceKey), cache: "no-store" }
      );
      if (!res.ok) return cors(json(502, { error: "Receipts load failed." }));
      const rows = await res.json();
      return cors(json(200, { receipts: rows[0]?.state?.receipts || [] }));
    }

    if (action === "accounts") {
      // SimpleFIN's own guidance: data refreshes once a day; they expect at
      // most ~24 requests/day per token, and it emails on every access from a
      // new IP (Netlify egress IPs rotate, so each real bridge call risks
      // one). The daily-briefing cron makes ONE bridge call/day and pre-warms
      // this same finaccts_ cache, so the passive TTL is set just OVER 24h:
      // interactive phone loads then always find a fresh-enough cache and
      // never hit the bridge themselves. Only the manual Refresh button forces
      // a real fetch, floored at 4h. Net effect: ~1 predictable bridge call a
      // day (the cron) instead of one on nearly every phone visit.
      const ACCOUNTS_CACHE_TTL_MS = 25 * 3600 * 1000;
      const ACCOUNTS_MIN_INTERVAL_MS = 4 * 3600 * 1000;
      const cacheId = `finaccts_${groupId}`;
      // Personal accounts (FINANCE_SPLIT_DESIGN.md): which bank accounts belong
      // to one member only. Fail closed — if the assignments can't be read, serve
      // and save nothing rather than risk a personal account reaching others.
      const views = await loadAccountViews({ serviceKey, groupId });
      if (!views.ok) return cors(json(503, { error: "Couldn't load your accounts right now — try again in a moment." }));
      const personalCacheId = `finaccts_${personalScopeId(userId)}`;
      const mineCache = ownsAny(views.map, userId) ? await loadRawCache(serviceKey, personalCacheId) : null;
      const serve = (cache, cached) => cors(json(200, {
        accounts: accountsForMember({ householdAccounts: cache?.accounts, personalAccounts: mineCache?.accounts, views: views.map, userId }),
        errors: bridgeErrorsForDisplay(cache?.errors), cached, fetchedAt: cache?.fetchedAt || null,
      }));
      const cache = await loadRawCache(serviceKey, cacheId);
      const lastFetchedAt = cache?.fetchedAt ? new Date(cache.fetchedAt).getTime() : 0;
      const age = Date.now() - lastFetchedAt;
      // cacheOnly: return whatever's cached and NEVER touch the bridge. Local dev
      // calls this so it can show real (cron-warmed) balances without a bridge
      // fetch leaving from the home IP and burning the bank's request budget.
      if (body.cacheOnly) {
        if (cache) return serve(cache, true);
        return cors(json(200, { accounts: [], errors: ["No cached bank data yet — open the app in production once to warm the cache."], cached: true, fetchedAt: null }));
      }
      const wantsFresh = !cache || age >= ACCOUNTS_CACHE_TTL_MS || (body.force && age >= ACCOUNTS_MIN_INTERVAL_MS);
      if (!wantsFresh) return serve(cache, true);

      const row = await loadSecretRow(serviceKey, groupId);
      const accessUrl = row?.state?.accessUrl;
      if (!accessUrl) return cors(json(409, { error: "SimpleFIN is not connected yet." }));
      // Capped at SimpleFIN's recommended window (the client asks for 45); the
      // 90-day backfill only ever runs from the daily cron.
      const days = Math.min(Math.max(Number(body.days) || 30, 1), SIMPLEFIN_PULL_DAYS);
      const start = Math.floor(Date.now() / 1000) - days * 86400;
      // SimpleFIN access URLs embed basic-auth credentials; Node's fetch
      // rejects such URLs, so split them into an Authorization header.
      const { url: bridgeUrl, auth } = splitAccessUrl(accessUrl);
      const res = await fetch(`${bridgeUrl}/accounts?start-date=${start}`, {
        headers: { accept: "application/json", ...(auth ? { authorization: `Basic ${auth}` } : {}) }
      });
      if (!res.ok) {
        // Bridge hiccup: serve stale cache rather than a hard error if we have one.
        if (cache) return serve(cache, true);
        return cors(json(502, { error: `Bridge fetch failed (${res.status}).` }));
      }
      const data = await res.json().catch(() => null);
      if (!data || !Array.isArray(data.accounts)) return cors(json(502, { error: "Bridge returned an unexpected payload." }));
      // Derived data only — normalize and drop anything we don't display.
      const accounts = data.accounts.map((a) => ({
        id: String(a.id || ""),
        org: a.org?.name || a.org?.domain || "",
        name: a.name || "",
        currency: a.currency || "USD",
        balance: numOrNull(a.balance),
        available: numOrNull(a["available-balance"]),
        balanceDate: a["balance-date"] ? new Date(a["balance-date"] * 1000).toISOString() : null,
        transactions: (a.transactions || []).map((t) => ({
          id: String(t.id || ""),
          posted: t.posted ? new Date(t.posted * 1000).toISOString() : null,
          amount: numOrNull(t.amount),
          description: String(t.description || "").slice(0, 200),
          pending: Boolean(t.pending)
        }))
      }));
      const errors = bridgeErrorsForDisplay(data.errors);
      const fetchedAt = new Date().toISOString();
      // Household accounts to the household's cache and store; each personal
      // account only to its owner's (FINANCE_SPLIT_DESIGN.md §2.1).
      const { household, byOwner } = splitAccounts(accounts, views.map);
      await saveRawCache(serviceKey, cacheId, { accounts: household, errors, fetchedAt });
      for (const [owner, own] of Object.entries(byOwner)) {
        await saveRawCache(serviceKey, `finaccts_${personalScopeId(owner)}`, { accounts: own, errors, fetchedAt });
      }
      // Durable transaction store (FINANCE_TRANSACTIONS_DESIGN.md §3): keep every
      // real bridge pull. Additive + failure-isolated — never fails this response.
      // (The one-time 90-day backfill happens in the daily cron, not here.)
      try { await ingestFeed({ serviceKey, groupId, accounts: household }); }
      catch (e) { console.error("[fin-ingest] failed", e.message || "error"); }
      for (const [owner, own] of Object.entries(byOwner)) {
        try { await ingestFeed({ serviceKey, groupId: personalScopeId(owner), accounts: own }); }
        catch (e) { console.error("[fin-ingest] personal failed", e.message || "error"); }
      }
      return cors(json(200, {
        accounts: accountsForMember({ householdAccounts: household, personalAccounts: byOwner[userId], views: views.map, userId }),
        errors, cached: false, fetchedAt,
      }));
    }

    if (action === "remapAccount") {
      // Merge an old account (left over from a SimpleFIN relink) into the account
      // that replaced it — FINANCE_TRANSACTIONS_DESIGN.md §12. "Live" accounts come
      // from the finaccts_ cache, so this never calls the bridge.
      // Personal accounts (FINANCE_SPLIT_DESIGN.md §5, §8.5): after a relink the
      // new account id isn't assigned yet, so its rows sit in the household store.
      // The owner's merge first claims the new id (assignment, store rows, cache —
      // claimRelinkedAccount), then merges in their personal scope.
      const views = await loadAccountViews({ serviceKey, groupId });
      if (!views.ok) return cors(json(503, { error: "Couldn't load your accounts right now — try again in a moment." }));
      const oldOwner = views.map.get(String(body.oldAccountId || "")) || null;
      const newOwner = views.map.get(String(body.newAccountId || "")) || null;
      let scope = groupId;
      if (oldOwner || newOwner) {
        if (!oldOwner || (newOwner && newOwner !== oldOwner)) return cors(json(409, { error: "These two accounts belong to different people's finances." }));
        if (oldOwner !== userId) return cors(json(403, { error: "Only the account's owner can merge it." }));
        if (!newOwner) await claimRelinkedAccount({ serviceKey, groupId, ownerId: userId, linkedId: body.newAccountId });
        scope = personalScopeId(userId);
      }
      const cache = await loadRawCache(serviceKey, `finaccts_${scope}`);
      const liveAccountIds = (cache?.accounts || []).map((a) => String(a?.id || "")).filter(Boolean);
      if (!liveAccountIds.length) return cors(json(409, { error: "No bank data yet — refresh first." }));
      const result = await remapAccount({ serviceKey, groupId: scope, oldAccountId: body.oldAccountId, newAccountId: body.newAccountId, liveAccountIds });
      if (result.error) return cors(json(400, { error: result.error }));
      return cors(json(200, result));
    }

    if (action === "moveAccounts") {
      // Move accounts between the household's finance and the caller's own
      // (FINANCE_SPLIT_DESIGN.md §8). A dry run unless `confirm` is true, and a
      // real move only once the database guard is applied and the switch is on
      // (migrations/2026-11-11-finance-move-guard.sql → FINANCE_MOVE_ENABLED=1):
      // without the guard the database would put the moved labels straight back.
      const confirm = body.confirm === true;
      if (confirm && (process.env.FINANCE_MOVE_ENABLED || "").trim() !== "1") {
        return cors(json(409, { error: "Moving accounts isn't switched on yet." }));
      }
      const result = await moveFinanceAccounts({ serviceKey, groupId, userId, direction: body.direction, accountIds: body.accountIds, dryRun: !confirm });
      if (result.error) return cors(json(result.status || 400, { error: result.error, problems: result.problems || [] }));
      return cors(json(200, result));
    }

    return cors(json(400, { error: `Unknown action: ${action}` }));
  } catch (e) {
    // Never echo internals — the access URL must not leak through messages.
    console.error("[simplefin]", action, e.name || "error");
    return cors(json(500, { error: "SimpleFIN request failed." }));
  }
};

function numOrNull(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function splitAccessUrl(accessUrl) {
  try {
    const u = new URL(accessUrl);
    const auth = (u.username || u.password)
      ? Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")
      : null;
    u.username = "";
    u.password = "";
    return { url: u.toString().replace(/\/+$/, ""), auth };
  } catch {
    return { url: accessUrl, auth: null };
  }
}

// Plain overwrite cache (unlike the receipts row, losing a race here just
// means one fetch's result doesn't get cached — harmless) for accounts+
// transactions, keyed off the same colon-less service-only convention.
async function loadRawCache(serviceKey, id) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.${encodeURIComponent(id)}&select=state`, { headers: svc(serviceKey), cache: "no-store" });
  if (!res.ok) return null;
  const rows = await res.json();
  return rows[0]?.state || null;
}

async function saveRawCache(serviceKey, id, state) {
  // fetch() only rejects on network failure, never on a 4xx/5xx response —
  // if this write silently fails (RLS, bad payload, whatever), the cache
  // never actually persists, and every subsequent "accounts" call sees no
  // cache and re-hits the real bridge, defeating the entire rate-limit
  // guard below without any visible symptom. Log loudly so a bridge-side
  // rate warning is diagnosable from Netlify function logs, but still don't
  // fail the request over a cache-write hiccup.
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?on_conflict=id`, {
      method: "POST",
      headers: { ...svc(serviceKey), "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ id, state, updated_at: new Date().toISOString() })
    });
    if (!res.ok) console.error("[simplefin] cache write failed", id, res.status, await res.text().catch(() => ""));
  } catch (e) {
    console.error("[simplefin] cache write threw", id, e.name || e.message || "error");
  }
}

function secretRowId(groupId) {
  // No ":" — structurally unreadable through the client RLS policies.
  return `simplefin_${groupId}`;
}

async function loadSecretRow(serviceKey, groupId) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.${encodeURIComponent(secretRowId(groupId))}&select=state`,
    { headers: svc(serviceKey), cache: "no-store" }
  );
  if (!res.ok) throw new Error(`secret load ${res.status}`);
  const rows = await res.json();
  return rows[0] || null;
}

async function saveSecretRow(serviceKey, groupId, state) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?on_conflict=id`, {
    method: "POST",
    headers: { ...svc(serviceKey), "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ id: secretRowId(groupId), state, updated_at: new Date().toISOString() })
  });
  if (!res.ok) throw new Error(`secret save ${res.status}`);
}

function svc(serviceKey) {
  return { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, accept: "application/json", "x-live-writer": "2" };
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

async function getGroupId(serviceKey, userId) {
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/${userGroupQuery(userId)}`,
      { headers: svc(serviceKey) }
    );
    if (!res.ok) return null;
    const rows = await res.json();
    return rows[0]?.group_id || null;
  } catch { return null; }
}

function json(statusCode, body) {
  return { statusCode, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(body) };
}

function cors(response) {
  return { ...response, headers: { ...(response.headers || {}), "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization" } };
}
