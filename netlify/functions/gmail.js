const { scanBookingFromEmailText } = require("../../booking-scan");
const { interpretTravelThread } = require("../../travel-interpret");
const {
  loadUserGmailTokens, saveUserGmailTokens, deleteUserGmailTokens,
  getUserId, getValidAccessToken, gFetch, gBatchGet, headersMap, extractBody,
  htmlToText, cleanSnippet, loadMailSuggestions, saveMailSuggestions, runInboxSweep,
  loadSnoozes, saveSnoozes, findOrCreateSnoozedLabel, modifyWholeThread, loadAppConfig,
  loadReceiptContext, extractReceipt
} = require("./_gmail-shared");
const { loadMailAiRow, dismissPendingRecipe } = require("./_recipe-digest");
const NewsLinks = require("./_news-links");
const NewsStore = require("./_news-store");
const { saveArticleToMediaSection } = require("./_news-articles");
const TaxInbox = require("./_tax-inbox.js");
const Unsub = require("./_mail-unsubscribe.js");

// Domains that send travel booking confirmations, used by listBookingEmails
const TRAVEL_SENDERS = [
  // Lodging
  "airbnb.com", "booking.com", "hotels.com", "expedia.com", "vrbo.com", "agoda.com",
  "priceline.com", "hostelworld.com", "marriott.com", "hilton.com", "hyatt.com", "ihg.com",
  // Airlines
  "delta.com", "united.com", "aa.com", "southwest.com", "jetblue.com", "alaskaair.com",
  "spirit.com", "flyfrontier.com", "hawaiianair.com", "britishairways.com", "lufthansa.com",
  "airfrance.com", "klm.com", "aerlingus.com", "ryanair.com", "easyjet.com",
  // Rental cars
  "hertz.com", "enterprise.com", "avis.com", "budget.com", "nationalcar.com", "alamo.com",
  "thrifty.com", "dollar.com", "turo.com", "sixt.com",
  // Rail / other
  "amtrak.com", "trainline.com"
];

function buildBookingSearchQuery(monthsBack) {
  const fromQ = TRAVEL_SENDERS.map((d) => `from:${d}`).join(" OR ");
  return `(${fromQ}) (confirmation OR confirmed OR reservation OR itinerary OR "e-ticket" OR booking) newer_than:${monthsBack}m`;
}

// Constant-time compare (the service key is a credential).
function sameSecret(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && require("node:crypto").timingSafeEqual(x, y);
}

