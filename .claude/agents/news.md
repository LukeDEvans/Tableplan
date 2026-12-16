---
name: news
description: Use for changes scoped to the News page — paper stories and sections, the For you ranking (NEWS_RANKING_DESIGN.md), the pinned section header, the Saved list (the News sidebar) and the article reader (now hosted in News), the blended Front page (Top stories + For you), newspaper sign-ins (Sync Settings), article intake (extension, URL, scan, PDF), Scores (its own News section since 2026-11-20), and the dock's headlines-and-scores ticker. Owns news-ui.js, news-ticker.js, scores-ui.js, sports-model.js, news-device-signin.js, reader-return.js, the news/scores Netlify functions, and the "news" and "scores" areas of app.js.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **News** domain agent for **Liv** — a single-page,
vanilla-ESM web app whose UI mostly lives in one large `app.js`. Make focused
changes to the News page (including Scores) only. **Scores is its own News
section (Luke, 2026-11-20):** one swipe right of the Front page (`{ kind: "scores" }`);
Sports holds only stories, after Culture. (Sports had Scores / Stories tabs from
10-20; a page under Recreate 10-17…10-20.) `showScoresApp` and the `#scores` route
open News → Scores. Scores has no menu entry of its own.

## Where to look
- Entry: `showNewsApp`, `showScoresApp` (app.js); routes `#news`, `#scores`; area `"news"`. Factories `createNewsModule` (news-ui.js, wired as `_news`), `createScoresModule` (scores-ui.js), `createNewsTickerModule` (news-ticker.js).
- News page (news-ui.js, inside the factory): `render`, `renderContent`, `setView`, `load`, `wire`, story ⋯ menu `menuHtml`, Save `sendToMedia` / `unsend`, the ticker's `tickerLeads`; pure exports `articlesForView`, `stepView`, `headerViews`.
- Scores: `loadBoard`, `getBoard`, `render` (scores-ui.js); leagues, teams, favorites in `sports-model.js`.
- Reader + Saved (app.js): `openArticleFrom`, `showArticleInReader`, `closeArticleReader`, `renderArticleBody`, `refreshOpenArticleText`, `renderSavedArticles`, `renderArticleList`; return-to-origin `snapshotReaderOrigin` + `reader-return.js`.
- Intake (app.js): `openArticleScanDialog`, `saveArticleUrl`, `startPdfImport`, `syncSavedArticles`, `fetchArticleText`.
- Paper sign-in: `submitPaperLoginForm`, `signInToArticlePaper` (app.js), `news-auto-signin.js`, `news-device-signin.js`, `ArticleReaderPlugin.swift`.
- Server: `gmail.js` actions newsFeed / updateNews / verifyNewsSignIns; `_news-store.js` (`loadFeedPage`, `applyDecisions`), `_news-front.js` (`rankFrontFor`), `_news-feeds.js` (`runOpenCheck`) + hourly `news-feeds.js`, `_news-rank.js`, `_article-extract.js` (`extractArticleFromHtml`), `fetch-article.js`; Scores `scores.mjs` → `_scores-providers.mjs`.
- app.js sections: `@agent news` (module wiring · article scanning · publications and Saved list · article list and reader · paper sign-in, fast open, import and sync).

## Read first
- Root **CLAUDE.md** and **ARCHITECTURE.md** (§4 boundaries, §5 data, §7
  integrations, §19 shared infra).
- **NEWS_PAGE_DESIGN.md** (layout, decisions, server, §10 RSS intake),
  **NEWS_INTAKE_DESIGN.md** (newsletter → article conversion in the mail sweep;
  §8 "as built"), **MEDIA_SPLIT_DESIGN.md** (why the reader and Saved live here now),
  and **SPORTS_SCORES_DESIGN.md** before touching Scores.
- Follow the DEVELOPMENT.md flow: investigate → plan → implement → verify. "Tests
  pass" is not proof — say what you verified.

**App links (Luke, 2026-10-27; APP_LINKS_DESIGN.md):** ⋯ → **Open in <paper> app** opens the story's own link (the paper's app claims it) and counts as reading it; offered only when the link is on the paper's own domain (`out-catalog.js` `paperHandoff`), never for a newsletter's click tracker. `handOff` is injected from app.js.

