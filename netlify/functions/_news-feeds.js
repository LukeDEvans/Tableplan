// News RSS intake (NEWS_PAGE_DESIGN.md §10): every section feed of the papers,
// read hourly by the scheduled news-feeds function and inserted into news_articles
// for each user signed in to that paper. Email intake (_news-links.js) keeps running
// alongside; both share one article id (seenId of the canonical URL), so an article
// seen both ways is one story.
//
// Feed URLs follow each paper's documented pattern but could not be fetched from the
// build environment (egress-blocked), so every run records per-feed status in the
// `newsfeeds_status` row (ok, HTTP status, item count). A dead feed is skipped, not
// fatal. Check that row after the first deploy and prune dead URLs here.
const { XMLParser } = require("fast-xml-parser");
const Links = require("./_news-links.js");
const Rank = require("./_news-rank.js");
const Tags = require("./_news-tags.js");
const Titles = require("./_news-titles.js");
const Signals = require("./_news-signals.js");
const Images = require("./_news-images.js");

const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17 Safari/605.1.15";
// Netlify scheduled functions get ~30 s. Each fetch (headers AND body) is capped,
// and no new fetch starts after START_DEADLINE_MS, so the inserts, prune and status
// write always get to run.
const FETCH_TIMEOUT_MS = 5000;
const CONCURRENCY = 24;
const START_DEADLINE_MS = 16000;
const ITEMS_PER_FEED = 60;

// `label` feeds sectionFor() when the URL alone can't place an article (the Star
// Tribune's URLs carry no section). NYT and Economist URLs carry their own.
// NPR (owner, 2026-11-14): free to read, no sign-in, so every News user gets it.
// Feed-only: it is not a newsletter sender, so it isn't in _news-links.js
// NEWS_LINK_SOURCES (which also drives the Mail AI toggles).
const NPR_SOURCE = {
  paper: "npr",
  name: "NPR",
  // npr.org/YYYY/MM/DD/<id>/<slug>, optionally under /sections/<blog>/.
  articleRe: /^https?:\/\/(?:www\.)?npr\.org\/(?:sections\/[a-z0-9-]+\/)?\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/[a-z0-9-]+/i,
  titleSuffixRe: /\s*[-–|:]\s*NPR\s*$/i
};
const FEED_SOURCES = [...Links.NEWS_LINK_SOURCES, NPR_SOURCE];
// Papers that need no sign-in: every News user reads them.
const FREE_PAPERS = ["npr"];
const freePapers = () => (/^(1|true|yes)$/i.test(String(process.env.NEWS_NPR_DISABLED || "")) ? [] : FREE_PAPERS);
const npr = (id, label = "") => ({ paper: "npr", url: `https://feeds.npr.org/${id}/rss.xml`, label });

