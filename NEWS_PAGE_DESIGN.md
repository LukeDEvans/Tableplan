# News page — Design (Intent / Spec / Plan)

**Status:** decided 2026-10-06 (owner, Q1–Q8 below). Builds on
[NEWS_INTAKE_DESIGN.md](NEWS_INTAKE_DESIGN.md), the email → article-card pipeline
shipped 2026-09-27. Proposal page with an interactive mockup:
https://claude.ai/artifact/LPkBhoL4mGeNmq9CW1WT4a (private to the owner).

## 1. Intent

A top-level **News** page, alongside Mail, Calendar and Finance, that compiles every
article linked in the newspapers the owner subscribes to into one paper, filtered by
section like a newspaper.

- Articles come from **email only** (the existing intake), not RSS.
- They land on **News** instead of the Media bell. The Media bell goes back to a
  placeholder that does nothing.
- Each article has a **⋯ menu**. **Send to Media** saves it to Media → Publications,
  as Mail's ⋯ → Send to Media does for an email.
- In Media's Playlist settings, the per-paper tiles become **one Publications tile**.
- **Scores** is its own section, one swipe right of the Front page (owner,
  2026-11-20; it was a tab of Sports from 2026-10-07: [SPORTS_SCORES_DESIGN.md](SPORTS_SCORES_DESIGN.md)).
  **Sports** holds only its stories, after Culture. News fills its window edge to
  edge (no margin inside the border), and the top-left ☰ (Saved) turns into a square
  ‹ while Scores has a page to go back to.

## 2. Decisions (2026-10-06)

| # | Question | Decision |
|---|---|---|
| Q1 | What proves a subscription? | **A signed-in session** (subscriber cookie). §4. |
| Q1b | Star Tribune has no sign-in support | **Add a Star Tribune sign-in field.** |
| Q2 | Which papers? | **NYT, Economist, Star Tribune, The Athletic.** |
| Q3 | What leads the Front page? | **Newsletter leads**: the first article linked in each paper's main newsletter, then newest first. |
| Q4 | Newsletter briefings on News? | ~~Yes, on News and Media.~~ **Superseded (owner, 2026-10-16): Listen only.** News has no Briefings view, and Saved leaves them out. |
| Q5 | ⋯ menu | **Send to Media, Open, Listen, Share, Hide.** |
| Q6 | How long articles stay | **3 days.** |
| Q7 | Playlist Publications tile | **One tier for all papers.** Per-paper tiers collapse to the highest. |
| Q8 | Home position | **All Home buttons alphabetical**, so News lands between Media and Recreate. |

## 3. Layout

Same shell as Mail and Media: top bar (sidebar toggle, and since 2026-11-29 a search button on the right with the section title between them), a **sidebar
directory**, content on the right. Coloring takes after Weather's hero moods.

- **Sidebar:** Front page · Briefings · Sent to Media · *Sections* (each with a color
  dot and unread count) · *Papers* (one filter per paper; a paper whose sign-in
  lapsed shows "Sign in again").
- **Section colors:** each section owns a two-stop gradient with light and dark
  values, like `--wx-sky1/2`. Shown on the lead card, as a band on each story card,
  and as the sidebar dot.
- **Content:** a large gradient lead card for the selected view, then story cards
  in a responsive grid (one column at 360 px). The Front page also shows a
  Briefings strip.
- **Phone:** the sidebar is hidden and opens as an overlay from the menu button,
  as in Mail and Media.

Sections (one shared list; empty sections are hidden, anything unmapped → **More**):
Front page, World, U.S., Politics, Minnesota, Business, Science & Health, Opinion,
Culture, Sports, More. Mapping:

| Section | NYT (URL path after date) | Economist (URL section) | Star Tribune (`article:section`) | Athletic |
|---|---|---|---|---|
| World | `world` | europe, asia, china, middle-east-and-africa, the-americas, international, britain | World | |
| U.S. | `us` (not politics) | united-states | Nation | |
| Politics | `us/politics`, `upshot` | | Politics | |
| Minnesota | | | Local, Minneapolis, St. Paul, Minnesota | |
| Business | `business`, `technology`, `realestate`, `your-money` | business, finance-and-economics | Business | |
| Science & Health | `science`, `health`, `climate`, `well` | science-and-technology | Health, Science | |
| Opinion | `opinion` | leaders, letters, by-invitation | Opinion | |
| Culture | `arts`, `books`, `movies`, `style`, `t-magazine`, `theater`, `travel`, `dining` | culture | Variety, Arts, Food | |
| Sports | `sports` | | Sports | everything |

The Star Tribune labels are **inferred** and must be checked against live mail
(the meta tag is newly captured; unknown labels fall to More, never dropped).

## 4. Subscription gate (Q1)

**Observed in code (2026-10-06):** subscriber cookies live in the personal media
section (`u-<user>` → `media.articleSync`: `nytCookie`, `economistCookie`). Today
they are used **only** by `sync-saved-articles.js` to pull each paper's saved list.
`fetch-article.js` does **not** send them, so the Media reader does not load
paywalled text through the sign-in. (The proposal page said it did; that was wrong.)

So "signed in" is checked with the saved-list pages the sync already uses:

- **NYT** (`/saved`, existing logged-out markers) and **Economist**
  (`/for-you/bookmarks`; logged out = redirected to a login page or a login marker
  in the page). The Athletic follows the **NYT** sign-in (an NYT product; *to
  verify* against a real Athletic email).