// The Edge Functions' copy of the service key may be a different format from this
// one (legacy JWT vs secret key): ask Supabase — only a service key may list users.
async function isServiceKey(token) {
  if (!/^[A-Za-z0-9._-]{20,}$/.test(String(token))) return false;
  try {
    const base = require("./_gmail-shared").SUPABASE_URL;
    const res = await fetch(`${base}/auth/v1/admin/users?per_page=1`, { headers: { apikey: token, authorization: `Bearer ${token}` } });
    return res.ok;
  } catch { return false; }
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const authHeader = event.headers.authorization || event.headers.Authorization || "";
  const accessToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken) return json(401, { error: "Not authenticated." });

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Invalid JSON" }); }
  const { action } = body;

  // Liv's standing jobs (AI_ASSISTANT_DESIGN.md step 3; the owner, 2026-12-06): liv-mcp
  // runs a job as its owner with the service key and x-liv-user, and may only READ —
  // search ("list") and open a conversation without marking it read ("get" + peek).
  // Only while that household's Mail switch is on (liv-mcp checks it first).
  const livUser = String(event.headers["x-liv-user"] || event.headers["X-Liv-User"] || "");
  const asLiv = Boolean(livUser && serviceKey && (sameSecret(accessToken, serviceKey) || await isServiceKey(accessToken)));
  if (asLiv && !(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(livUser) && (action === "list" || (action === "get" && body.peek === true)))) {
    return json(403, { error: "Liv's jobs can only search and read Mail." });
  }
  const userId = asLiv ? livUser : await getUserId(accessToken, serviceKey);
  if (!userId) return json(401, { error: "Invalid session." });

  if (action === "status") {
    const tokens = await loadUserGmailTokens(serviceKey, userId);
    return json(200, { connected: Boolean(tokens?.refreshToken), email: tokens?.email || null });
  }

  if (action === "disconnect") {
    await deleteUserGmailTokens(serviceKey, userId);
    return json(200, { ok: true });
  }

  if (action === "suggestions") {
    const data = await loadMailSuggestions(serviceKey, userId);
    return json(200, { suggestions: data.suggestions });
  }

  if (action === "resolveSuggestion") {
    const { suggestionId, status } = body;
    if (!suggestionId || !["approved", "dismissed"].includes(status)) {
      return json(400, { error: "suggestionId and status (approved|dismissed) required" });
    }
    const data = await loadMailSuggestions(serviceKey, userId);
    const s = data.suggestions.find((x) => x.id === suggestionId);
    if (s) {
      s.status = status;
      s.resolvedAt = new Date().toISOString();
      await saveMailSuggestions(serviceKey, userId, data);
    }
    return json(200, { ok: true });
  }

  // Recipes collected by the recipe-digest Mail AI features (NYT Cooking,
  // Bon Appétit) — the Meal Plan page's notification bell reads this list
  // directly instead of waiting for a digest email.
  // Tax forms the sweep noted (TAX_DESIGN.md §2 #4); the app files them, then drops them.
  if (action === "taxInbox") {
    return json(200, { items: await TaxInbox.listTaxItems(serviceKey, userId) });
  }
  if (action === "taxInboxDone") {
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 100) : [];
    return json(200, { items: await TaxInbox.removeTaxItems(serviceKey, userId, ids) });
  }

  if (action === "pendingRecipes") {
    const row = await loadMailAiRow(serviceKey, userId);
    return json(200, { recipes: row.recipesPending || [] });
  }

  if (action === "dismissRecipe") {
    const { url } = body;
    if (!url) return json(400, { error: "url required" });
    const recipes = await dismissPendingRecipe(serviceKey, userId, url);
    return json(200, { ok: true, recipes });
  }

  // ── News (NEWS_PAGE_DESIGN.md §10 — the news_articles table, via _news-store) ──
  const VIEW_KINDS = ["front", "foryou", "section", "paper", "sent"];
  const NewsRank = require("./_news-rank");
  const saveToMedia = (record) => saveArticleToMediaSection(serviceKey, userId, record);

  // One page of a view + the sidebar counts + which papers the owner is signed in to.
  // body: { view: { kind, key }, before?: ISO cursor, q?: title search, limit? }
  if (action === "newsFeed") {
    const v = body.view && typeof body.view === "object" ? body.view : {};
    const view = { kind: VIEW_KINDS.includes(v.kind) ? v.kind : "front", key: typeof v.key === "string" ? v.key.slice(0, 40) : undefined };
    const before = NewsStore.parseCursor(body.before) ? body.before : undefined;
    const q = typeof body.q === "string" ? body.q : "";
    // Counts and sign-ins only feed the sidebar: skip them when paging further or
    // searching (search re-runs per keystroke pause).
    const light = !!before || !!NewsStore.searchTerm(q);
    // For you (NEWS_RANKING_DESIGN.md) once its migration is in: the view itself,
    // the Athletic favourite-team filter on the other views, and `teamsSig` so the
    // app knows whether to send its Scores favourites.
    const forYou = await NewsStore.forYouReady(serviceKey).catch(() => false);
    if (view.kind === "foryou" && !forYou) view.kind = "front";
    // The blended Front page (NEWS_FRONT_PAGE_DESIGN.md §12): builds that ask for
    // it get Top stories + For you in one list; paging and search stay newest first.
    const blend = forYou && body.blend === true && view.kind === "front" && !before && !NewsStore.searchTerm(q);
    const wantsWeights = forYou && (view.kind === "foryou" || blend) && !q;
    const interest = forYou ? await NewsStore.loadInterest(serviceKey, userId, { cols: wantsWeights ? "all" : "teams" }).catch(() => null) : null;
    // Opening the Front page (or the app: its dock ticker asks for the Front page)
    // checks the papers' top feeds if nothing has in the last ten minutes, so a
    // breaking story isn't an hour late (NEWS_FRONT_PAGE_DESIGN.md §10). Bounded,
    // and never the reason a page fails.
    if (view.kind === "front" && !light) {
      await Promise.race([
        require("./_news-feeds").runOpenCheck(serviceKey).catch((e) => { console.warn("[news] open check:", e.message); }),
        new Promise((resolve) => setTimeout(resolve, 3500))
      ]);
    }
    const plainPage = () => NewsStore.loadFeedPage(serviceKey, userId, { view: view.kind === "foryou" ? { kind: "front" } : view, before, q, limit: body.limit, athleticTagged: forYou });
    const pageP = blend && interest
      // A failed blend falls back to the plain Front page, never an error.
      ? NewsStore.loadBlendedFront(serviceKey, userId, interest, { limit: body.limit }).catch((e) => { console.warn("[news] blend:", e.message); return plainPage(); })
      : wantsWeights && interest
      ? NewsStore.loadForYou(serviceKey, userId, interest)
      : NewsStore.loadFeedPage(serviceKey, userId, { view: view.kind === "foryou" ? { kind: "front" } : view, before, q, limit: body.limit, athleticTagged: forYou });
    const [page, counts, signIns] = await Promise.all([
      pageP,
      light ? Promise.resolve(null) : NewsStore.loadCounts(serviceKey, userId),
      light ? Promise.resolve(null) : NewsLinks.loadNewsSignIns(serviceKey, userId).catch(() => ({}))
    ]);
    return json(200, { ...page, counts, signIns, ...(forYou ? { forYou: true, teamsSig: interest?.teamsSig ?? "" } : {}) });
  }

  // Batched read / unread / send / hide. Send saves to Media → Publications first.
  // Returns the fresh counts (one small RPC) so the sidebar stays right.
  if (action === "updateNews") {
    const decisions = Array.isArray(body.decisions) ? body.decisions.slice(0, 500) : [];
    // listen / more / less / mute come from For you builds; older builds send only the first four.
    const DECISIONS = ["read", "unread", "send", "unsend", "hide", "listen", "more", "less", "mute", "skip"];
    if (!decisions.length || decisions.some((d) => !d?.id || !DECISIONS.includes(d.decision))) {
      return json(400, { error: `decisions: [{ id, decision: ${DECISIONS.join("|")} }] required` });
    }
    const learn = await NewsStore.forYouReady(serviceKey).catch(() => false);
    const { learned } = await NewsStore.applyDecisions(serviceKey, userId, decisions, { saveToMedia, learn });
    return json(200, { ok: true, counts: await NewsStore.loadCounts(serviceKey, userId), ...(learned?.length ? { learned } : {}) });
  }

  // When were these stories read? body: { ids: [story id] } (≤ 50) → { readAt: { id: ISO } }.
  // Behind "you read this on …" when an article is added again (owner, 2026-12-13).
  if (action === "newsReadAt") {
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 50) : [];
    return json(200, { readAt: await NewsStore.loadReadDates(serviceKey, userId, ids) });
  }

  // "What News has learned" (NEWS_RANKING_DESIGN.md step 2): the person's
  // strongest likes / dislikes and mutes, named. Read only when the screen opens.
  if (action === "newsInterest") {
    if (!(await NewsStore.forYouReady(serviceKey).catch(() => false))) return json(200, { ok: false, reason: "not-ready" });
    const interest = await NewsStore.loadInterest(serviceKey, userId);
    return json(200, { ok: true, ...NewsRank.learnedSummary(interest) });
  }
  // Edits from that screen. body: { forget?: [feature], unmute?: [feature], reset?: true }
  if (action === "newsInterestEdit") {
    if (!(await NewsStore.forYouReady(serviceKey).catch(() => false))) return json(200, { ok: false, reason: "not-ready" });
    const list = (v) => (Array.isArray(v) ? v.filter((f) => typeof f === "string" && f.length <= 80).slice(0, 50) : []);
    const interest = await NewsStore.loadInterest(serviceKey, userId);
    const next = NewsRank.editInterest(interest, { forget: list(body.forget), unmute: list(body.unmute), reset: body.reset === true });
    await NewsStore.saveInterest(serviceKey, userId, next);
    return json(200, { ok: true, ...NewsRank.learnedSummary({ ...interest, ...next }) });
  }

  // The app's Scores favourites, sent when they differ from the stored teamsSig
  // (so the hourly job can follow those teams on The Athletic without reading
  // synced state). body: { teams: [{ key, scope, name, short, league }] }
  if (action === "newsTeams") {
    if (!(await NewsStore.forYouReady(serviceKey).catch(() => false))) return json(200, { ok: false, reason: "not-ready" });
    const teams = NewsRank.cleanTeams(body.teams);
    await NewsStore.saveInterest(serviceKey, userId, { teams });
    return json(200, { ok: true, teamsSig: NewsRank.teamsSignature(teams) });
  }

  // The old Media bell deck (installed builds that predate the News page): the
  // newest stories not yet sent; accept = Send to Media, dismiss = Hide — the same
  // meaning the News page gives them.
  if (action === "pendingNews") {
    const { articles } = await NewsStore.loadFeedPage(serviceKey, userId, { view: { kind: "front" }, limit: 100 });
    return json(200, { articles: articles.filter((c) => !c.sentAt) });
  }
  if (action === "resolveNews") {
    const decisions = Array.isArray(body.decisions) ? body.decisions.slice(0, 300) : [];
    if (!decisions.length || decisions.some((d) => !d?.id || !["accept", "dismiss"].includes(d.decision))) {
      return json(400, { error: "decisions: [{ id, decision: accept|dismiss }] required" });
    }
    await NewsStore.applyDecisions(serviceKey, userId,
      decisions.map((d) => ({ id: d.id, decision: d.decision === "accept" ? "send" : "hide" })), { saveToMedia });
    const { articles } = await NewsStore.loadFeedPage(serviceKey, userId, { view: { kind: "front" }, limit: 100 });
    return json(200, { ok: true, articles: articles.filter((c) => !c.sentAt) });
  }

  // Check each paper's sign-in against its subscriber page. The client sends
  // its own saved cookies (state.articleSync), so the large media row is never
  // read here. Called when a sign-in is saved (or made / removed in the iPhone
  // app) and when News opens on a stale (>24 h) status — never on a timer.
  if (action === "verifyNewsSignIns") {
    const cookies = body.cookies && typeof body.cookies === "object" ? body.cookies : {};
    const prev = await NewsLinks.loadNewsSignIns(serviceKey, userId).catch(() => ({}));
    // The iPhone app also reports what it found for its own in-app sign-ins
    // (a status per paper, never a cookie) — verifySignIns validates the values.
    const deviceStatus = body.deviceStatus && typeof body.deviceStatus === "object" ? body.deviceStatus : undefined;
    const signIns = await NewsLinks.verifySignIns(prev, {
      nytCookie: String(cookies.nytCookie || ""),
      economistCookie: String(cookies.economistCookie || ""),
      stribCookie: String(cookies.stribCookie || "")
    }, { deviceStatus });
    // The app's sign-in sheet steps for the paper just signed in to (diagnostics).
    const trail = NewsLinks.cleanSignInTrail(body.deviceTrail);
    await NewsLinks.saveNewsSignIns(serviceKey, userId, signIns, { trail });
    return json(200, { ok: true, signIns });
  }

  // Wake-time metadata for the client's Snoozed folder (the threads themselves
  // carry the "Snoozed" Gmail label; this adds the "until when" per thread).
  if (action === "listSnoozes") {
    return json(200, { snoozes: await loadSnoozes(serviceKey, userId) });
  }

  const tokens = await loadUserGmailTokens(serviceKey, userId);
  if (!tokens?.refreshToken) return json(400, { error: "Gmail not connected." });

  const { token: gToken, invalidGrant } = await getValidAccessToken(tokens, serviceKey, userId);
  if (invalidGrant) return json(401, { error: "Gmail connection expired — please reconnect." });
  if (!gToken) return json(503, { error: "Could not get Gmail access token." });

  if (action === "list") {
    const { labelIds = ["INBOX"], maxResults = 15, pageToken, q } = body;
    const params = new URLSearchParams({ maxResults: String(maxResults) });
    if (pageToken) params.set("pageToken", pageToken);
    if (q) params.set("q", q);
    labelIds.forEach((l) => params.append("labelIds", l));

    // Always-fresh folder cache (the Mail page caches each folder's first
    // page). Only the first page of a plain folder (no search, no paging) is
    // cacheable. The client sends the mailbox history id it got with its cached
    // copy; one history.list call (2 quota units, vs ~266 for a full load) says
    // whether ANYTHING in the mailbox has changed since. Unchanged → the cached
    // copy is exactly right. Changed, expired or unknown → full load as before.
    // The history id is captured BEFORE the list is read, so a change that lands
    // mid-load is caught by the next check (an extra reload, never a stale page).
    const cacheable = !pageToken && !q;
    let mailboxHistoryId = null;
    if (cacheable) {
      const since = String(body.ifUnchangedSince || "");
      if (/^\d+$/.test(since)) {
        const hr = await gFetch(gToken, `/history?${new URLSearchParams({ startHistoryId: since, maxResults: "1" })}`);
        if (hr.ok) {
          const hd = await hr.json().catch(() => null);
          if (hd && !(hd.history || []).length) return json(200, { unchanged: true, historyId: hd.historyId || since });
          mailboxHistoryId = hd?.historyId || null;
        }
        // 404 = history id too old to check; anything else = can't tell. Reload.
      }
      if (!mailboxHistoryId) {
        const pr = await gFetch(gToken, "/profile").catch(() => null);
        const pd = pr?.ok ? await pr.json().catch(() => null) : null;
        mailboxHistoryId = pd?.historyId || null;
      }
    }

    // List CONVERSATIONS, not individual messages, so a multi-message chain is
    // one row (Gmail-style). Each thread is summarized from its latest message.
    const listRes = await gFetch(gToken, `/threads?${params}`);
    if (!listRes.ok) {
      const e = await listRes.json().catch(() => ({}));
      console.error("Gmail list failed:", listRes.status, JSON.stringify(e));
      return json(502, { error: e.error?.message || `Gmail list failed (${listRes.status}).` });
    }
    const listData = await listRes.json();
    const threadList = listData.threads || [];

    // The total count, the attachment indicator set, and the per-row thread
    // metadata all depend only on the thread ids we now have (or on nothing at
    // all), so fire them concurrently instead of in series.

    // Exact folder total: Gmail's resultSizeEstimate is unreliable, but
    // labels.get returns threadsTotal. Only meaningful for a single label with
    // no search query, and only worth fetching on the first page (it doesn't
    // change as you page).
    const totalP = (!pageToken && !q && labelIds.length === 1)
      ? gFetch(gToken, `/labels/${encodeURIComponent(labelIds[0])}`)
          .then((lr) => (lr.ok ? lr.json() : null))
          .then((ld) => (ld && typeof ld.threadsTotal === "number" ? ld.threadsTotal : null))
          .catch(() => null)
      : Promise.resolve(null);

    // One cheap ids-only query flags which messages carry attachments (metadata
    // format can't tell us); a thread counts as having one if any message does.
    const ap = new URLSearchParams({ maxResults: "100", q: q ? `(${q}) has:attachment` : "has:attachment" });
    labelIds.forEach((l) => ap.append("labelIds", l));
    const attachmentP = gFetch(gToken, `/messages?${ap}`)
      .then((ar) => (ar.ok ? ar.json() : null))
      .then((ad) => new Set(((ad?.messages) || []).map((m) => m.id)))
      .catch(() => new Set());

    // Per-row thread metadata, bundled into ONE batch request (one round trip
    // for the whole page rather than one per row).
    const detailsP = gBatchGet(gToken, threadList.map((t) =>
      `/threads/${t.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`));

    const [total, attachmentIds, details] = await Promise.all([totalP, attachmentP, detailsP]);

    let partial = false;
    const messages = threadList.map((t, i) => {
      const d = details[i];
      const msgs = d?.messages || [];
      if (!d) {
        // The row's details couldn't be fetched (e.g. Gmail was busy even after
        // the one retry). Show the row rather than silently dropping it;
        // opening it fetches the whole thread, which loads it properly.
        partial = true;
        return {
          id: t.id, threadId: t.id, count: 1,
          snippet: cleanSnippet(t.snippet || ""),
          unread: false, starred: false, hasAttachment: false,
          from: "", subject: "Couldn't load this message — tap to open",
          date: "", internalDate: null, loadFailed: true
        };
      }
      if (!msgs.length) return null;
      const last = msgs[msgs.length - 1]; // most recent message drives the row
      const hdrs = headersMap(last.payload?.headers);
      return {
        id: last.id,
        threadId: t.id,
        count: msgs.length,
        snippet: cleanSnippet(t.snippet || last.snippet || ""),
        unread: msgs.some((m) => (m.labelIds || []).includes("UNREAD")),
        starred: msgs.some((m) => (m.labelIds || []).includes("STARRED")),
        hasAttachment: msgs.some((m) => attachmentIds.has(m.id)),
        from: hdrs.from || "",
        subject: hdrs.subject || "(no subject)",
        date: hdrs.date || "",
        internalDate: last.internalDate
      };
    }).filter(Boolean);

    return json(200, {
      messages, nextPageToken: listData.nextPageToken || null, resultSizeEstimate: listData.resultSizeEstimate ?? null, total,
      // A partial page is never cached by the client (it would hide the
      // missing rows until the mailbox next changed).
      historyId: partial ? null : mailboxHistoryId,
      partial
    });
  }

  if (action === "attachment") {
    // Streams one attachment through the function as base64. Capped well
    // under Netlify's ~6MB response limit — anything larger should be
    // opened in Gmail itself (the client handles that fallback).
    const { messageId, attachmentId } = body;
    if (!messageId || !attachmentId) return json(400, { error: "messageId and attachmentId required" });
    const r = await gFetch(gToken, `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
    if (!r.ok) return json(502, { error: "Attachment fetch failed." });
    const data = await r.json();
    // Netlify sync responses cap at ~6MB; keep the JSON well under it
    if ((data.data || "").length > 5000000) {
      return json(413, { error: "Attachment too large to download here — open it in Gmail.", tooLarge: true });
    }
    return json(200, { data: data.data || "", size: data.size || 0 });
  }

  if (action === "checkInboxNow") {
    // The sweep runs in sweep-background (15-min limit) — AI newsletter
    // conversion can exceed this function's ~26s budget. Return current
    // suggestions immediately; the client's next refresh picks up new ones.
    try {
      const base = (process.env.URL || "").replace(/\/$/, "");
      const bgToken = (process.env.PUBSUB_VERIFICATION_TOKEN || "").trim();
      await fetch(`${base}/.netlify/functions/sweep-background?token=${encodeURIComponent(bgToken)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId }) // sweep-background claims atomically for this user
      });
      const data = await loadMailSuggestions(serviceKey, userId);
      return json(200, { started: true, scanned: 0, added: 0, suggestions: data.suggestions });
    } catch (e) {
      console.error("checkInboxNow failed:", e.message);
      return json(502, { error: e.message || "Inbox check failed." });
    }
  }

  // Music shows (AMPLIFIER_DESIGN.md): turn the most recent playlist newsletters
  // already in the mailbox (any label, incl. Apps/AI trash) into shows for the
  // Listen bell. The app calls this once per device; the sweep handles new mail.
  // Idempotent: a show already saved (id show-<messageId>) isn't saved again.
  // (A show the user has finished or dismissed is filtered out by the app.)
  if (action === "importMusicShows") {
    const MusicShow = require("./_music-show");
    const appCfg = await loadAppConfig(serviceKey, userId).catch(() => null);
    const mailAi = appCfg?.mailAiSettings || {};
    const sources = MusicShow.MUSIC_SHOW_SOURCES.filter((s) => mailAi[s.key] !== false);
    if (!sources.length) return json(200, { imported: 0 });
    const max = Math.min(Math.max(parseInt(body.max) || 2, 1), 4);
    const params = new URLSearchParams({ maxResults: String(max * 2), q: 'in:anywhere from:nytimes.com subject:"The Amplifier" newer_than:21d' });
    const listRes = await gFetch(gToken, `/messages?${params}`);
    if (!listRes.ok) return json(502, { error: `Gmail search failed (${listRes.status}).` });
    const ids = ((await listRes.json()).messages || []).map((m) => m.id).slice(0, max * 2);
    let imported = 0;
    const articles = [];
    for (const id of ids) {
      if (imported >= max) break;
      const r = await gFetch(gToken, `/messages/${id}?format=full`);
      if (!r.ok) continue;
      const msg = await r.json();
      const hdrs = headersMap(msg.payload?.headers);
      const source = MusicShow.musicShowSourceFor(hdrs.from, hdrs.subject, mailAi);
      if (!source) continue;
      const show = MusicShow.parseMusicShow(extractBody(msg.payload) || "");
      if (!show) continue;
      await MusicShow.resolveShow(show);
      const article = MusicShow.musicShowArticle(show, source, { messageId: id, subject: hdrs.subject || "", date: hdrs.date || "" });
      // Saved unless it's there already or was finished/dismissed (read) before.
      let saved = false;
      await require("./_state-sections.js").updateSection(serviceKey, `u-${userId}`, "media", (st) => {
        const list = Array.isArray(st.savedArticles) ? st.savedArticles : [];
        const read = Array.isArray(st.readArticleIds) ? st.readArticleIds : [];
        if (list.some((a) => a?.id === article.id) || read.includes(article.id)) return null;
        saved = true;
        return { ...st, savedArticles: [...list, article] };
      });
      if (saved) { imported++; articles.push(article); }
    }
    // The records too, so the app shows them without waiting for a sync.
    return json(200, { imported, articles });
  }

  if (action === "listBookingEmails") {
    const monthsBack = Math.min(Math.max(parseInt(body.monthsBack) || 6, 1), 24);
    const params = new URLSearchParams({ maxResults: "20", q: buildBookingSearchQuery(monthsBack) });
    const listRes = await gFetch(gToken, `/messages?${params}`);
    if (!listRes.ok) {
      const e = await listRes.json().catch(() => ({}));
      console.error("Booking email search failed:", listRes.status, JSON.stringify(e));
      return json(502, { error: e.error?.message || `Gmail search failed (${listRes.status}).` });
    }
    const listData = await listRes.json();
    const messages = (await Promise.all(
      (listData.messages || []).map(async (m) => {
        const r = await gFetch(gToken, `/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
        if (!r.ok) return null;
        const d = await r.json();
        const hdrs = headersMap(d.payload?.headers);
        return {
          id: d.id,
          from: hdrs.from || "",
          subject: hdrs.subject || "(no subject)",
          date: hdrs.date || "",
          internalDate: d.internalDate,
          snippet: cleanSnippet(d.snippet)
        };
      })
    )).filter(Boolean);
    messages.sort((a, b) => Number(b.internalDate) - Number(a.internalDate));
    return json(200, { messages });
  }

  if (action === "scanBookingEmail") {
    const { messageId } = body;
    if (!messageId) return json(400, { error: "messageId required" });
    const anthropicKey = (process.env.ANTHROPIC_API_KEY || "").trim();
    if (!anthropicKey) return json(503, { error: "ANTHROPIC_API_KEY not configured." });
    const r = await gFetch(gToken, `/messages/${messageId}?format=full`);
    if (!r.ok) return json(502, { error: "Gmail message fetch failed." });
    const msg = await r.json();
    const hdrs = headersMap(msg.payload?.headers);
    const emailText = `Subject: ${hdrs.subject || ""}\nFrom: ${hdrs.from || ""}\nDate: ${hdrs.date || ""}\n\n${htmlToText(extractBody(msg.payload))}`;
    try {
      const booking = await scanBookingFromEmailText(emailText, { apiKey: anthropicKey });
      return json(200, { booking }); // booking is null when the email isn't a confirmation
    } catch (e) {
      console.error("Booking email scan failed:", e.message);
      return json(502, { error: e.message || "Scan failed." });
    }
  }

  // Send to Explore: interpret a whole thread into normalized travel entities.
  // Bodies stay server-side; the client sends only the threadId.
  if (action === "interpretThread") {
    const { threadId } = body;
    if (!threadId) return json(400, { error: "threadId required" });
    const anthropicKey = (process.env.ANTHROPIC_API_KEY || "").trim();
    if (!anthropicKey) return json(503, { error: "ANTHROPIC_API_KEY not configured." });
    const r = await gFetch(gToken, `/threads/${threadId}?format=full`);
    if (!r.ok) return json(502, { error: "Gmail thread fetch failed." });
    const thread = await r.json();
    const messages = (thread.messages || []).map((m) => {
      const hdrs = headersMap(m.payload?.headers);
      return { subject: hdrs.subject || "", from: hdrs.from || "", date: hdrs.date || "", text: htmlToText(extractBody(m.payload)) };
    });
    try {
      const { entities } = await interpretTravelThread(messages, { apiKey: anthropicKey });
      return json(200, { entities });
    } catch (e) {
      console.error("Travel thread interpretation failed:", e.message);
      return json(502, { error: e.message || "Interpretation failed." });
    }
  }

  // Send to Finance (owner, 2026-11-22): read one email the user picked as a
  // receipt. Unlike the inbox sweep's receiptExtract this runs only on a tap,
  // so it doesn't depend on that Mail AI switch or the subject hint. Nothing is
  // stored here: the app saves the receipt (and files the email's text in
  // Document › Receipts) once the user confirms. The id is the Gmail message
  // id, the same one the sweep uses, so the two never make two receipts.
  if (action === "readReceipt") {
    const { messageId } = body;
    if (!messageId || !/^[A-Za-z0-9_-]{6,64}$/.test(String(messageId))) return json(400, { error: "messageId required" });
    const anthropicKey = (process.env.ANTHROPIC_API_KEY || "").trim();
    if (!anthropicKey) return json(503, { error: "ANTHROPIC_API_KEY not configured." });
    const r = await gFetch(gToken, `/messages/${messageId}?format=full`);
    if (!r.ok) return json(502, { error: "Couldn't open that email." });
    const msg = await r.json();
    const hdrs = headersMap(msg.payload?.headers);
    const meta = { subject: hdrs.subject || "(no subject)", from: hdrs.from || "", date: hdrs.date || "" };
    const text = htmlToText(extractBody(msg.payload)).slice(0, 60000);
    const ctx = await loadReceiptContext(serviceKey, userId, {});
    try {
      const receipt = await extractReceipt(anthropicKey, { ...meta, bodyText: text, categories: ctx?.categories || [] });
      if (receipt) receipt.id = messageId;
      return json(200, { receipt, meta, text });
    } catch (e) {
      console.error("[receipt] Send to Finance read failed:", e.message);
      return json(502, { error: "Couldn't read a receipt from that email right now." });
    }
  }

  if (action === "get") {
    const { threadId, messageId } = body;
    if (!threadId && !messageId) return json(400, { error: "threadId or messageId required" });

    if (threadId) {
      const r = await gFetch(gToken, `/threads/${threadId}?format=full`);
      if (!r.ok) return json(502, { error: "Gmail thread fetch failed." });
      const thread = await r.json();
      // peek = background prefetch: reading ahead must never mark mail read
      const firstUnread = (thread.messages || []).find((m) => (m.labelIds || []).includes("UNREAD"));
      if (firstUnread && !body.peek) await gFetch(gToken, `/messages/${firstUnread.id}/modify`, "POST", { removeLabelIds: ["UNREAD"] });
      return json(200, { thread: normalizeThread(thread) });
    }

    const r = await gFetch(gToken, `/messages/${messageId}?format=full`);
    if (!r.ok) return json(502, { error: "Gmail message fetch failed." });
    return json(200, { message: normalizeMessage(await r.json()) });
  }

  if (action === "send") {
    const { to, cc, subject, body: emailBody, html, inReplyTo, references, threadId, forwardFrom } = body;
    if (!to || (!emailBody && !html)) return json(400, { error: "to and body required" });

    // Forwarding: fetch the original message's attachments (regular + inline
    // cid images) up to a total cap; anything skipped is named in the message.
    let attachments = [];
    let skipped = [];
    if (forwardFrom) {
      const CAP_BYTES = 8 * 1024 * 1024;
      const msgRes = await gFetch(gToken, `/messages/${forwardFrom}?format=full`);
      if (msgRes.ok) {
        const msg = await msgRes.json();
        const parts = collectAttachmentParts(msg.payload);
        let used = 0;
        for (const p of parts) {
          if (used + (p.size || 0) > CAP_BYTES) { skipped.push(p.filename || "inline image"); continue; }
          const aRes = await gFetch(gToken, `/messages/${forwardFrom}/attachments/${p.attachmentId}`);
          if (!aRes.ok) { skipped.push(p.filename || "inline image"); continue; }
          const aData = await aRes.json();
          attachments.push({ ...p, data: aData.data });
          used += p.size || 0;
        }
      } else {
        skipped.push("(original message unavailable — no attachments included)");
      }
    }

    let finalBody = emailBody;
    let finalHtml = html;
    const namedSkips = skipped.filter((s) => s && !s.startsWith("("));
    if (skipped.length) {
      const note = namedSkips.length
        ? `Attachments not included (too large or unavailable): ${namedSkips.join(", ")}`
        : skipped[0];
      finalBody = `${emailBody || ""}\n\n[${note}]`;
      if (finalHtml) finalHtml += `<br><p style="color:#5f6368;font-size:12px">[${note}]</p>`;
    }

    const mimeOpts = { from: tokens.email, to, cc, subject, body: finalBody, html: finalHtml, inReplyTo, references, attachments };

    let r;
    if (attachments.length) {
      // Attachment-bearing mail goes through the media upload endpoint, which
      // accepts far larger messages than the JSON raw field.
      r = await fetch("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media", {
        method: "POST",
        headers: { Authorization: `Bearer ${gToken}`, "Content-Type": "message/rfc822" },
        body: buildMimeMessage(mimeOpts)
      });
    } else {
      const payload = { raw: buildRaw(mimeOpts) };
      if (threadId) payload.threadId = threadId;
      r = await gFetch(gToken, `/messages/send`, "POST", payload);
    }
    if (!r.ok) { const e = await r.json().catch(() => ({})); return json(502, { error: e.error?.message || "Send failed." }); }
    return json(200, { ok: true, attached: attachments.length, skipped: namedSkips });
  }

  // ── Unsubscribe / Block sender (owner, 2026-12-20; _mail-unsubscribe.js) ──
  // The sender and its List-Unsubscribe header are always re-read here from
  // Gmail — never taken from the client.
  if (action === "unsubscribe" || action === "blockSender") {
    const { messageId } = body;
    if (!messageId || !/^[A-Za-z0-9_-]{6,64}$/.test(String(messageId))) return json(400, { error: "messageId required" });
    const q = ["From", "List-Unsubscribe", "List-Unsubscribe-Post"].map((h) => `metadataHeaders=${encodeURIComponent(h)}`).join("&");
    const mr = await gFetch(gToken, `/messages/${messageId}?format=metadata&${q}`);
    if (!mr.ok) return json(502, { error: "Couldn't open that email." });
    const hdrs = headersMap((await mr.json()).payload?.headers);
    const address = Unsub.senderAddress(hdrs.from);
    const name = Unsub.senderName(hdrs.from);

    if (action === "unsubscribe") {
      const plan = Unsub.unsubscribePlan(hdrs);
      if (plan.method === "one-click") {
        const res = await Unsub.oneClickUnsubscribe(plan.url);
        if (res.ok) return json(200, { done: true, method: "one-click", address, name });
        // One-click refused: fall back to the page, so the person can still finish it.
        return json(200, { done: false, method: "page", url: plan.url, address, name });
      }
      if (plan.method === "mailto") {
        const m = Unsub.parseMailto(plan.mailto);
        if (m) {
          const raw = buildRaw({ from: tokens.email, to: m.to, subject: m.subject, body: m.body });
          const sr = await gFetch(gToken, `/messages/send`, "POST", { raw });
          if (sr.ok) return json(200, { done: true, method: "mailto", address, name });
        }
        if (plan.url) return json(200, { done: false, method: "page", url: plan.url, address, name });
        return json(502, { error: "Couldn't send the unsubscribe request." });
      }
      if (plan.method === "page") return json(200, { done: false, method: "page", url: plan.url, address, name });
      return json(200, { done: false, method: "none", address, name });
    }

    // blockSender
    if (!address) return json(400, { error: "Couldn't find the sender's address." });
    const myEmail = String(tokens.email || "").toLowerCase();
    if (myEmail && address === myEmail) return json(400, { error: "That's your own address." });
    const labelId = await ensureFilteredLabel(gToken);
    if (!labelId) return json(502, { error: "Couldn't create the Filtered label." });
    let filterId = "";
    const fr = await gFetch(gToken, "/settings/filters", "POST", Unsub.blockFilterBody(address, labelId));
    const fdata = await fr.json().catch(() => ({}));
    if (fr.ok) filterId = fdata.id || "";
    else if (!/exist/i.test(fdata.error?.message || "")) {
      return json(502, { error: fdata.error?.status === "PERMISSION_DENIED" || fr.status === 403
        ? "Reconnect Gmail to let Liv make filters." : (fdata.error?.message || "Couldn't make the filter.") });
    }
    // Mail already in the inbox from them gets the same treatment (one page, ≤ 500).
    let moved = 0;
    const lr = await gFetch(gToken, `/messages?maxResults=500&q=${encodeURIComponent(`from:(${address}) in:inbox`)}`);
    const ids = lr.ok ? ((await lr.json()).messages || []).map((m) => m.id) : [];
    if (ids.length) {
      const br = await gFetch(gToken, "/messages/batchModify", "POST", { ids, addLabelIds: [labelId], removeLabelIds: ["INBOX"] });
      if (br.ok) moved = ids.length;
    }
    return json(200, { ok: true, address, name, filterId, labelId, moved });
  }

  if (action === "blockedSenders") {
    const labelId = await findFilteredLabel(gToken);
    if (!labelId) return json(200, { senders: [] });
    const r = await gFetch(gToken, "/settings/filters");
    if (!r.ok) return json(502, { error: r.status === 403 ? "Reconnect Gmail to let Liv see filters." : "Couldn't load filters." });
    const filters = (await r.json()).filter || [];
    const senders = filters.filter((f) => Unsub.isLivBlockFilter(f, labelId))
      .map((f) => ({ filterId: f.id, address: Unsub.senderAddress(f.criteria.from) }))
      .sort((a, b) => a.address.localeCompare(b.address));
    return json(200, { senders, labelId });
  }

  if (action === "unblockSender") {
    const filterId = String(body.filterId || "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(filterId)) return json(400, { error: "filterId required" });
    const labelId = await findFilteredLabel(gToken);
    const gr = await gFetch(gToken, `/settings/filters/${encodeURIComponent(filterId)}`);
    if (!gr.ok) return json(gr.status === 404 ? 200 : 502, gr.status === 404 ? { ok: true } : { error: "Couldn't find that filter." });
    // Only a filter Liv made; one the owner made in Gmail is never deleted from here.
    if (!Unsub.isLivBlockFilter(await gr.json(), labelId)) return json(400, { error: "That filter wasn't made by Liv." });
    const dr = await gFetch(gToken, `/settings/filters/${encodeURIComponent(filterId)}`, "DELETE");
    if (!dr.ok && dr.status !== 404) return json(502, { error: "Couldn't remove the filter." });
    return json(200, { ok: true });
  }

  if (action === "labels") {
    const r = await gFetch(gToken, "/labels");
    if (!r.ok) return json(502, { error: "Labels fetch failed." });
    const data = await r.json();
    return json(200, { labels: data.labels || [] });
  }

  if (action === "createLabel") {
    const name = String(body.name || "").trim();
    if (!name) return json(400, { error: "name required" });
    const r = await gFetch(gToken, "/labels", "POST", { name, labelListVisibility: "labelShow", messageListVisibility: "show" });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return json(502, { error: data.error?.message || "Could not create folder." });
    return json(200, { label: data });
  }

  if (action === "renameLabel") {
    const name = String(body.name || "").trim();
    if (!body.labelId || !name) return json(400, { error: "labelId and name required" });
    const r = await gFetch(gToken, `/labels/${body.labelId}`, "PATCH", { name });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return json(502, { error: data.error?.message || "Could not rename folder." });
    return json(200, { label: data });
  }

  if (action === "deleteLabel") {
    if (!body.labelId) return json(400, { error: "labelId required" });
    const r = await gFetch(gToken, `/labels/${body.labelId}`, "DELETE");
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      return json(502, { error: data.error?.message || "Could not delete folder." });
    }
    return json(200, { ok: true });
  }

  if (action === "move") {
    const { threadId, addLabelIds = [], removeLabelIds = [] } = body;
    if (!threadId) return json(400, { error: "threadId required" });
    // Atomic thread-level modify: applies the label change to every message in
    // one request. The old per-message Promise.all could partially fail (a
    // single rate-limited /messages/modify), leaving some messages with INBOX
    // so the thread kept returning to the inbox.
    const r = await gFetch(gToken, `/threads/${encodeURIComponent(threadId)}/modify`, "POST", { addLabelIds, removeLabelIds });
    if (!r.ok) { const e = await r.json().catch(() => ({})); return json(502, { error: e.error?.message || "Thread modify failed." }); }
    return json(200, { ok: true });
  }

  if (action === "snooze") {
    // Emulated snooze (no native API): park under "Snoozed" out of the inbox
    // and record the wake time; the 15-min scheduler brings it back.
    const { threadId, wakeAt } = body;
    const wake = new Date(wakeAt || 0);
    if (!threadId || !(wake.getTime() > Date.now())) return json(400, { error: "threadId and a future wakeAt required" });
    const labelId = await findOrCreateSnoozedLabel(gToken);
    // Atomic thread modify (see the move action): partial per-message failures
    // used to leave the thread half in the inbox after snoozing.
    const r = await gFetch(gToken, `/threads/${encodeURIComponent(threadId)}/modify`, "POST", { addLabelIds: labelId ? [labelId] : [], removeLabelIds: ["INBOX"] });
    if (!r.ok) { const e = await r.json().catch(() => ({})); return json(502, { error: e.error?.message || "Snooze failed." }); }
    const snoozes = (await loadSnoozes(serviceKey, userId)).filter((s) => s.threadId !== threadId);
    snoozes.push({ threadId, wakeAt: wake.toISOString(), snoozedAt: new Date().toISOString() });
    await saveSnoozes(serviceKey, userId, snoozes);
    return json(200, { ok: true, wakeAt: wake.toISOString() });
  }

  if (action === "unsnooze") {
    // Wake a snoozed thread now: back to the inbox, drop the Snoozed label and
    // the wake record. Also the reverse used by the "Undo" on a snooze.
    const { threadId } = body;
    if (!threadId) return json(400, { error: "threadId required" });
    const labelId = await findOrCreateSnoozedLabel(gToken);
    try { await modifyWholeThread(gToken, threadId, ["INBOX"], labelId ? [labelId] : []); }
    catch (e) { return json(502, { error: e.message || "Thread update failed." }); }
    const snoozes = (await loadSnoozes(serviceKey, userId)).filter((s) => s.threadId !== threadId);
    await saveSnoozes(serviceKey, userId, snoozes);
    return json(200, { ok: true });
  }

  if (action === "draft") {
    const { emailContext, userInstruction } = body;
    if (!emailContext) return json(400, { error: "emailContext required" });
    const anthropicKey = (process.env.ANTHROPIC_API_KEY || "").trim();
    if (!anthropicKey) return json(503, { error: "ANTHROPIC_API_KEY not configured." });
    const draft = await claudeDraft(anthropicKey, emailContext, userInstruction || "", tokens.email);
    return json(200, { draft });
  }

  return json(400, { error: `Unknown action: ${action}` });
};

// ─── Response shaping ─────────────────────────────────────────────────────────

function normalizeThread(thread) {
  return { id: thread.id, messages: (thread.messages || []).map(normalizeMessage) };
}

function normalizeMessage(msg) {
  const hdrs = headersMap(msg.payload?.headers);
  return {
    id: msg.id,
    threadId: msg.threadId,
    from: hdrs.from || "",
    to: hdrs.to || "",
    cc: hdrs.cc || "",
    subject: hdrs.subject || "(no subject)",
    date: hdrs.date || "",
    internalDate: msg.internalDate,
    snippet: cleanSnippet(msg.snippet),
    unread: (msg.labelIds || []).includes("UNREAD"),
    body: extractBody(msg.payload),
    messageId: hdrs["message-id"] || "",
    references: hdrs.references || "",
    attachments: collectAttachmentParts(msg.payload)
  };
}

// Walks a message payload tree collecting every attachment part —
// both regular attachments and inline (cid-referenced) images.
function collectAttachmentParts(payload, out = []) {
  if (!payload) return out;
  if (payload.body?.attachmentId) {
    const h = headersMap(payload.headers || []);
    const contentId = (h["content-id"] || "").replace(/[<>]/g, "");
    out.push({
      attachmentId: payload.body.attachmentId,
      filename: payload.filename || "",
      mimeType: payload.mimeType || "application/octet-stream",
      size: payload.body.size || 0,
      contentId,
      inline: /inline/i.test(h["content-disposition"] || "") || (!!contentId && !payload.filename)
    });
  }
  (payload.parts || []).forEach((p) => collectAttachmentParts(p, out));
  return out;
}

// Builds a complete RFC 822 message. Structure adapts to content:
//   plain text only            → text/plain
//   + html                     → multipart/alternative
//   + inline (cid) images      → multipart/related wrapping the alternative
//   + regular attachments      → multipart/mixed wrapping everything
function buildMimeMessage({ from, to, cc, subject, body, html, inReplyTo, references, attachments = [] }) {
  const CRLF = "\r\n";
  const bnd = (p) => `live-${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const b64Std = (b64url) => String(b64url || "").replace(/-/g, "+").replace(/_/g, "/");
  const wrap76 = (s) => s.replace(/(.{76})/g, `$1${CRLF}`);
  const safeName = (n) => String(n || "attachment").replace(/["\r\n]/g, "");

  const topHeaders = [`From: ${from}`, `To: ${to}`];
  if (cc && String(cc).trim()) topHeaders.push(`Cc: ${String(cc).trim()}`);
  topHeaders.push(`Subject: ${subject}`, `MIME-Version: 1.0`);
  if (inReplyTo) topHeaders.push(`In-Reply-To: ${inReplyTo}`);
  if (references) topHeaders.push(`References: ${references}`);

  const attachmentPart = (a, disposition) => [
    `Content-Type: ${a.mimeType}; name="${safeName(a.filename)}"`,
    `Content-Transfer-Encoding: base64`,
    ...(a.contentId ? [`Content-ID: <${a.contentId}>`] : []),
    `Content-Disposition: ${disposition}; filename="${safeName(a.filename)}"`,
    "",
    wrap76(b64Std(a.data))
  ].join(CRLF);

  // Innermost block: the readable message
  let core;
  if (html) {
    const b = bnd("alt");
    core = {
      headers: [`Content-Type: multipart/alternative; boundary="${b}"`],
      body: [
        `--${b}`, `Content-Type: text/plain; charset=UTF-8`, "", body || "", "",
        `--${b}`, `Content-Type: text/html; charset=UTF-8`, "", html, "",
        `--${b}--`
      ].join(CRLF)
    };
  } else {
    core = { headers: [`Content-Type: text/plain; charset=UTF-8`], body: body || "" };
  }

  const inline = attachments.filter((a) => a.inline && a.contentId && a.data);
  const regular = attachments.filter((a) => !(a.inline && a.contentId) && a.data);

  if (inline.length) {
    const b = bnd("rel");
    core = {
      headers: [`Content-Type: multipart/related; boundary="${b}"`],
      body: [
        `--${b}`, ...core.headers, "", core.body, "",
        ...inline.flatMap((a) => [`--${b}`, attachmentPart(a, "inline"), ""]),
        `--${b}--`
      ].join(CRLF)
    };
  }

  if (regular.length) {
    const b = bnd("mix");
    core = {
      headers: [`Content-Type: multipart/mixed; boundary="${b}"`],
      body: [
        `--${b}`, ...core.headers, "", core.body, "",
        ...regular.flatMap((a) => [`--${b}`, attachmentPart(a, "attachment"), ""]),
        `--${b}--`
      ].join(CRLF)
    };
  }

  return [...topHeaders, ...core.headers, "", core.body].join(CRLF);
}

// The "Filtered" label Block sender files mail under (found by name, any case).
async function findFilteredLabel(gToken) {
  const r = await gFetch(gToken, "/labels");
  if (!r.ok) return "";
  const want = Unsub.FILTERED_LABEL.toLowerCase();
  const hit = ((await r.json()).labels || []).find((l) => String(l.name || "").toLowerCase() === want);
  return hit?.id || "";
}
async function ensureFilteredLabel(gToken) {
  const found = await findFilteredLabel(gToken);
  if (found) return found;
  const r = await gFetch(gToken, "/labels", "POST", { name: Unsub.FILTERED_LABEL, labelListVisibility: "labelShow", messageListVisibility: "show" });
  const data = await r.json().catch(() => ({}));
  return r.ok ? (data.id || "") : await findFilteredLabel(gToken); // lost a race → it exists now
}

function buildRaw(opts) {
  return Buffer.from(buildMimeMessage(opts)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ─── AI draft ─────────────────────────────────────────────────────────────────

async function claudeDraft(apiKey, emailContext, instruction, myEmail) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1024,
      system: `You are an email assistant for ${myEmail}. Write a reply that is concise, warm, and natural. Return ONLY the reply body text — start with a greeting like "Hi [name]," and do not include a subject line or meta-commentary.`,
      messages: [{ role: "user", content: `Email thread to reply to:\n\n${emailContext}${instruction ? `\n\nInstructions: ${instruction}` : ""}` }]
    })
  });
  if (!res.ok) throw new Error("Claude draft failed");
  const data = await res.json();
  return data.content?.[0]?.text || "";
}

function json(statusCode, body) {
  return { statusCode, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(body) };
}
