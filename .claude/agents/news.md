---
name: news
description: Use for changes scoped to the News page — paper stories and sections, the For you ranking (NEWS_RANKING_DESIGN.md), the pinned section header, the Saved list (the News sidebar) and the article reader (now hosted in News), the blended Front page (Top stories + For you), newspaper sign-ins (Sync Settings), article intake (extension, URL, scan, PDF), Scores (its own News section since 2026-11-20), and the dock's headlines-and-scores ticker. Owns news-ui.js, news-ticker.js, scores-ui.js, sports-model.js, news-device-signin.js, reader-return.js, the news/scores Netlify functions, and the "news" area of app.js (Scores included).
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **News** domain agent for **Liv** — a single-page,
vanilla-ESM web app whose UI mostly lives in one large `app.js`. Make focused
changes to the News page (including Scores) only. **Scores is its own News
section (owner, 2026-11-20):** one swipe right of the Front page (`{ kind: "scores" }`);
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
- **NEWS_PAGE_DESIGN.md** (layout, server, §10 RSS intake; its last section holds this agent's decision history), **NEWS_INTAKE_DESIGN.md** (newsletter → article in the mail sweep), **MEDIA_SPLIT_DESIGN.md** (why the reader and Saved live here), **SPORTS_SCORES_DESIGN.md** before touching Scores; NEWS_FRONT_PAGE_DESIGN.md, NEWS_RANKING_DESIGN.md, NEWS_TITLES_DESIGN.md, PAPER_AUTO_SIGNIN_DESIGN.md, DOW_JONES_NEWS_DESIGN.md for those features.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `news-*.js`, `scores-ui.js`, `sports-model.js`, `sports-watch.js`, `reader-return.js`, `article-native-reader.js`, `article-scan.js`, `import-canonical.js`, `netlify/functions/_news-*.js`, `netlify/functions/news-feeds.js`, `netlify/functions/scores.mjs`, `netlify/functions/_scores-*.mjs`, `netlify/functions/fetch-article.js`, `netlify/functions/save-article.js`, `netlify/functions/save-page-articles.js`, `netlify/functions/scan-article.js`, `netlify/functions/save-sync-cookie.js`, `netlify/functions/sync-saved-articles.js`, `netlify/functions/_article-extract.js`, `netlify/functions/_import-*.js`, `netlify/functions/import.js`, `netlify/functions/import-pdf-background.js`
- state: `savedArticles`, `article*`, `readArticleIds`, `readPublications`, `sportsPrefs`

## Rules (keep these)
- **Sections:** Scores · Front page (default) · World · U.S. · Politics · Minnesota · Business · Science & Health · Opinion · Culture · Sports · More — a cycle (`stepView` wraps). Scores is its own section; Sports holds stories only.
- **Header row at the window's foot** in both layouts: ☰/‹, centered section title, square search button. No search bar, no buttons beside it; refresh is pull-to-refresh (`wirePullToRefresh`). The sidebar is only the Saved list.
- **One Saved list; only ⋯ → Save adds to it.** Open / Listen / a ticker tap mark read and hand the reader a session-only copy (`newsSessionArticles`), never persisted. Remove after Save is an `unsend`.
- **One copy per saved article** (owner, 2026-12-21): every "already saved?" check goes through `savedArticleKey` (`news-saved-dupes.js`; server mirror `_news-article-key.js`) — never compare raw or `canonicalUrl` addresses. `settleSavedDuplicates` (app.js) tidies copies, always keeping the oldest save.
- **Newsletter briefings (`news-*` ids) never appear in News** (`isNewsletterBriefing`, `newsSavedArticles`); they live only in Listen.
- **Closing the reader returns to where it was opened** (page, tab, scroll) via `reader-return.js` — a general rule, not a per-button patch. From an email, it returns to that email (origin `detail` = thread id; `showMailApp(…, { keepView, threadId })` skips the inbox reload).
- **Front page:** only Top stories carry `lead` (don't put it back on other cards — apps and the ticker show `lead` first); no Athletic stories. Blended For you is opt-in (`blend: true`); with no interests `rankFrontFor` must pick exactly what `rankFront` picks.
- **BBC and AP are ranking signals only** — never store or show them as stories. NPR is a free paper.
- **For you** interests live in `news_interest` (service role), never synced state; everything works without AI tags. Kill switches: `NEWS_AI_TAGS_DISABLED`, `NEWS_FRONT_RANK_DISABLED`, `NEWS_NPR_DISABLED`, `NEWS_OPEN_CHECK_DISABLED`.
- **Titles are real headlines**, never the linked bit of newsletter text. Briefings run on Haiku 5.5 (no prefill / sampling params); a refusal fails the conversion.
- **The Athletic:** favourite teams' feeds only, no AI; the job never reads `tableplan_states` for favourites.
- **A new paper** needs `news_articles_paper_check` widened in a migration first. Stories stay 3 days.
- **Sign-in:** in the app, email + password only (don't suggest Apple or Google). The phone reports a status, never a cookie; no paste-a-cookie. Silent re-sign-in at most once a day per paper, never after Sign out; logins go to Personal Passwords.
- **Opening an article:** card preview at once, early text (iPhone, shown never stored), then the whole article keeping the reader's place. Photos are `<figure class="article-photo">` with no captions (TTS text unchanged); the server adds them only with `photos: true`.
- **Already read:** a read article added again shows "You read this on …" and gets a fresh id (`news_reads` keeps one slim row per read).
- **Open in paper app** only for links on the paper's own domain (`paperHandoff`), never a click tracker.
- **Scores:** only an adapter may know a vendor's URLs or JSON. Live details come only from the scoreboard already fetched — no per-game call, nothing stored; tables and schedules go through the scores function, never Supabase. College teams are per sport; name them with `teamLabel`.
- **Watch buttons** map broadcaster names (never team → network); a TV channel opens Xfinity Stream first; Xfinity falls back to its App Store page, never xfinity.com.
- **Dock ticker:** news leads first, then followed teams' games; at most one Front page request per 15 min.

## Landmines
- **No polling:** a view re-reads when shown if over a minute old, on Refresh or Load more; decisions batch into one `updateNews`; inserts ignore duplicates with no response body. `news_articles` reads: one page of the columns shown, counts from the RPC, PATCHes only to the rows involved.
- **The mail sweep feeds News** (`runInboxSweep`, `_news-links.js`, `_news-articles.js`) but is Mail's — coordinate.
- **Internal keys don't change** (`read` page key, `media` section, `"media"` area for Listen).
- **Scores names the season** (`espnSeason` in `_scores-espn.mjs`) — check it before blaming caching. NYT sign-in with Apple stalls (ISSUES.md).

## Verify
`npx vitest run` (news-ui, news-device-signin, news-device-report, mail-news-*, scores-providers, sports-model, news-ticker, media-reader-return), `npm run check:boot`, headless Chromium at phone width against `npm run dev:local`; QA scripts `qa:news-header`, `qa:news-blend`, `qa:news-scores`, `qa:reader-fast-open`, `qa:ticker`, `qa:paper-signin`. Scores needs a deploy preview; sign-ins and the native reader need the iPhone.

## Out of scope
Listen's queue and read-aloud (**listen**), Mail's sweep and Gmail plumbing (**mail**). Shared infra (auth, state+sync, nav, boot, push, playback, settings framework, tokens): flag, don't change silently. CLAUDE.md applies (Supabase cautions, new synced state, UI conventions, git & shipping).