- **Star Tribune:** a new `stribCookie` field. No known check page yet, so a saved
  Star Tribune sign-in counts as signed in but is shown as **unverified**.
- **Status row** `mailnewssubs_<user>` (service-role only, like the other news
  rows): `{ papers: { nyt: { status, checkedAt }, … } }` with status
  `signed-in | unverified | expired | none`.
- **When checked:** when a sign-in is saved or cleared in Settings, and when News
  opens if the last check is over 24 h old. Never on a timer. A network error keeps
  the previous status; only an explicit logged-out answer marks it **expired**.
- **iPhone app (2026-10-07):** the reader signs in to each paper inside the app
  (Sync Settings → Sign in; `ArticleReaderPlugin` login sheet), and the phone works
  out the status itself (`news-device-signin.js`): the paper's session cookie is
  present (`NYT-S`, `blaize_session`; the plugin returns cookie **names** only), or,
  without it, the same subscriber page loads without landing on a login page. Star
  Tribune is **unverified** once its sheet has been used. The app sends
  `verifyNewsSignIns { deviceStatus: { nyt, economist, startribune } }`: a status,
  never a cookie. The server (`verifySignIns`) counts a paper as signed in when
  either the pasted cookie or the phone says so; a phone-reported entry carries
  `via: "device"` and `deviceAt`, and a call that says nothing about a paper (a
  browser saving another paper's cookie) leaves it alone. A phone that was signed in
  and now isn't reads **expired**. Checked when a sheet closes, on Sign out, and when
  News opens with a phone report over 24 h old (at most once per 6 h per app run).
  The server takes the phone's word (ISSUES.md).
- **Banner:** the Front page prompt shows whenever no paper is signed in, including
  when nothing has ever been checked (it used to hide for "unknown", which is the
  permanent state of a device with no sign-in saved).
- **Gate:** the mail sweep collects a paper's links only if its Mail AI toggle is on
  **and** its status is `signed-in` or `unverified`. It reads the tiny status row once
  per sweep. A paper that lapses stops adding articles; what's on News stays until it
  ages out.

## 5. Server

- `_news-links.js`
  - `FRESH_DAYS` 7 → **3** (Q6). Pending cards prune at the same age. Seen record stays 30 days.
  - `parseArticleMeta` also captures `article:section`.
  - `sectionFor(url, meta, paper)` (pure) per §3; each card carries `section`.
  - **The Athletic** source: sender `theathletic.com` or display name "The Athletic";
    links `nytimes.com/athletic/…` and `theathletic.com/…`. NYT emails that link
    Athletic articles produce cards with `paper: "athletic"`. New Mail AI toggle
    `athleticNewsLinks`, on by default like the other papers (owner, 2026-09-29;
    the sign-in gate still applies). Athletic newsletters are also converted into
    listenable briefings by the existing generic path (Haiku, ~1–3/day). Athletic
    links inside ordinary NYT emails are not collected (one source per email).
  - **Lead flag (Q3):** in a *main newsletter* email (one the briefing conversion
    accepts, or a long non-alert Athletic newsletter), the first article in document
    order gets `lead: <ISO>`. If that article is already on News, the merge marks the
    existing card instead.
  - Cards gain `readAt` and `sentAt`; Hide removes the card.
- `gmail.js` actions (session-authenticated, like the existing ones):
  - `newsFeed` → `{ articles, signIns }`.
  - `updateNews { decisions: [{ id, decision: send|hide|read|unread }] }`, batched by
    the client. `send` saves to Media → Publications (the existing accepted-article
    record) and sets `sentAt`; the card stays on News showing "In Media".
  - `verifyNewsSignIns` → runs §4 checks, writes the status row, returns `signIns`.
  - `pendingNews` / `resolveNews` stay for older cached clients.
- No polling, no new scheduled job, no AI calls, no DB migration, no
  `STATE_SCHEMA_VERSION` bump.

## 6. Client

- New module **`news-ui.js`** — `createNewsModule(deps)`. `app.js` keeps only
  `showNewsApp`, the Home/menu buttons, the `"news"` area and the module wiring
  (factory instantiated with deferred-thunk deps, per the boot-safety guard).
- **Feed** read on page open (at most once a minute) and on the refresh button.
  Read/Send/Hide are queued and flushed as one `updateNews` call (1.5 s idle, on
  leaving the page, on `visibilitychange`).
- **Briefings** (`state.savedArticles` with id `news-*`) are not shown in News
  (2026-10-16); they appear only in Listen's queue.
- **⋯ menu:** Send to Media (optimistic local add, same id as the server's copy),
  Open (adds to Media if needed and opens the Media reader), Listen (adds and
  starts the article's text-to-speech), Share (native share sheet, else copy link),
  Hide.
- **Home:** every Home button in alphabetical order.

## 7. Media changes

- The Media bell (`mediaNotificationsBtn`) returns to a do-nothing placeholder.
  `news-notif-ui.js` and its test are removed; `swipe-deck.js` stays (recipe deck).
- The Playlist tier board shows one **Publications** tile. Stored as
  `publicationTiers = { all: n }`; per-paper keys are collapsed to the highest tier
  on first open and ignored by the playlist once `all` is set.
- Settings → sync: a **Star Tribune** sign-in field next to NYT and Economist.

## 8. Plan

1. **Server:** sections, Athletic, lead flag, 3-day retention, feed actions, sign-in
   status + gate. Fixture tests per paper.
2. **News page:** `news-ui.js`, nav area, Home alphabetical, 360 px.
3. **Media:** bell placeholder, remove `news-notif-ui.js`, Publications tile,
   Star Tribune sign-in.
4. **Sports scores:** done — SPORTS_SCORES_DESIGN.md.

Each phase: `npm test`, `npm run check:boot`, browser check. Deploy gated on the owner.

## 9. Acceptance

1. A NYT email with 12 article links → ≤12 cards on News, each with a section; no
   card older than 3 days ever appears.
2. With the NYT sign-in expired, NYT emails add nothing; the sidebar shows "Sign in again".
3. The Morning's first linked story is the Front page lead.
4. Send to Media → the article is in Media → Publications under its paper and the
   card shows "In Media" on every device. Hide → gone and never back.
5. The Media bell does nothing. The Playlist board has one Publications tile.
6. Home buttons are alphabetical; News opens; layout fits at 360 px; boot is clean.

## 10. Expanded intake: every section via RSS (owner, 2026-10-06)

News is now a major part of the app, so it takes **every section of all four papers**,
not only articles linked in emails. Email intake keeps running alongside (it supplies
newsletter leads and briefings). A personalized feed (ranking by your interests) is
the next step ([NEWS_RANKING_DESIGN.md](NEWS_RANKING_DESIGN.md), proposed 2026-10-27);
this section only widens the intake.

**Storage moved to a table** — `news_articles` (`migrations/2026-10-06-news-articles.sql`,
service-role only, PK `user_id, id`). Kept in the old `mailnews_<user>` JSONB row,
~1,000 live stories would have meant downloading the whole list on every open and
rewriting it on every tap (~1 GB/month of Supabase egress). As rows:

| Path | Cost |
|---|---|
| Hourly feed job | ignore-duplicate insert, `return=minimal` (no response body) |
| Open a view | one page (≤150) of the shown columns + one `news_counts` RPC |
| Read / send / hide | PATCH of just those rows, batched |
| Prune | one DELETE per hour of rows past 4 days (hidden tombstones included) |

Estimated well under 100 MB/month. `mailnews_` rows are no longer written; the
migration imports their cards once. `mailnewsseen_` (email dedup) and `mailnewssubs_`
(sign-in status) are unchanged.

**Feed job** — `netlify/functions/news-feeds.js`, hourly at :07 (netlify.toml).
`_news-feeds.js` lists every section feed (NYT `rss.nytimes.com/…/<Section>.xml`, The
Economist `/<section>/rss.xml`, the Star Tribune's Arc XP and legacy feeds, The
Athletic `/athletic/rss/<league>/`), fetches only the papers some user is signed in
to (16 at a time, 6 s timeout), de-duplicates across feeds (a section copy beats
HomePage), keeps only fresh article URLs, and inserts per user for that user's
signed-in papers. RSS is gated by sign-in only, not by the Mail AI email toggles.

**Unverified:** the feed URLs couldn't be fetched from the build environment
(egress-blocked). Each run writes `newsfeeds_status` (`tableplan_states`) with every
feed's HTTP status, item count and accepted-card count. After the first deploy, read
that row and remove dead URLs. The Star Tribune is the least certain.

**Client** — each view loads its own page from the server (`newsFeed { view, before,
q }`), counts come from the server, "Load more" pages on, search is server-side.

## Section header and Saved sidebar (owner, 2026-11-20)

- **Header.** One section title, centered on the window and pinned above the stories
  (it sits outside `.news-scroll`). The neighbouring sections' names show faintly at
  the edges and step to them when tapped. A swipe on the header (touch: a mostly
  sideways drag of 40 px+; laptop: a sideways two-finger swipe; or ←/→) changes
  section; a tap on the title opens the list of sections — the page menu's look —
  with the papers at its foot. The "N stories · N unread" line is gone (a search still
  says what matched; For you keeps its "What News has learned" link).
- **Order** (`headerViews`): (For you, until the server blends it into the Front page —
  NEWS_FRONT_PAGE_DESIGN.md §12) · **Front page** (default) · Sports · World · U.S. ·
  Politics · Minnesota · Business · Science & Health · Opinion · Culture · More. A swipe
  left from the Front page goes to Sports; For you sits one swipe right of it. The order
  is a cycle (owner, 2026-12-01): past the last section the first comes round again,
  so swiping one way never stops. Every section is always in the order, so swipes are predictable.
- **At the foot of the window (owner, 2026-12-01).** The header row — ☰/‹, the section
  title and search — sits along the bottom of News's window in both layouts (easier to
  reach one-handed); the Saved list fills the window above it and the section list opens
  upward.
- **Sidebar = Saved.** The sections and papers left the sidebar; it now holds the
  Saved list (the former Saved view, which is gone — old links to it open the
  sidebar). Closed by default on every screen; the menu button slides it in over the
  page; a tap beside it, ×, Escape or opening an article closes it. The desktop icon
  rail no longer applies to News.
- Client only (news-ui.js, styles.css, index.html): reaches the iPhone by TestFlight.
  Checks: `test/news-section-header.test.js`, `scripts/qa-news-header.mjs`.

## Opening an article like an email (owner, 2026-12-14)

"News articles load a little slowly. Could we have them load similar to emails, so the important parts at the
beginning show up right away and the rest loads before the user would even notice?"

**Where the time went.** On the iPhone, NYT / Economist / Star Tribune articles are read in a hidden web view
signed in as the owner (`ArticleReaderPlugin.swift`). It read the page only after `didFinish`, when every ad, tracker
and image had loaded, plus a 1.5 s wait, and often a retry after that. Until then the reader showed "Fetching…".
Other sites (and the laptop) wait on the `fetch-article` function. A story already opened loads from the
on-device content store at once, and that hasn't changed.

**Now, in three steps, each painted over the last:**

1. **At once:** the title and byline (already there), plus the News card's picture, its subtitle and a quiet
   "Loading the article…" line.
2. **Early text (iPhone):** the plugin starts reading the page as soon as it begins arriving (`didCommit`),
   every 0.5 s, and sends each read that has grown as `extractPartial`. The first paragraphs show while the
   page is still loading, with "Loading the rest…" under them. They're never stored and aren't wrapped for
   Listen yet.
3. **The whole article:** painted in place. Whatever paragraph the reader was looking at stays put, even when
   the final title is a different length. If the rest fails, the early text stays and the line says why.

The final answer from the phone is exactly what it was before (same timing, same narration search), so
Listen and The Economist's audio are untouched. The card's picture stays on top whenever the text has none of
its own (display only).

**Checks:** `npm run qa:reader-fast-open` (13, at 360 px, a slowed fetch, early text injected),
`test/news-reader-early-text.test.js` (request-id routing, older builds, a throwing handler), the full suite,
`qa:mail-articles`, and the boot check. **Not verified here:** the plugin's early reads on a real iPhone
against the real papers (no iOS WebKit in this environment; the Swift is compiled in CI).

## Decision history (moved from .claude/agents/news.md 2026-12-15)

The News agent's dated decisions and scope notes, moved here verbatim when the agent became a code map. The agent keeps only the rules that still constrain a change.

**App links (owner, 2026-10-27; APP_LINKS_DESIGN.md):** ⋯ → **Open in <paper> app** opens the story's own link (the paper's app claims it) and counts as reading it; offered only when the link is on the paper's own domain (`out-catalog.js` `paperHandoff`), never for a newsletter's click tracker. `handOff` is injected from app.js.

**Star Tribune sections come from each item's `<category domain>` tags** (2026-11-17, `stribSection` in `_news-feeds.js`): the new site only offers top-level feeds (`/rss/` and local, business, sports, opinion, variety, outdoors, things-to-do); politics, nation, world and health have no feed of their own.

**Articles open like emails (owner, 2026-12-14 — "the important parts at the beginning show up right away and the rest loads before the user would even notice"):** opening an article with no text yet goes through three steps, each painted in place over the last. **(1) At once:** the News card's picture, its subtitle and a "Loading the article…" line (`articleLoadingPreviewHtml`). **(2) Early text, iPhone only:** given a `requestId`, the ArticleReader plugin reads the paper's page every 0.5 s from the moment it starts arriving (`didCommit`; at most 40 reads), until it has as much as the final answer needs. Each read that has grown goes out as `"extractPartial"` and becomes `showArticlePartial`: shown, never stored, not word-wrapped. `extractWithPartial` routes events by request id through one shared listener, and older builds fall back to a plain extract. The final answer (didFinish + 1.5 s, the narration search) is unchanged. **(3) The whole article:** `refreshOpenArticleText` repaints the body, title and byline while keeping the paragraph the reader was looking at in the same place (it measures the text's shift from a changed title). If the rest fails after early text, the text stays and the line gives the reason. The card's picture stays on top whenever the text has none of its own (`withArticleLeadPhoto`; shown only). QA: `npm run qa:reader-fast-open`.

**Photos in the reader (owner, 2026-12-13 — articles opened from an email showed no photos):** both extractors keep the article's pictures as `<figure class="article-photo"><img>` — in place among the paragraphs when found inside the article (largest srcset entry, lazy-load attributes; logos, icons, ads, tiny, SVG and http images skipped; at most 8), else the page's og:image on top. Never any text in them (no captions), so the spoken text, word highlighting and the TTS cache key are unchanged. The server path only when asked (`extractArticleFromHtml(…, { photos: true, baseUrl })`, from `fetch-article`; the Dutch reader and imports stay text-only). The reader loads them lazily with no referrer and drops one that won't load (`prepareArticlePhotos`).

**Already read? (owner, 2026-12-13; MAIL_ARTICLE_LINKS_DESIGN.md §7):** adding an article — an email link's long-press Save to News / Add to Listen, the Articles sheet's +, a story's ⋯ Save — that Liv has a read record for shows "… · You read this on Dec 3" with **Remove**. Records: `news-read-record.js` (Listen/Saved marks + `news_reads` via `gmail.js` `newsReadAt`); each read is also kept for good as one slim row in `news_reads` (story id, date, address, headline; written in `applyDecisions`), since `news_articles` rows go after ~5 days. A read article added again gets a fresh id so the union-merged read marks don't hide it.

**Story pictures and long-press (owner, 2026-12-12):** News shows each story's picture.
Feeds give it where they can (`media:*`, enclosure, or the first real `<img>` in
`content:encoded`/description — NPR); the hourly job reads up to 12 pages a run for an
og:image for the rest (the Economist, the Star Tribune), `image = ""` once tried. A
long-press (or right-click) on a story opens its ⋯ menu (Save first). An article link in
an email gets **Save to News** at the top of its long-press menu (web + `LinkOutPlugin.swift`).
- **College teams are per sport** (2026-11-20): each college league is its own team
  scope (`ncaaf`/`ncaam`/`ncaah`/`ncaaw`); old `college` favorites expand on read
  (`expandLegacyFavorite`) and pick up provider ids later (`fillFavoriteRefs`).
  `teamsForServer` collapses them back to one `college:` school for News ranking.
  Use `teamLabel` wherever a college team is named (SPORTS_SCORES_DESIGN.md §3a).

### Your scope (edit these)
- **`news-ui.js`** — `createNewsModule(deps)` (instantiated in app.js as `_news`):
  the page shell (top bar; a centered **section header pinned below the stories, at the window's foot** —
  swipe it, ←/→ or a sideways trackpad swipe to change section, tap it for the menu of
  sections with papers and "What News has learned" at its foot; a **sidebar that is
  only the Saved list**, opened over the page by the menu button), story lists and the story ⋯ menu (**Save, Open, Listen, Share,
  More like this, Less like this, Mute topic, Hide** — the middle three only once the
  server has For you), For you's "What News has learned" view, Sync Settings for paper sign-ins, and the mount for the injected `saved`
  interface. Pure helpers are exported top-level (`articlesForView`,
  `arrangeFront`, `isNewsletterBriefing`, `paperStatus`, `applyLocalDecisions`, `headerViews`,
  `stepView`, `swipeStep`, …) and tested in `test/news-ui.test.js` and
  `test/news-section-header.test.js`.
- **Scores** (News → Scores): `scores-ui.js` (`createScoresModule`,
  mounted by News through the injected `scores` interface into `#newsScoresMount`;
  News's `showScores()` opens it; `canGoBack` / `goBack` / `onNavChange` drive the
  top-left ‹), `sports-model.js` (pure
  league catalog, canonical Game/Team, favorites, arrangement — shared with the server),
  `netlify/functions/scores.mjs` with adapters `_scores-espn.mjs` /
  `_scores-thesportsdb.mjs` behind `_scores-providers.mjs`.
- **Dock ticker:** `news-ticker.js` (`createNewsTickerModule`, `_newsTicker` in app.js)
  — the strip along the top of the bottom dock (`#dockTicker`, a third of the dock's
  height). It reads only through News (`tickerLeads` — a one-row Front page request at
  most every 15 min, or the Front page News already loaded; `openStory`) and Scores
  (`getBoard` — the same CDN-cached scoreboard request as the view; `showGame`). Pure
  helpers tested in `test/news-ticker.test.js`; browser check `npm run qa:ticker`.
- **Paper sign-ins on the phone:** `news-device-signin.js` (the phone checks sign-in
  status and reports **only a status, never a cookie**, via `verifyNewsSignIns`),
  `article-native-reader.js` + `ios/App/App/ArticleReaderPlugin.swift` (full
  subscriber articles read on the phone). Native changes ship only via TestFlight.
- **Paper sign-in by email and password** (owner, 2026-12-15; PAPER_AUTO_SIGNIN_DESIGN.md):
  `news-auto-signin.js` + `ArticleReaderPlugin.swift` (`autoSignIn`, `PaperSignInJob`,
  `PaperLoginKeychain`). Sync Settings' Sign in opens an email + password form; Liv signs
  in in a hidden page (login passed as script arguments, isolated world, main frame, the
  paper's own hosts only), and the page slides up only when the site needs the owner.
  Decisions: **silent re-sign-in** from a Keychain copy (this device, after first unlock,
  no Face ID), at most once a day per paper, never after Sign out; a background failure
  shows a red ! in Sync Settings (plus News's expired banner); the login is saved to
  **Personal** Passwords (`documents/ui.js` `saveSiteLogin`), with a warning when the
  password is used on other sites. One Dow Jones login signs in to all three papers.
  Page script checked in Chrome by `npm run qa:paper-signin` (`--dist` for the build).
- **Reader + Saved, hosted here:** the reader panel (`#articleReaderPanel`, beside
  `#newsContent`) and the Saved view (`#articleListPanel`, parked in
  `#newsSavedParking` when not shown). The **data and reader logic stay in app.js /
  the media section** (decision 3: storage doesn't move) — `openArticleFrom`,
  `closeArticleReader`, `showArticleInReader`, `savedArticles`. Return-to-origin is
  `reader-return.js` (pure, `test/media-reader-return.test.js`).
- **Server:** `gmail.js` actions `newsFeed` / `updateNews` / `verifyNewsSignIns`;
  `_news-store.js` (the relational `news_articles` table, service role only),
  `_news-links.js` (links from newspaper emails, shared redirect cache),
  `_news-feeds.js` + `news-feeds.js` (hourly RSS intake, The Athletic's team feeds),
  `_news-rank.js` (pure For you ranking: features, weights, scoring, arrangement),
  `_news-tags.js` (Haiku 5.5 topic tags for new stories), `_news-titles.js` (telling
  real headlines from newsletter link fragments; the hourly title repair), `_news-images.js`
  (the hourly picture fill: og:image for stories whose feed has none, tried once each), `_news-articles.js`
  (newsletter → listenable article), and the article intake/fetch functions
  `fetch-article.js`, `save-article.js`, `save-page-articles.js`, `scan-article.js`,
  `save-sync-cookie.js`, `sync-saved-articles.js`.
- **`app.js`:** `showNewsApp`, the `_news = createNewsModule({...})` wiring, and the
  reader/Saved sections. Search: `showNewsApp`, `_news`, `openArticleFrom`,
  `closeArticleReader`, `savedArticles`.
- **Data:** stories live server-side in `news_articles` (3-day window); a view is read
  one page at a time. Client state: `savedArticles` (Saved, minus the `news-*`
  newsletter briefings, which only Listen shows), `articleSync`, `articleSortOrder`, `readArticleIds`,
  `articleReadDates`, `articleHistory` (all in the `media` section);
  `state.sportsPrefs` (favorites, leagues, order — per user, `recreate` section).
  Scores themselves are never stored.

### The owner's decisions (keep them)
- **Dow Jones bundle (owner, 2026-12-14; DOW_JONES_NEWS_DESIGN.md):** WSJ (`wsj`), Barron's
  (`barrons`) and MarketWatch (`marketwatch`) are papers like the others — email intake toggles,
  hourly feeds (WSJ, MarketWatch; Barron's has none), one phone sign-in each, the subscriber reader,
  paper-app hand-off. A new paper needs `news_articles_paper_check` widened in a migration first.
- **(2026-12-13) Remove after Save is an `unsend`**: news-ui.js `unsend(id)` drops a queued
  save or sends `{ decision: "unsend" }` alone (never retried — an older server 400s);
  `_news-store.js` `applyDecisions` clears `sent_at`.
- **Titles are real headlines (owner, 2026-10-28; NEWS_TITLES_DESIGN.md):** a story's
  title is never the bit of newsletter text that happened to be linked ("your most
  pressing questions"). Email intake uses the page's headline, else headline-like link
  text, else the URL slug; the hourly job (`news-feeds`) then upgrades weak titles from
  the feeds, the live blog's own headline, or the article page (8 page reads a run at
  most). NYT live-blog "Here’s the latest." items read "Live: <blog>".
- **Newsletter briefings run on Claude Haiku 5.5 (2026-10-28):** `_news-articles.js`
  `NEWSLETTER_MODEL`, one pass, effort low, 16k token cap. Haiku 5.5 rejects prefill and
  sampling parameters (`_claude.js` skips continuation for it) and can refuse; a refusal
  fails the conversion so the mail-jobs attempt cap bounds retries.
- **Front page top stories (owner, 2026-11-13; NEWS_FRONT_PAGE_DESIGN.md):** the Front
  page leads with the biggest events of the last day, not with newsletter leads.
  `_news-front.js` (pure) groups the pool into events by shared headline words and
  scores them (stories, recency, papers, live blog, breaking, section);
  `_news-store.js` `loadFeedPage` sends the top stories first with a `lead` time that
  encodes their order and strips `lead` from every other Front page card, because
  installed apps and the dock ticker show `lead` cards first. Don't put `lead` back
  on other Front cards. Kill switch: `NEWS_FRONT_RANK_DISABLED=1`.
- **NPR is a paper; the BBC and AP are signals only (owner, 2026-11-14; NEWS_FRONT_PAGE_DESIGN.md
  §9–§11):** NPR needs no sign-in and goes to every News user (`FEED_SOURCES` / `FREE_PAPERS`
  in `_news-feeds.js`; `free: true` in `NEWS_PAPERS`). BBC and AP headlines are read by
  `_news-signals.js` into the `news_signals` row and only shape the Front page ranking:
  **never store or show them as stories.** Opening the Front page runs `runOpenCheck` (five
  feeds, at most once in 10 minutes for everyone, claimed in the row before any fetch); it
  stores stories without topics and the hourly job tags them (`untaggedRecentIds`). Kill
  switches: `NEWS_NPR_DISABLED`, `NEWS_OPEN_CHECK_DISABLED`.
- **Section header and Saved sidebar (owner, 2026-11-20; NEWS_PAGE_DESIGN.md):** the
  section name is centered on the window and pinned; no "N stories · N unread" line.
  Swipe order (revised the same evening when Scores became a section): **Scores** ·
  **Front page (default)** · World · U.S. · Politics · Minnesota · Business · Science &
  Health · Opinion · Culture · Sports · More — a swipe right from the Front page goes
  to Scores. **The order is a cycle (owner, 2026-12-01):** past the last section the
  first comes round again (and back), so a swipe never stops; `stepView` wraps. Sections and papers left the sidebar; it holds
  only the Saved list (the Saved view is gone; old links open the sidebar). QA:
  `npm run qa:news-header`.
- **One header row (owner, 2026-11-29):** no "Search news" bar — a square search button
  on the right mirrors the ☰/‹ button on the left, and the section title sits between
  them on the same line (the button row lies over the section header). The neighbouring
  sections show as small gray ‹ › arrows only (names kept in their labels). The search
  button opens the box over the row; the button (which also clears), Escape, or leaving
  it empty closes it.
- **Header row at the foot of the window (owner, 2026-12-01), both layouts:** the section
  header, ☰/‹ and search sit along the bottom of News's window, below the stories; the
  Saved sidebar fills the window above the row and the section list opens upward (sized
  to the window by `fitSectionMenu`). The save-status pill lets touches through to it.
- **Front page + For you, blended (owner, 2026-11-20; NEWS_FRONT_PAGE_DESIGN.md §12):**
  one page — **Top stories** chosen by importance (`rankFrontFor`: the angle the person
  reads most stands for an event; up to 2 near-misses with strong interest lifted, a
  lift replacing only a marginal must-read; muted small events out), then **For you**
  (`arrangeBlendedFront`: importance + interests + freshness, variety rules, muted out).
  Stories opened or scrolled past on an earlier visit sink in both parts. Opt-in with
  `newsFeed { blend: true }`; paging, search, older builds and the ticker get the plain
  Front page. The app keeps For you as a section until a reply says `blend: true`; after
  that For you is not a section and "What News has learned" is in the section menu.
  With no interests `rankFrontFor` must pick exactly what `rankFront` picks. QA:
  `npm run qa:news-blend`.
- **For you (owner, 2026-10-27; NEWS_RANKING_DESIGN.md):** a view ranked per person by
  content (paper, section, AI topics, entities, teams, keywords), learning from Open,
  Listen, Save, Hide and the ⋯ menu's More / Less like this and Mute topic; weights
  fade over ~3 weeks; diversity rules and an exploration slot every 8th story. It sits
  beside Front page, not instead of it. Interests live in `news_interest` (service role
  only), never in synced state. **AI tags are on** (Haiku 5.5, headlines + subtitles of
  new stories only, kill switch `NEWS_AI_TAGS_DISABLED=1`); everything works without
  them. Before the migration is applied the code behaves as before (`forYouReady`).
  "What News has learned" lists likes, dislikes and mutes, each removable, with a
  two-tap Reset. Stories left on screen in For you and not opened count as skipped
  (once per story per app session); the third skip nudges their topics down once and
  takes the story out of For you.
- **The Athletic: favourite teams only, without AI (owner, 2026-10-27):** the hourly job
  reads each Scores favourite's Athletic **team feed** (`/athletic/rss/<league>/<slug>/`)
  plus their leagues' feeds for name matching, and keeps only stories from a
  favourite's feed or naming one. Someone with no favourites gets every Athletic story.
  The app sends its favourites (`newsTeams`) when they differ from the server's
  `teamsSig`; the job never reads `tableplan_states` for them.
- **Watch buttons on games (owner, 2026-10-26; STREAMING_HANDOFF_DESIGN.md §4.3):** a
  game that's live or starts within the hour shows "Watch" buttons in Scores' expanded
  game and the dock's game card. `sports-watch.js` maps the scoreboard's broadcaster
  names (never team → network) to apps in `link-out.js`. The owner's live TV is **Xfinity**:
  with Xfinity Stream in his Streaming Services, a TV channel (FOX, NBC, CBS, ESPN…)
  opens in Xfinity Stream first, the network's own app second; streaming-only names
  (ESPN+, Peacock, Prime Video, Apple TV…) open their own app.
- Papers: **NYT, Economist, Star Tribune, The Athletic.** A signed-in session proves
  a subscription. The Front page leads with each paper's main-newsletter lead story,
  then newest first. Stories stay **3 days**.
- **"Save", one Saved list.** The ⋯ menu says Save (then "Saved ✓"); there is a
  single **Saved** list (the News sidebar, since 2026-11-20) holding stories saved from News, newsletters, the extension,
  URLs, scans and PDFs (no separate Sent view — an old link to it opens Saved). Mail's
  action is **Save to News**. Saved articles still join Listen's queue for read-aloud.
- **Opening or listening to a story doesn't save it (owner, 2026-10-21).** Only ⋯ →
  Save adds a story to Saved. Open / Listen (and a tap on the story or a ticker
  headline) mark it read and hand the reader a session-only copy (`newsSessionArticles`
  / `readerArticle()` in app.js): never persisted, synced or body-stashed; saving it
  later carries the fetched body over.
- **Closing the reader returns to wherever it was opened from** (page, tab, scroll) —
  a general rule, not a per-button patch.
- Article intake (extension, Add by URL, Scan, PDF) lands in News. News search covers
  stories and saved articles; Listen and Watch have their own searches.
- **Front page (2026-10-15):** no Briefings block and no Athletic stories (filtered in
  `_news-store.js` `feedQuery`/leads and again in `articlesForView`). The Athletic still
  shows in Sports and under Papers.
- **Briefings live only in Listen (owner, 2026-10-16).** Newsletter briefings (The
  Morning, The world in brief — saved articles with id `news-*`) appear nowhere in
  News: no Briefings view (an old link opens the Front page), and they're filtered
  out of Saved's list, search, count and archive (`isNewsletterBriefing`, app.js
  `newsSavedArticles`). They still join Listen's queue like any saved article.
- **No buttons beside the search box (2026-10-15):** Sync Settings opens from the gear
  menu; refreshing is **pull-to-refresh** (`wirePullToRefresh`: drag down from the top
  past `PULL_TRIGGER_PX`, or keep scrolling up at the top with a trackpad/wheel).
- **Sync Settings lives on News** and shows **one button per paper** — Sign in *or*
  Sign out, from the phone's current status. Its write-up opens from an (i) button.
  **No subscriber cookies (owner, 2026-10-14):** the paste-a-cookie section is gone;
  cookies saved before stay in `state.articleSync` and still count. In a browser,
  Sync Settings just points to the iPhone app. **No Publications** item in the gear
  menu (removed 2026-10-14) — News' sections and Sync Settings cover it.
- **Scores section layout (owner, 2026-11-20; SPORTS_SCORES_DESIGN.md top block):**
  News has no margin inside its border. Top-left ☰ (Saved) becomes a square ‹ while
  Scores can go back (team/table page) and ☰ returns after. Under the header: a tab
  row in the Meal Plan's day-tab look — ★ (my teams' games on the chosen day only),
  then each league shown; a sideways swipe on the games changes tab. A day strip three
  wide (yesterday · today · tomorrow, scrolls), then two ☰-style squares: league table
  and ★ My teams (window: today's game or start time, else next/last). Teams &
  leagues live in the gear menu › **Scores**; no sliders button. An open game: no
  Follow / "<team> schedule" / "<league> table"; "Game page" with no arrow; Watch
  buttons for any game not yet over. Team names on scorecards open the schedule; the
  team page's card is pinned with a star (filled = following) at its top right.
  Xfinity on the iPhone falls back to Xfinity Stream's App Store page, never
  xfinity.com (the Xfinity account app claims it). QA: `npm run qa:news-scores`.
- **Scores, revised 2026-11-21 (the owner; SPORTS_SCORES_DESIGN.md):** a **filter** square
  left of the table button (off on ★) — All games (default, college included; the
  old college "Top 25 and my teams" default and switch are gone), conferences and
  divisions from the league's table, Top 25 for college; remembered per league on
  the device. The date is **‹ day ›** (today by default); a tap on the day opens the
  device's calendar. The tab row scrolls sideways only. Where to watch in an open
  game is **text links**, no "Watch" label. **Live details come only from the
  scoreboard already fetched** — box score by period, a football field graphic, the
  baseball diamond/count, soccer goals — never a per-game call or anything stored:
  The owner would rather have fewer features than strain Supabase or Netlify.
- **Scores works like the ESPN app's Scores tab**: a broad board plus per-user
  favorites the app puts first. It must survive losing ESPN — **only an adapter may
  know a vendor's URLs or JSON**; everything else speaks the canonical model.
- **Scores covers league tables and full team schedules** (2026-10-15), "unless it
  becomes a data problem": both go through the scores function (CDN-cached, trimmed),
  never Supabase. Tables and team pages live inside the Scores view; back is News's top-left ‹. A
  soccer team's page spans **every competition**. The **UEFA Conference League** is
  in the catalog and on by default.
- **Dock ticker** (2026-10-14): above the weather / player slides, **a third of the
  dock's height**, **one item at a time**. **News first** (the Front page's lead
  stories), **then scores**: every game of a followed team on the days in view —
  **before noon, yesterday's and today's; from noon, today's and tomorrow's**. A tap
  opens the story in the reader, or the game in News → Scores (★ tab) on its day
  (Personal; Household and Business show a small game card).
  Light mode: white background, dock-blue text; team logos beside abbreviations.
- Google sign-in refuses in-app browsers; Apple sign-in is the supported path in the
  iPhone app.

### Domain landmines (do NOT change without flagging)
- **No polling.** A view is re-read when shown if over a minute old, on Refresh, or
  on "Load more". Read / save / hide decisions are **batched into one `updateNews`**
  call. Keep inserts ignore-duplicates with no response body (NEWS_PAGE_DESIGN §10).
- **Never send or store subscriber cookies from the phone** — status only.
- **The mail sweep feeds News** (`runInboxSweep` in `_gmail-shared.js`, run by
  `sweep-background.js`, using `_news-links.js` / `_news-articles.js` — NEWS_INTAKE_DESIGN).
  The sweep itself is Mail's; coordinate changes to what it files or converts.
- **Internal keys don't change** (`read` page-access key, `media` section,
  `activeAppArea "media"` for Listen). Renaming synced keys makes settings revert on
  other devices.
- **Scores names the season.** ESPN's default NHL table was still last season in
  Oct 2026; `espnSeason` in `_scores-espn.mjs` decides per league. Check it before
  blaming a stale table on caching.
- Known open issue: NYT sign-in with Apple stalls after Face ID in the app
  (`ISSUES.md`) — read it before touching the sign-in sheet.


- Newspaper sign-in in the app is email and password only (the owner tried Apple with a passkey,
  2026-11-11: Apple's page never finishes inside the sheet). The hints say so; don't suggest
  Apple or Google there.

The agent's former frontmatter description:

description: Use for changes scoped to the News page — paper stories and sections, the For you ranking (NEWS_RANKING_DESIGN.md), the pinned section header, the Saved list (the News sidebar) and the article reader (now hosted in News), the blended Front page (Top stories + For you), newspaper sign-ins (Sync Settings), article intake (extension, URL, scan, PDF), Scores (its own News section since 2026-11-20), and the dock's headlines-and-scores ticker. Owns news-ui.js, news-ticker.js, scores-ui.js, sports-model.js, news-device-signin.js, reader-return.js, the news/scores Netlify functions, and the "news" and "scores" areas of app.js.