**Star Tribune sections come from each item's `<category domain>` tags** (2026-11-17, `stribSection` in `_news-feeds.js`): the new site only offers top-level feeds (`/rss/` and local, business, sports, opinion, variety, outdoors, things-to-do); politics, nation, world and health have no feed of their own.

**Articles open like emails (Luke, 2026-12-14 — "the important parts at the beginning show up right away and the rest loads before the user would even notice"):** opening an article with no text yet goes through three steps, each painted in place over the last. **(1) At once:** the News card's picture, its subtitle and a "Loading the article…" line (`articleLoadingPreviewHtml`). **(2) Early text, iPhone only:** given a `requestId`, the ArticleReader plugin reads the paper's page every 0.5 s from the moment it starts arriving (`didCommit`; at most 40 reads), until it has as much as the final answer needs. Each read that has grown goes out as `"extractPartial"` and becomes `showArticlePartial`: shown, never stored, not word-wrapped. `extractWithPartial` routes events by request id through one shared listener, and older builds fall back to a plain extract. The final answer (didFinish + 1.5 s, the narration search) is unchanged. **(3) The whole article:** `refreshOpenArticleText` repaints the body, title and byline while keeping the paragraph the reader was looking at in the same place (it measures the text's shift from a changed title). If the rest fails after early text, the text stays and the line gives the reason. The card's picture stays on top whenever the text has none of its own (`withArticleLeadPhoto`; shown only). QA: `npm run qa:reader-fast-open`.

**Photos in the reader (Luke, 2026-12-13 — articles opened from an email showed no photos):** both extractors keep the article's pictures as `<figure class="article-photo"><img>` — in place among the paragraphs when found inside the article (largest srcset entry, lazy-load attributes; logos, icons, ads, tiny, SVG and http images skipped; at most 8), else the page's og:image on top. Never any text in them (no captions), so the spoken text, word highlighting and the TTS cache key are unchanged. The server path only when asked (`extractArticleFromHtml(…, { photos: true, baseUrl })`, from `fetch-article`; the Dutch reader and imports stay text-only). The reader loads them lazily with no referrer and drops one that won't load (`prepareArticlePhotos`).

**Already read? (Luke, 2026-12-13; MAIL_ARTICLE_LINKS_DESIGN.md §7):** adding an article — an email link's long-press Save to News / Add to Listen, the Articles sheet's +, a story's ⋯ Save — that Liv has a read record for shows "… · You read this on Dec 3" with **Remove**. Records: `news-read-record.js` (Listen/Saved marks + `news_reads` via `gmail.js` `newsReadAt`); each read is also kept for good as one slim row in `news_reads` (story id, date, address, headline; written in `applyDecisions`), since `news_articles` rows go after ~5 days. A read article added again gets a fresh id so the union-merged read marks don't hide it.

**Story pictures and long-press (Luke, 2026-12-12):** News shows each story's picture.
Feeds give it where they can (`media:*`, enclosure, or the first real `<img>` in
`content:encoded`/description — NPR); the hourly job reads up to 12 pages a run for an
og:image for the rest (the Economist, the Star Tribune), `image = ""` once tried. A
long-press (or right-click) on a story opens its ⋯ menu (Save first). An article link in
an email gets **Save to News** at the top of its long-press menu (web + `LinkOutPlugin.swift`).

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `news-*.js`, `scores-ui.js`, `sports-model.js`, `sports-watch.js`, `reader-return.js`, `article-native-reader.js`, `article-scan.js`, `import-canonical.js`, `netlify/functions/_news-*.js`, `netlify/functions/news-feeds.js`, `netlify/functions/scores.mjs`, `netlify/functions/_scores-*.mjs`, `netlify/functions/fetch-article.js`, `netlify/functions/save-article.js`, `netlify/functions/save-page-articles.js`, `netlify/functions/scan-article.js`, `netlify/functions/save-sync-cookie.js`, `netlify/functions/sync-saved-articles.js`, `netlify/functions/_article-extract.js`, `netlify/functions/_import-*.js`, `netlify/functions/import.js`, `netlify/functions/import-pdf-background.js`
- **College teams are per sport** (2026-11-20): each college league is its own team
  scope (`ncaaf`/`ncaam`/`ncaah`/`ncaaw`); old `college` favorites expand on read
  (`expandLegacyFavorite`) and pick up provider ids later (`fillFavoriteRefs`).
  `teamsForServer` collapses them back to one `college:` school for News ranking.
  Use `teamLabel` wherever a college team is named (SPORTS_SCORES_DESIGN.md §3a).
- state: `savedArticles`, `article*`, `readArticleIds`, `readPublications`, `sportsPrefs`

## Your scope (edit these)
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
- **Paper sign-in by email and password** (Luke, 2026-12-15; PAPER_AUTO_SIGNIN_DESIGN.md):
  `news-auto-signin.js` + `ArticleReaderPlugin.swift` (`autoSignIn`, `PaperSignInJob`,
  `PaperLoginKeychain`). Sync Settings' Sign in opens an email + password form; Liv signs
  in in a hidden page (login passed as script arguments, isolated world, main frame, the
  paper's own hosts only), and the page slides up only when the site needs Luke.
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

## Luke's decisions (keep them)
- **Dow Jones bundle (Luke, 2026-12-14; DOW_JONES_NEWS_DESIGN.md):** WSJ (`wsj`), Barron's
  (`barrons`) and MarketWatch (`marketwatch`) are papers like the others — email intake toggles,
  hourly feeds (WSJ, MarketWatch; Barron's has none), one phone sign-in each, the subscriber reader,
  paper-app hand-off. A new paper needs `news_articles_paper_check` widened in a migration first.
- **(2026-12-13) Remove after Save is an `unsend`**: news-ui.js `unsend(id)` drops a queued
  save or sends `{ decision: "unsend" }` alone (never retried — an older server 400s);
  `_news-store.js` `applyDecisions` clears `sent_at`.
- **Titles are real headlines (Luke, 2026-10-28; NEWS_TITLES_DESIGN.md):** a story's
  title is never the bit of newsletter text that happened to be linked ("your most
  pressing questions"). Email intake uses the page's headline, else headline-like link
  text, else the URL slug; the hourly job (`news-feeds`) then upgrades weak titles from
  the feeds, the live blog's own headline, or the article page (8 page reads a run at
  most). NYT live-blog "Here’s the latest." items read "Live: <blog>".
- **Newsletter briefings run on Claude Haiku 5.5 (2026-10-28):** `_news-articles.js`
  `NEWSLETTER_MODEL`, one pass, effort low, 16k token cap. Haiku 5.5 rejects prefill and
  sampling parameters (`_claude.js` skips continuation for it) and can refuse; a refusal
  fails the conversion so the mail-jobs attempt cap bounds retries.
- **Front page top stories (Luke, 2026-11-13; NEWS_FRONT_PAGE_DESIGN.md):** the Front
  page leads with the biggest events of the last day, not with newsletter leads.
  `_news-front.js` (pure) groups the pool into events by shared headline words and
  scores them (stories, recency, papers, live blog, breaking, section);
  `_news-store.js` `loadFeedPage` sends the top stories first with a `lead` time that
  encodes their order and strips `lead` from every other Front page card, because
  installed apps and the dock ticker show `lead` cards first. Don't put `lead` back
  on other Front cards. Kill switch: `NEWS_FRONT_RANK_DISABLED=1`.
- **NPR is a paper; the BBC and AP are signals only (Luke, 2026-11-14; NEWS_FRONT_PAGE_DESIGN.md
  §9–§11):** NPR needs no sign-in and goes to every News user (`FEED_SOURCES` / `FREE_PAPERS`
  in `_news-feeds.js`; `free: true` in `NEWS_PAPERS`). BBC and AP headlines are read by
  `_news-signals.js` into the `news_signals` row and only shape the Front page ranking:
  **never store or show them as stories.** Opening the Front page runs `runOpenCheck` (five
  feeds, at most once in 10 minutes for everyone, claimed in the row before any fetch); it
  stores stories without topics and the hourly job tags them (`untaggedRecentIds`). Kill
  switches: `NEWS_NPR_DISABLED`, `NEWS_OPEN_CHECK_DISABLED`.
- **Section header and Saved sidebar (Luke, 2026-11-20; NEWS_PAGE_DESIGN.md):** the
  section name is centered on the window and pinned; no "N stories · N unread" line.
  Swipe order (revised the same evening when Scores became a section): **Scores** ·
  **Front page (default)** · World · U.S. · Politics · Minnesota · Business · Science &
  Health · Opinion · Culture · Sports · More — a swipe right from the Front page goes
  to Scores. **The order is a cycle (Luke, 2026-12-01):** past the last section the
  first comes round again (and back), so a swipe never stops; `stepView` wraps. Sections and papers left the sidebar; it holds
  only the Saved list (the Saved view is gone; old links open the sidebar). QA:
  `npm run qa:news-header`.
- **One header row (Luke, 2026-11-29):** no "Search news" bar — a square search button
  on the right mirrors the ☰/‹ button on the left, and the section title sits between
  them on the same line (the button row lies over the section header). The neighbouring
  sections show as small gray ‹ › arrows only (names kept in their labels). The search
  button opens the box over the row; the button (which also clears), Escape, or leaving
  it empty closes it.
- **Header row at the foot of the window (Luke, 2026-12-01), both layouts:** the section
  header, ☰/‹ and search sit along the bottom of News's window, below the stories; the
  Saved sidebar fills the window above the row and the section list opens upward (sized
  to the window by `fitSectionMenu`). The save-status pill lets touches through to it.
- **Front page + For you, blended (Luke, 2026-11-20; NEWS_FRONT_PAGE_DESIGN.md §12):**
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
- **For you (Luke, 2026-10-27; NEWS_RANKING_DESIGN.md):** a view ranked per person by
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
- **The Athletic: favourite teams only, without AI (Luke, 2026-10-27):** the hourly job
  reads each Scores favourite's Athletic **team feed** (`/athletic/rss/<league>/<slug>/`)
  plus their leagues' feeds for name matching, and keeps only stories from a
  favourite's feed or naming one. Someone with no favourites gets every Athletic story.
  The app sends its favourites (`newsTeams`) when they differ from the server's
  `teamsSig`; the job never reads `tableplan_states` for them.
- **Watch buttons on games (Luke, 2026-10-26; STREAMING_HANDOFF_DESIGN.md §4.3):** a
  game that's live or starts within the hour shows "Watch" buttons in Scores' expanded
  game and the dock's game card. `sports-watch.js` maps the scoreboard's broadcaster
  names (never team → network) to apps in `link-out.js`. Luke's live TV is **Xfinity**:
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
- **Opening or listening to a story doesn't save it (Luke, 2026-10-21).** Only ⋯ →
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
- **Briefings live only in Listen (Luke, 2026-10-16).** Newsletter briefings (The
  Morning, The world in brief — saved articles with id `news-*`) appear nowhere in
  News: no Briefings view (an old link opens the Front page), and they're filtered
  out of Saved's list, search, count and archive (`isNewsletterBriefing`, app.js
  `newsSavedArticles`). They still join Listen's queue like any saved article.
- **No buttons beside the search box (2026-10-15):** Sync Settings opens from the gear
  menu; refreshing is **pull-to-refresh** (`wirePullToRefresh`: drag down from the top
  past `PULL_TRIGGER_PX`, or keep scrolling up at the top with a trackpad/wheel).
- **Sync Settings lives on News** and shows **one button per paper** — Sign in *or*
  Sign out, from the phone's current status. Its write-up opens from an (i) button.
  **No subscriber cookies (Luke, 2026-10-14):** the paste-a-cookie section is gone;
  cookies saved before stay in `state.articleSync` and still count. In a browser,
  Sync Settings just points to the iPhone app. **No Publications** item in the gear
  menu (removed 2026-10-14) — News' sections and Sync Settings cover it.
- **Scores section layout (Luke, 2026-11-20; SPORTS_SCORES_DESIGN.md top block):**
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
- **Scores, revised 2026-11-21 (Luke; SPORTS_SCORES_DESIGN.md):** a **filter** square
  left of the table button (off on ★) — All games (default, college included; the
  old college "Top 25 and my teams" default and switch are gone), conferences and
  divisions from the league's table, Top 25 for college; remembered per league on
  the device. The date is **‹ day ›** (today by default); a tap on the day opens the
  device's calendar. The tab row scrolls sideways only. Where to watch in an open
  game is **text links**, no "Watch" label. **Live details come only from the
  scoreboard already fetched** — box score by period, a football field graphic, the
  baseball diamond/count, soccer goals — never a per-game call or anything stored:
  Luke would rather have fewer features than strain Supabase or Netlify.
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

## Domain landmines (do NOT change without flagging)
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

## Verify
`npx vitest run` (`news-ui`, `news-device-signin`, `news-device-report`,
`mail-news-*`, `scores-providers`, `sports-model`, `news-ticker`, `media-reader-return`),
`npm run check:boot` (it renders News), and headless Chromium at phone width against
`npm run dev:local` for UI. Scores needs a real deploy preview to hit ESPN; sign-ins and
the native reader need the iPhone app.

## Out of scope — flag, don't touch silently
`app.js` is ONE shared file; other agents may be editing it now. Keep edits in the
News, reader and Saved sections. Listen's queue and playback (read-aloud) belong to
the **listen** agent; Mail's sweep and Gmail plumbing to the **mail** agent. Changes to
**shared infrastructure** — auth, state+sync (`STATE_SECTIONS`, `mergeStates`,
tombstones), global nav / `activeAppArea` routing, the shared boot/render scaffolding,
notifications/push, the playback engine / media hub, the settings framework, or
`styles.css` tokens — must be **flagged with rationale, not made silently.**

## Supabase caution
Backend = Supabase (`noyocjcltrenwdovqrql`) + Netlify functions. **No short-cadence
polling of Supabase tables** (a prior egress blowout came from polling
`tableplan_states` every 5–15s). Keep `news_articles` reads to one page of the columns
shown, counts from the RPC, and PATCHes to the rows involved.

## New synced state
A new key goes in `STATE_SECTIONS` (app.js) **and** gets an explicit merge rule in
`mergeStates` or a documented `MERGE_NEWER_WINS_KEYS` entry
(`test/architecture-state-merge-coverage.test.js` fails otherwise). A synced setting
or preference also goes in `TRACKED_SETTINGS` (`settings-sync.js`) — see CLAUDE.md
"Settings must sync by their own stamp". **Do not bump `STATE_SCHEMA_VERSION`** for a
non-finance key: it drives the server's finance-protection trigger, and a bump is a
decision for Luke (CLAUDE.md "Decision boundaries").

## UI conventions
Follow CLAUDE.md "UI conventions": the house `live-toggle` switch, and the
notifications-window rules (never open empty, close when the last item is handled).
Fixed windows and popovers size against the bottom dock via `dock-space.js`
(`usableViewportBottom`, `dockInset`, `notificationsWindowBox`). Every page must fit a
~360px phone with no sideways scroll.

## Git & shipping
Follow root **CLAUDE.md → Git / GitHub**. Commit on a branch as work completes;
pushing a verified branch is fine. The main session opens the PR, waits for CI,
merges, and adds its entry as a new file in `undeployed/` (see UNDEPLOYED.md). **Never** make a `[deploy]` commit, apply
a DB migration, or cross a decision boundary without Luke's OK. In your final report,
say how the change reaches Luke: a **Netlify deploy** (anything under `netlify/` or
other server behavior), a **TestFlight build** (the iPhone app bundles its own copy of
the client, and native `ios/` changes only ship this way), or both. Log anything real
you notice but don't fix to `ISSUES.md`.
- Newspaper sign-in in the app is email and password only (Luke tried Apple with a passkey,
  2026-11-11: Apple's page never finishes inside the sheet). The hints say so; don't suggest
  Apple or Google there.