const nyt = (name, label = "") => ({ paper: "nyt", url: `https://rss.nytimes.com/services/xml/rss/nyt/${name}.xml`, label });
const econ = (slug) => ({ paper: "economist", url: `https://www.economist.com/${slug}/rss.xml`, label: slug });
// Star Tribune (checked 2026-11-17 from the server and in a browser): its new
// site keeps the legacy feeds only for top-level sections — /rss/ (the whole
// paper, wire stories included), local (= News & Politics), business, sports,
// opinion, variety (= Food & Culture), outdoors, things-to-do; 10 items each.
// Politics, Nation, World and Health have no feed of their own any more (404 "not
// allowed"; Arc's /arc/outboundfeeds/ answers 429), but every item carries its
// sections as <category domain="/news-politics/politics">, so stribSection()
// places each story from those tags instead of from the feed it came in.
const strib = (slug, label) => ({ paper: "startribune", url: `https://www.startribune.com/${slug}/index.rss2`, label });
const STRIB_SECTION_RULES = [
  [/^\/news-politics\/politics\b|\/politics(\/|$)/, "politics"],
  [/^\/news-politics\/world\b|\/world(\/|$)/, "world"],
  [/^\/news-politics\/nation\b|\/nation(\/|$)/, "us"],
  [/health|wellness|science|climate|\/environment\b/, "science"],
  [/^\/news-politics\/(twin-cities|greater-minnesota|minneapolis|st-paul)\b|^\/news-politics\/?$/, "mn"],
  [/^\/sports\b/, "sports"],
  [/^\/business\b/, "business"],
  [/^\/opinion\b/, "opinion"],
  [/^\/(wires\/)?(food-culture|things-to-do|variety)\b/, "culture"],
  [/^\/outdoors\b/, "mn"],
];
// The section for a Star Tribune item from its category domains (most specific
// first, as the feed lists them), or null. Pure.
function stribSection(categories) {
  for (const d of Array.isArray(categories) ? categories : []) {
    const domain = String(d || "").trim().toLowerCase();
    if (!domain) continue;
    const rule = STRIB_SECTION_RULES.find(([re]) => re.test(domain));
    if (rule) return rule[1];
  }
  return null;
}
// Dow Jones (the owner's bundle, 2026-12-14). WSJ's feeds moved to
// feeds.content.dowjones.io in January 2025 (the old feeds.a.dj.com ones stopped);
// these section feeds were listed as working on 2026-10-03 (feeder.co). The label
// places a story whose address carries no section (old /articles/ addresses).
// MarketWatch has a top-stories and a bulletins feed. Barron's has no working
// feed (barrons.com/xml/rss stopped in 2018–19): its stories come only from its
// emails and from articles the owner opens or saves.
const wsj = (name, label) => ({ paper: "wsj", url: `https://feeds.content.dowjones.io/public/rss/${name}`, label });
const DOW_JONES_FEEDS = [
  wsj("RSSWorldNews", "World"), wsj("RSSUSnews", "U.S."), wsj("socialpoliticsfeed", "Politics"),
  wsj("socialeconomyfeed", "Economy"), wsj("WSJcomUSBusiness", "Business"), wsj("RSSMarketsMain", "Markets"),
  wsj("RSSWSJD", "Technology"), wsj("RSSPersonalFinance", "Money"), wsj("latestnewsrealestate", "Real Estate"),
  wsj("socialhealth", "Health"), wsj("RSSOpinion", "Opinion"), wsj("RSSArtsCulture", "Arts"),
  wsj("RSSLifestyle", "Culture"), wsj("rsssportsfeed", "Sports"),
  { paper: "marketwatch", url: "https://feeds.content.dowjones.io/public/rss/mw_topstories", label: "Markets" },
  { paper: "marketwatch", url: "https://feeds.marketwatch.com/marketwatch/bulletins", label: "Markets" }
];
const athletic = (path) => ({ paper: "athletic", url: `https://www.nytimes.com/athletic/rss/${path}/`, label: "sports", athleticLeague: path });

// ── The Athletic: favourite teams only (NEWS_RANKING_DESIGN.md §3.6) ─────────
// The Athletic publishes a feed per team at /athletic/rss/<league>/<slug>/, and
// its editors tag each story with its teams, so a team feed catches stories that
// name only a player. Slugs aren't predictable for every team, so each favourite
// gets up to three candidate feeds (known slugs first); whichever answer are used
// and the status row shows which did. League feeds are still read for the
// favourites' leagues, and their stories kept only when they name a favourite.
const ATHLETIC_LEAGUE = { nfl: "nfl", nba: "nba", wnba: "wnba", nhl: "nhl", mlb: "mlb", ncaaf: "college-football", ncaam: "college-basketball", ncaaw: "womens-college-basketball" };
const ATHLETIC_SCOPE_LEAGUE = { nfl: "nfl", nba: "nba", wnba: "wnba", nhl: "nhl", mlb: "mlb", college: "college-football", soccer: "football", "soccer-w": "football" };
// Seen in public feed directories (feedspot, feeder): rss/nba/timberwolves/,
// rss/football/atlunited/, rss/mlb/braves/; team pages nhl/team/wild/, mlb/team/twins/.
const ATHLETIC_KNOWN_SLUGS = { "nba:minnesota-timberwolves": "timberwolves", "nhl:minnesota-wild": "wild", "mlb:minnesota-twins": "twins", "soccer:atlanta-united-fc": "atlunited", "mlb:atlanta-braves": "braves", "soccer:minnesota-united-fc": "mnufc", "soccer:united-states": "united-states" };
// Teams checked to have no team feed (every candidate 404/500, 2026-11-17): no
// team feeds are tried; their league feeds still catch stories that name them.
// Minnesota Morris (Division III) isn't covered by The Athletic; its guessed slugs
// (college-football/minnesota/, …/minnesota-morris-cougars/) 404'd every run (2026-11-18).
const ATHLETIC_NO_TEAM_FEED = new Set(["college:minnesota-golden-gophers", "soccer:ajax-amsterdam", "college:minnesota-morris-cougars"]);
const GENERIC = new Set(["fc", "afc", "sc", "cf", "united", "city", "state", "university", "club"]);
const slugWord = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

function athleticLeagueFor(team) {
  return ATHLETIC_LEAGUE[team?.league] || ATHLETIC_SCOPE_LEAGUE[team?.scope] || "";
}
function athleticSlugCandidates(team) {
  const out = [];
  if (ATHLETIC_NO_TEAM_FEED.has(team?.key)) return out;
  const add = (x) => { const v = slugWord(x); if (v && v.length >= 3 && !out.includes(v)) out.push(v); };
  add(ATHLETIC_KNOWN_SLUGS[team?.key]);
  if (out.length) return out; // a known slug needs no guesses
  const words = slugWord(team?.name).split("-").filter(Boolean);
  const named = words.filter((w) => !GENERIC.has(w));
  if (team?.scope === "soccer" || team?.scope === "soccer-w") {
    const club = words.filter((w) => !["fc", "afc", "sc", "cf"].includes(w)); // "afc ajax" → [ajax]; "minnesota united fc" → [minnesota, united]
    add(club.join("-"));  // ajax, minnesota-united
    add(club.join(""));   // minnesotaunited
  } else if (team?.scope === "college") {
    add(named[0]);                                        // minnesota
    add(named.join("-"));                                 // minnesota-golden-gophers
  } else {
    add(named[named.length - 1]);                         // vikings, lynx
  }
  return out.slice(0, 3);
}
// Favourite teams → their candidate team feeds, plus the league feeds for those
// leagues (and The Athletic's general news feed) for name matching.
function athleticFeedsFor(teams) {
  const feeds = [];
  const leagues = new Set(["news"]);
  for (const t of teams || []) {
    const league = athleticLeagueFor(t);
    if (!league) continue;
    leagues.add(league);
    for (const slug of athleticSlugCandidates(t)) {
      feeds.push({ paper: "athletic", url: `https://www.nytimes.com/athletic/rss/${league}/${slug}/`, label: "sports", team: t.key });
    }
  }
  const seen = new Set();
  return [...feeds, ...[...leagues].map(athletic)].filter((f) => !seen.has(f.url) && seen.add(f.url));
}

const FEEDS = [
  nyt("HomePage"), nyt("World"), nyt("US"), nyt("Politics"), nyt("NYRegion"), nyt("Upshot"),
  nyt("Business"), nyt("Economy"), nyt("Technology"), nyt("YourMoney"), nyt("RealEstate"),
  nyt("Science"), nyt("Climate"), nyt("Health"), nyt("Well"),
  nyt("Opinion"), nyt("Arts"), nyt("Books"), nyt("Movies"), nyt("Theater"), nyt("Television"),
  nyt("FashionandStyle"), nyt("DiningandWine"), nyt("Travel"), nyt("Magazine"), nyt("Obituaries"), // NYT's Sports.xml is empty since its sports moved to The Athletic
  econ("leaders"), econ("briefing"), econ("united-states"), econ("the-americas"), econ("asia"), econ("china"),
  econ("middle-east-and-africa"), econ("europe"), econ("britain"), econ("international"),
  econ("business"), econ("finance-and-economics"), econ("science-and-technology"), econ("culture"),
  econ("graphic-detail"), econ("obituary"), econ("special-report"), econ("by-invitation"), econ("the-world-this-week"),
  { paper: "startribune", url: "https://www.startribune.com/rss/", label: "" },
  strib("local", "Local"), strib("business", "Business"), strib("sports", "Sports"),
  strib("opinion", "Opinion"), strib("variety", "Variety"), strib("outdoors", "Local"),
  strib("things-to-do", "Variety"),
  // NPR: News (the main feed), then its sections so a story gets a real section.
  npr(1001), npr(1003, "National"), npr(1004, "World"), npr(1014, "Politics"), npr(1006, "Business"),
  npr(1019, "Technology"), npr(1007, "Science"), npr(1128, "Health"), npr(1008, "Arts & Culture"),
  ...DOW_JONES_FEEDS,
  athletic("news"), athletic("nfl"), athletic("nba"), athletic("mlb"), athletic("nhl"),
  athletic("college-football"), athletic("football")
];

// Titles and summaries are read raw (stopNodes): parsed as XML, a title with
// inline markup ("Who Should <em>A.I.</em> …") lost the text around the tag
// (NEWS_TITLES_DESIGN.md). stripHtml then unwraps CDATA, drops tags and decodes.
const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text", trimValues: true,
  stopNodes: ["*.item.title", "*.item.description", "*.item.content:encoded", "*.entry.title", "*.entry.summary", "*.entry.content"]
});
const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
const text = (x) => {
  if (x == null) return "";
  if (typeof x === "object") return String(x["#text"] ?? x["@_href"] ?? "");
  return String(x);
};
const stripHtml = (s) => String(s || "")
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&lt;(\/?[a-z][a-z0-9]*\b[^&]*?)&gt;/gi, "<$1>")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
  .replace(/&quot;|&#8220;|&#8221;/gi, '"').replace(/&#39;|&#8217;|&#8216;|&apos;/gi, "’")
  .replace(/\s+/g, " ").replace(/ ([?!.,;:])/g, "$1").trim();

// The first real picture in an item's HTML (NPR puts its photo in content:encoded).
// Skips tracking pixels (1×1, or "pixel"/"tracking"/"beacon" in the address) and
// anything not https. Pure.
function imageFromHtml(html) {
  const raw = String(html || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"');
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const tag = m[0];
    const src = (tag.match(/\bsrc=["']([^"']+)["']/i) || [])[1];
    if (!src) continue;
    const url = src.replace(/&amp;/gi, "&").trim();
    if (!/^https:\/\//i.test(url)) continue;
    if (/\b(?:width|height)=["']?1["'\s>/]/i.test(tag)) continue;
    if (/pixel|tracking|beacon|\/1x1\b|spacer/i.test(url)) continue;
    return url;
  }
  return "";
}

// RSS 2.0 or Atom → [{ url, title, description, image, publishedAt }]. Pure.
function parseFeed(xml) {
  let doc;
  try { doc = parser.parse(String(xml || "")); } catch { return []; }
  const rssItems = arr(doc?.rss?.channel?.item);
  const atomEntries = arr(doc?.feed?.entry);
  const out = [];
  for (const it of rssItems) {
    const media = arr(it["media:content"]).find((m) => m?.["@_url"]) || arr(it["media:thumbnail"])[0] || arr(it.enclosure).find((e) => /^image\//.test(e?.["@_type"] || "image/"));
    out.push({
      url: text(it.link) || text(it.guid),
      title: stripHtml(text(it.title)),
      description: stripHtml(text(it.description)),
      image: media?.["@_url"] || imageFromHtml(text(it["content:encoded"])) || imageFromHtml(text(it.description)),
      publishedAt: text(it.pubDate) || text(it["dc:date"]),
      categories: arr(it.category).map((c) => (c && typeof c === "object" ? c["@_domain"] || "" : "")).filter(Boolean)
    });
  }
  for (const e of atomEntries) {
    const link = arr(e.link).find((l) => !l?.["@_rel"] || l["@_rel"] === "alternate") || arr(e.link)[0];
    out.push({
      url: link?.["@_href"] || text(link),
      title: stripHtml(text(e.title)),
      description: stripHtml(text(e.summary) || text(e.content)),
      image: arr(e["media:thumbnail"])[0]?.["@_url"] || arr(e["media:content"])[0]?.["@_url"] || imageFromHtml(text(e.content)) || imageFromHtml(text(e.summary)),
      publishedAt: text(e.published) || text(e.updated)
    });
  }
  return out;
}

// One feed item → a News card (same shape and id as the email intake), or null if
// it isn't an article of this paper or is too old. Pure.
function cardFromItem(item, feed, nowMs = Date.now()) {
  const source = FEED_SOURCES.find((s) => s.paper === feed.paper);
  if (!source) return null;
  const hit = String(item.url || "").trim().match(source.articleRe);
  if (!hit) return null;
  const c = Links.canonicalizeArticleUrl(hit[0]);
  if (!c) return null;
  // No date at all → skip: freshness can't be judged, and dating it "now" would
  // re-admit it every few days for as long as the feed lists it.
  const t = Date.parse(item.publishedAt || "");
  const publishedAt = Number.isNaN(t) ? Links.dateFromUrl(c.url) : new Date(t).toISOString();
  if (!publishedAt) return null;
  if (!Links.isFresh(publishedAt, nowMs)) return null;
  // "Here’s the latest." (NYT live-blog updates) → "Live: <the blog>".
  const fixed = Titles.fixFeedTitle({
    title: String(item.title || "").replace(source.titleSuffixRe, "").trim(),
    subtitle: String(item.description || "").trim(),
    url: c.url
  });
  const title = fixed.title;
  if (!title) return null;
  const subtitle = fixed.subtitle;
  return {
    id: Links.seenId(c.key),
    url: c.url,
    title: title.slice(0, 300),
    subtitle: subtitle && subtitle !== title ? subtitle.slice(0, 500) : "",
    image: /^https:\/\//i.test(item.image || "") ? item.image : "",
    paper: feed.paper,
    source: source.name,
    section: (feed.paper === "startribune" && stribSection(item.categories)) || Links.sectionFor(c.url, { section: feed.label }, feed.paper),
    publishedAt,
    discoveredAt: new Date(nowMs).toISOString()
  };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

async function fetchFeed(feed, { fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs); // covers the body read too
  try {
    const res = await fetchImpl(feed.url, { signal: ctrl.signal, headers: { "user-agent": UA, accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" } });
    if (!res.ok) return { status: res.status, items: [] };
    const body = await Promise.race([
      res.text(),
      new Promise((_, reject) => ctrl.signal.addEventListener("abort", () => reject(Object.assign(new Error("timeout"), { name: "AbortError" })), { once: true }))
    ]);
    const items = parseFeed(String(body).slice(0, 3_000_000)).slice(0, ITEMS_PER_FEED);
    return { status: res.status, items };
  } catch (e) {
    return { status: 0, error: e.name === "AbortError" ? "timeout" : String(e.message || e).slice(0, 120), items: [] };
  } finally {
    clearTimeout(timer);
  }
}

// Fetch the feeds of the given papers once; cards de-duplicated by id across feeds
// (an article is often in HomePage and its section feed). Returns cards per paper
// and per-feed status for the status row.
async function collectFeedCards(papers, { fetchImpl = fetch, nowMs = Date.now(), feeds = FEEDS, startDeadlineMs = START_DEADLINE_MS, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const wanted = feeds.filter((f) => papers.has(f.paper));
  const startedAt = Date.now();
  const results = await mapLimit(wanted, CONCURRENCY, (f) => (Date.now() - startedAt > startDeadlineMs
    ? { status: 0, error: "skipped (run deadline)", items: [] }
    : fetchFeed(f, { fetchImpl, timeoutMs })));
  const byId = new Map();
  const status = wanted.map((f, i) => {
    const r = results[i];
    let cards = 0;
    for (const item of r.items) {
      const card = cardFromItem(item, f, nowMs);
      if (!card) continue;
      cards++;
      const cur = byId.get(card.id);
      const teamKeys = [...new Set([...(cur?.teamKeys || []), ...(f.team ? [f.team] : [])])];
      // Prefer the copy with a real section (a section feed over HomePage).
      const keep = !cur || (cur.section === "more" && card.section !== "more") ? card : cur;
      byId.set(card.id, teamKeys.length ? { ...keep, teamKeys } : keep);
    }
    return { url: f.url, paper: f.paper, ok: r.status >= 200 && r.status < 300 && r.items.length > 0, status: r.status, items: r.items.length, cards, ...(f.team ? { team: f.team } : {}), ...(r.error ? { error: r.error } : {}) };
  });
  return { cards: [...byId.values()], status };
}

// ── The hourly job ───────────────────────────────────────────────────────────

const sbHeaders = (serviceKey, extra = {}) => ({ apikey: serviceKey, authorization: `Bearer ${serviceKey}`, accept: "application/json", "content-type": "application/json", ...extra });

// Every user with a sign-in status row → the papers they're signed in to.
async function loadSignedInUsers(serviceKey, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${SUPABASE_URL}/rest/v1/tableplan_states?id=like.mailnewssubs_*&select=id,state`, { headers: sbHeaders(serviceKey) });
  if (!res.ok) throw new Error(`sign-in rows read failed (${res.status})`);
  const rows = await res.json();
  return rows.map((r) => {
    const userId = String(r.id).replace(/^mailnewssubs_/, "");
    const papers = new Set([...Links.SIGNIN_PAPERS, "athletic"].filter((p) => Links.paperSignedIn(r.state?.papers || {}, p)));
    return { userId, papers };
  }).filter((u) => /^[0-9a-f-]{36}$/i.test(u.userId) && u.papers.size)
    // Someone who reads News (signed in to a paper) also gets the free papers.
    .map((u) => ({ userId: u.userId, papers: new Set([...u.papers, ...freePapers()]) }));
}

// The BBC / AP top-story headlines (_news-signals.js): read, never stored as
// articles. Returns the merged signals and per-feed status for the status row.
async function collectSignals({ fetchImpl = fetch, nowMs = Date.now(), timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const results = await Promise.all(Signals.SIGNAL_FEEDS.map((f) => fetchFeed(f, { fetchImpl, timeoutMs })));
  const lists = results.map((r, i) => Signals.signalsFromItems(r.items, Signals.SIGNAL_FEEDS[i], nowMs));
  const status = Signals.SIGNAL_FEEDS.map((f, i) => ({ url: f.url, paper: f.source, signal: true, ok: results[i].status >= 200 && results[i].status < 300 && results[i].items.length > 0, status: results[i].status, items: results[i].items.length, cards: lists[i].length, ...(results[i].error ? { error: results[i].error } : {}) }));
  return { items: Signals.mergeSignals(lists, nowMs), status };
}

// The feed list for this run: the papers someone is signed in to; for The
// Athletic, every league feed if anyone signed in to it has no favourites,
// otherwise only the favourites' team and league feeds.
function feedsForRun(users, interests) {
  const athleticUsers = users.filter((u) => u.papers.has("athletic"));
  const allHaveFavorites = athleticUsers.length > 0 && athleticUsers.every((u) => interests.get(u.userId)?.teams?.length);
  if (!allHaveFavorites) return FEEDS;
  const teams = [];
  for (const u of athleticUsers) for (const t of interests.get(u.userId).teams) if (!teams.some((x) => x.key === t.key)) teams.push(t);
  return [...FEEDS.filter((f) => f.paper !== "athletic"), ...athleticFeedsFor(teams)];
}

// Hourly: fetch, filter, insert; then, once the For you migration is in, tag the
// stories that were actually new (one AI call for everyone's new stories) and
// store each person's topics + rank for them.
const RUN_BUDGET_MS = 26_000; // scheduled functions get ~30 s

const TITLE_PAGE_CAP = 8; // article pages read per run to fix weak email titles

async function runFeedIntake(serviceKey, { fetchImpl = fetch, nowMs = Date.now(), store = require("./_news-store.js"), tagStories = Tags.tagStories, startedAt = Date.now(), fetchMeta = Links.fetchArticleMeta } = {}) {
  const users = await loadSignedInUsers(serviceKey, { fetchImpl });
  const forYou = users.length ? await store.forYouReady(serviceKey, { fetchImpl }) : false;
  const interests = forYou ? await store.loadInterests(serviceKey, users.map((u) => u.userId), { fetchImpl }).catch(() => new Map()) : new Map();
  const papers = new Set(users.flatMap((u) => [...u.papers]));
  const feeds = feedsForRun(users, interests);
  const [{ cards, status }, signals] = await Promise.all([
    papers.size ? collectFeedCards(papers, { fetchImpl, nowMs, feeds }) : { cards: [], status: [] },
    users.length ? collectSignals({ fetchImpl, nowMs }).catch(() => ({ items: [], status: [] })) : { items: [], status: [] }
  ]);
  // Write-only here (no read of the row): a run that got no headlines leaves the row alone.
  if (signals.items.length) await Signals.saveSignalsRow(serviceKey, { items: signals.items, checkedAt: new Date(nowMs).toISOString() }, { fetchImpl }).catch(() => {});
  const inserted = {};
  const fresh = new Map(); // userId → [cards actually inserted]
  for (const u of users) {
    const teams = interests.get(u.userId)?.teams || [];
    const mine = Rank.athleticForUser(cards.filter((c) => u.papers.has(c.paper)), teams);
    const ids = await store.insertArticles(serviceKey, u.userId, mine, "rss", { fetchImpl, returnIds: forYou });
    if (forYou) {
      // New this run, plus what the open check stored since the last run (it
      // stores stories without topics, so they are tagged here, once).
      const untagged = await store.untaggedRecentIds(serviceKey, u.userId, { fetchImpl, nowMs }).catch(() => []);
      const set = new Set([...ids, ...untagged]);
      fresh.set(u.userId, mine.filter((c) => set.has(c.id)));
      inserted[u.userId] = ids.length;
    } else inserted[u.userId] = ids;
  }
  let tagging = null;
  if (forYou) {
    const newCards = new Map();
    for (const list of fresh.values()) for (const c of list) newCards.set(c.id, c);
    const left = RUN_BUDGET_MS - (Date.now() - startedAt);
    const { byId, stats } = newCards.size && left > 6000
      ? await tagStories([...newCards.values()], { fetchImpl, deadlineMs: Date.now() + left - 4000 })
      : { byId: new Map(), stats: { requested: 0, tagged: 0, errors: newCards.size ? ["no time left"] : [] } };
    tagging = stats;
    for (const u of users) {
      const list = fresh.get(u.userId) || [];
      if (!list.length) continue;
      const interest = interests.get(u.userId) || Rank.normalizeInterest({});
      const matchTeams = interest.teams.length ? Rank.teamMatcher(interest.teams) : null;
      const ranked = list.map((c) => {
        const topics = Rank.storyFeatures(c, { ai: byId.get(c.id) || null, matchTeams, teamKeys: c.teamKeys || [] });
        const rankScore = Rank.scoreStory(topics, interest, { nowMs, publishedAt: c.publishedAt, leadAt: c.lead });
        return { ...c, topics, rankScore: rankScore == null ? -100 : rankScore };
      });
      await store.setTopics(serviceKey, u.userId, ranked, "rss", { fetchImpl }).catch((e) => { tagging.errors.push(String(e.message).slice(0, 80)); });
    }
  }
  // Weak titles (newsletter link text, live-blog stand-ins) get the feed's
  // headline, the live blog's, or the article page's (NEWS_TITLES_DESIGN.md).
  const titles = {};
  const rssById = new Map(cards.map((c) => [c.id, c]));
  for (const u of users) {
    const left = RUN_BUDGET_MS - (Date.now() - startedAt);
    if (left < 4000) break;
    titles[u.userId] = await Titles.repairTitles({
      userId: u.userId,
      rssById,
      getRows: (q) => store.getRows(serviceKey, q, { fetchImpl }),
      patchRow: (id, body) => store.patchRows(serviceKey, u.userId, [id], body, "", { fetchImpl }),
      fetchMeta: (url) => fetchMeta(url),
      metaCap: TITLE_PAGE_CAP,
      deadlineMs: Date.now() + left - 3000,
      nowMs
    }).catch((e) => ({ error: String(e.message || e).slice(0, 80) }));
  }
  // Pictures for stories whose feed had none (the Economist, the Star Tribune).
  let images = null;
  const imagesLeft = RUN_BUDGET_MS - (Date.now() - startedAt);
  if (users.length && imagesLeft > 9000) {
    images = await Images.fillImages(serviceKey, { fetchImpl, fetchMeta: (url) => fetchMeta(url), nowMs, deadlineMs: Date.now() + imagesLeft - 3000 })
      .catch((e) => ({ error: String(e.message || e).slice(0, 80) }));
  }
  await store.pruneArticles(serviceKey, { fetchImpl, nowMs });
  const summary = { runAt: new Date(nowMs).toISOString(), users: users.length, cards: cards.length, inserted, forYou, ...(tagging ? { tagging } : {}), titles, ...(images ? { images } : {}), signals: signals.items.length, feeds: [...status, ...signals.status] };
  // One small status row per run (no read): which feeds answered and how many items.
  await fetchImpl(`${SUPABASE_URL}/rest/v1/tableplan_states?on_conflict=id`, {
    method: "POST",
    headers: sbHeaders(serviceKey, { prefer: "resolution=merge-duplicates,return=minimal" }),
    body: JSON.stringify({ id: "newsfeeds_status", state: summary, updated_at: summary.runAt })
  }).catch(() => {});
  return summary;
}

// ── The check when News opens (NEWS_FRONT_PAGE_DESIGN.md §10) ─────────────────
// The hourly job can leave a breaking story up to an hour late. When someone
// opens News (or the app, whose dock ticker asks for the Front page) and nothing
// has checked in the last OPEN_CHECK_EVERY_MS, the papers' top feeds and the
// outside signals are read once, new stories are added for every News user, and
// the page that follows shows them.
//
// Bounded: at most one run per OPEN_CHECK_EVERY_MS across all users and devices
// (the `checkedAt` in the news_signals row, claimed before the feeds are read; the
// hourly job moves it too), five feeds, OPEN_CHECK_BUDGET_MS in all. It is only
// ever started by a person opening News; nothing schedules or repeats it.
const OPEN_CHECK_EVERY_MS = 10 * 60_000;
const OPEN_CHECK_BUDGET_MS = 3000;
const OPEN_CHECK_FETCH_MS = 2000;
// The papers' front feeds: NYT's home page, the Star Tribune's /rss/, NPR News.
const OPEN_CHECK_FEEDS = [FEEDS.find((f) => f.url.endsWith("/HomePage.xml")), FEEDS.find((f) => f.paper === "startribune" && f.label === ""), FEEDS.find((f) => f.paper === "npr" && f.label === "")].filter(Boolean);
const openCheckOff = () => /^(1|true|yes)$/i.test(String(process.env.NEWS_OPEN_CHECK_DISABLED || ""));
let lastOpenCheckSeen = 0; // this warm function's last known checkedAt (saves the row read)

async function runOpenCheck(serviceKey, { fetchImpl = fetch, nowMs = Date.now(), store = require("./_news-store.js"), startedAt = Date.now() } = {}) {
  if (openCheckOff()) return { ran: false, why: "off" };
  if (nowMs >= lastOpenCheckSeen && nowMs - lastOpenCheckSeen < OPEN_CHECK_EVERY_MS) return { ran: false, why: "recent" };
  const previous = await Signals.loadSignalsRow(serviceKey, { fetchImpl, nowMs, maxAgeMs: 0 });
  const checkedAt = Date.parse(previous.checkedAt || "") || 0;
  if (nowMs >= checkedAt && nowMs - checkedAt < OPEN_CHECK_EVERY_MS) { lastOpenCheckSeen = checkedAt; return { ran: false, why: "recent" }; }
  // Claim the slot first, so a second device opening News now doesn't run too.
  lastOpenCheckSeen = nowMs;
  const stamp = new Date(nowMs).toISOString();
  await Signals.saveSignalsRow(serviceKey, { checkedAt: stamp, previous }, { fetchImpl });
  const users = await loadSignedInUsers(serviceKey, { fetchImpl });
  if (!users.length) return { ran: true, inserted: 0 };
  const papers = new Set(users.flatMap((u) => [...u.papers]));
  const [{ cards }, signals] = await Promise.all([
    collectFeedCards(papers, { fetchImpl, nowMs, feeds: OPEN_CHECK_FEEDS, timeoutMs: OPEN_CHECK_FETCH_MS }),
    collectSignals({ fetchImpl, nowMs, timeoutMs: OPEN_CHECK_FETCH_MS }).catch(() => ({ items: [] }))
  ]);
  if (signals.items.length) await Signals.saveSignalsRow(serviceKey, { items: signals.items, checkedAt: stamp }, { fetchImpl }).catch(() => {});
  let inserted = 0;
  for (const u of users) {
    if (Date.now() - startedAt > OPEN_CHECK_BUDGET_MS) break;
    const mine = cards.filter((c) => u.papers.has(c.paper));
    if (!mine.length) continue;
    const ids = await store.insertArticles(serviceKey, u.userId, mine, "rss", { fetchImpl, returnIds: true });
    inserted += ids.length;
    if (!ids.length) continue;
    store.resetFrontMemo(u.userId);
    // No topics or rank here: the next hourly run finds these rows untagged
    // (store.untaggedRecentIds) and tags them like any new story, AI included.
    // Until then For you lists them last (rank_score nulls last).
  }
  return { ran: true, inserted, signals: signals.items.length };
}
const resetOpenCheck = () => { lastOpenCheckSeen = 0; };

module.exports = {
  stribSection,
  FEEDS, FEED_SOURCES, NPR_SOURCE, OPEN_CHECK_FEEDS, OPEN_CHECK_EVERY_MS, collectSignals, runOpenCheck, resetOpenCheck,
  parseFeed, imageFromHtml, cardFromItem, collectFeedCards, loadSignedInUsers, runFeedIntake,
  athleticLeagueFor, athleticSlugCandidates, athleticFeedsFor, feedsForRun
};
