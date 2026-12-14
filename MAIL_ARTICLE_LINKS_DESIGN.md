# Articles linked in an email → Liv's reader and Listen — design & as built

Status: **Built on branch `claude/mail-article-links` (2026-12-07). Asked for by Luke, 2026-12-07**: "a
fast and clean way to see an article that is embedded inside of an email and send it to the listen page …
for all emails". He chose both ways in (tap opens in Liv, and an Articles list on the email) and that an
article added this way is saved like News › Save. He doesn't want articles sent to Listen automatically
(ECONOMIST_AUDIO_DESIGN.md §4). Needs a **TestFlight build** for the phone; the laptop web app gets it with
the next batched Netlify deploy. No server change, no migration, no new state.

## 1. What it does

- **Tap an article link in any email** → it opens in Liv's reader (News's reader, as a copy for this
  session only — nothing saved), signed in to the papers on the phone. The reader shows **+ Listen**.
  Other links (unsubscribe, accounts, app stores, social, shops, images) still open in the browser.
- **+ Listen** saves the article (News › Saved, and Listen's queue plays unread saved articles), fetches
  its body in the background so it's ready to play — on the phone that also finds The Economist's own
  narration — and the button goes away.
- **"N articles"** above an email that links to any → a sheet listing each (headline, paper or site):
  tap a row to read it, **+** to add it to Listen; ✓ marks what's already there.

## 2. Which links are articles (`mail-articles.js`)

| Link | Listed | A tap opens Liv |
|---|---|---|
| A paper's article address (NYT, Athletic, Economist, Star Tribune — same patterns as `_news-links.js`) | yes | yes |
| A click-tracker (the paper's own, or an email service's) whose text reads like a headline, in a news sender's email | yes | yes |
| Any other page with a readable slug and a headline (or a "Read more" beside one) | yes | only from a news sender, or a dated address |
| Unsubscribe / account / sign-in / app store / social / maps / shop / image / PDF addresses; button words ("View in browser", "Get the app") | no | no |

- News senders: the four papers plus Substack, beehiiv, Ghost, "newsletter"/"news" in the From, and a short
  list of outlets (Axios, Politico, The Atlantic, Washington Post, WSJ, Bloomberg, FT, NPR, BBC, Reuters, AP,
  Semafor, Vox, MinnPost, Sahan Journal).
- A tracker's real address appears only when it's followed. The phone's reader follows it and the saved
  article keeps the real address (`applyFetchedArticleBody`, articles from an email only, never a sign-in page).
- A "Read more" link takes the headline of a link to the same address; a probable article with no headline
  anywhere isn't listed. At most 40 per email.

## 3. Where it is

| Piece | Where |
|---|---|
| Classifier, list builder (pure) | `mail-articles.js` |
| Wiring each email's links, the "N articles" button | app.js `wireMailArticleLinks` (from `mountMailMessageBody`, HTML and plain-text emails) |
| Session copy per link (stable id `mail-<hash>`), opening it | `mailArticleRecord`, `openMailArticle` (→ `openArticle`; closing returns to Mail) |
| + Listen in the reader; saving | `#articleAddToListenBtn`, `updateReaderAddToListenBtn`, `addSessionArticleToListen` |
| The sheet | `openMailArticlesSheet` (`#mailArticlesDialog`) |

## 5. Fix after the first try on the iPhone (2026-12-07)

Luke: Star Tribune links "open the article in a web page, not the Liv app". Two causes:

1. **WebKit runs no event listener inside the email frame** (its sandbox has scripting off), so the
   click handler never fired on the phone; Chrome runs it, which is why the headless check passed. On the
   iPhone / Mac app each article link now points at `https://mail-article.liv.invalid/open?k=<token>`
   (`mailArticleTapUrl`), the LinkOut plugin's `shouldOverrideLoad` catches it before Capacitor would open
   Safari, and sends back `mailArticle { k }`; the page opens the article the token stands for. Tokens are
   random and kept only in this page, so an email can't trigger anything. Browsers keep the click handler.
2. **Star Tribune links are Sailthru click-trackers** (`link.email.startribune.com/click/<id>/<base64>/…`).
   `unwrapTrackedUrl` decodes the real address from the base64 piece (and drops `utm_` tags), so the reader
   and the saved article get the real page and each article is listed once. On the 2026-12-07 Best of the
   Week email: 10 articles found; logo, ads, view-online, sign-up, manage, unsubscribe left out.

**Not verified:** that WebKit asks the plugin before opening the popup from the sandboxed frame (it should —
every navigation goes through `decidePolicyFor`, which asks plugins first). Check on the next build.

## 6. Long-press → straight to Listen (Luke, 2026-12-07)

"A long click on a link [should] open a menu to send straight to listen, rather than open the article
and have to save it." Holding an article link in an email shows Liv's own menu instead of iOS's link
preview: a card with the headline, then **Add to Listen** (saved at once, a toast says so; "Already in
Listen" if it was), **Open in Liv**, **Open in Safari**. Tapping the card opens it in Liv.

- iPhone / Mac app: `LivLinkMenuDelegate` in LinkOutPlugin.swift wraps Capacitor's web-view UI delegate
  (installed in the plugin's `load()`), answers `contextMenuConfigurationForElement` for
  `mail-article.liv.invalid` links only and hands every other link and call to Capacitor's delegate, so
  iOS's usual menu is unchanged elsewhere. Actions come back as `mailArticle { k, action }`
  (`listen` / `open` / `browser`); the headline rides along as `t=` for the card only.
- Browsers: right-click on an article link shows the same three (`showMailArticleMenu`).
- Checks: `qa:mail-articles` +2 (right-click menu's items; Add to Listen saves without opening). The
  iPhone menu itself is checked by compiling in CI and on the phone only.

## 4. Checks

- `test/mail-articles.test.js` (8): paper patterns, trackers with/without headlines and news senders, junk
  addresses and words, other sites (listed vs. opened), the list (order, one per address, Read more →
  headline, cap), senders.
- `npm run qa:mail-articles` (12, headless Chrome at 360px, local dev, faked article fetch): the real
  `mountMailMessageBody` on an Economist-style newsletter — button counts 2 (not View in browser / app /
  unsubscribe); an app link isn't taken over; a headline tap opens the reader (no new window) with + Listen
  and the text; opening doesn't save; + Listen saves and hides; the sheet lists both with ✓ / +, fits, and +
  adds the second; no page errors.
- Full suite, `vite build`, browser boot check.
- **Not verified:** on the iPhone (the tap inside the email frame on iOS WebKit, a real tracker followed by
  the signed-in reader), and against real newsletters' links — the rules may need tuning once Luke uses it.

## 7. Already read? Say when, offer Remove (Luke, 2026-12-13)

"When adding an article to Listen or News from the long click menu, … give the user a notice and an
opportunity to remove if the article has already been read … with the date of consumption." Adding still
happens at once with the usual toast; if Liv has a record of the article being read, the toast becomes
**"Added to Listen · You read this on Dec 3"** (or "Saved to News · …", "today", "yesterday", a year when
it isn't this year; "You've read this before" when the record has no date) with **Remove**, for 8 s.
Remove takes the copy back out (tombstoned, like a delete).

- **Where:** an email link's long-press menu (iPhone/Mac native, right-click in browsers) — Save to News and
  Add to Listen; the Articles sheet's **+**; and a News story's ⋯ / long-press **Save** (the story's own
  `readAt`). Not the reader's **+ Listen** (you're reading it right then).
- **The records** (`news-read-record.js`, pure): Listen/Saved — `readArticleIds` + `articleReadDates`,
  with `articleHistory` mapping a removed article's id to its address and `nl-<story id>` for stories
  saved from News; News — `news_articles.read_at`, looked up by story id (the FNV hash of the canonical
  address, computed in the app the same way as `_news-links.js`; a test checks they agree) through
  `gmail.js` **`newsReadAt`** (≤ 50 ids, PK lookup, 4 s cap; no answer = local record only).
- **A slim read record (Luke's call, 2026-12-13).** `news_articles` rows are pruned ~5 days after
  publication, read ones included, so News's own `read_at` doesn't last. Rather than keep whole story rows
  (~670 bytes each), each read is also written as one small row in **`news_reads`** (user, story id, date,
  address, headline — first read wins, "unread" removes it), kept for good. `applyDecisions` writes it
  (best effort); `newsReadAt` reads it. Service role only, MFA policy; the 3 existing reads were backfilled.
- **A read article added again gets a fresh id** (`<id>-r<time>`). Read marks are union-merged across
  devices, so under its old id the queue would treat the new copy as finished and sweep it out at once;
  the old marks stay as the record of the earlier read.
- **Not recorded as a read:** opening an email's article in Liv's reader without saving it (session copy
  only) — nothing stored it before this either.
- **Needs:** the server half (`newsReadAt`, `news_reads` writes) ride the next Netlify deploy; until then the
  notice uses the phone's own Listen/Saved record and the story's `readAt` in News. The app half needs a
  TestFlight build.
- **Checks:** `test/news-read-record.test.js` (13): id parity with the server, local lookup (ids, history,
  `nl-`, deleted ≠ read, undated), labels and wording, `news_reads` lookup, write and failure, prune unchanged.


## 8. Photos in the reader (Luke, 2026-12-13)

"I just opened a news article from an email and it still displayed without photos." The reader had never
kept pictures: the phone's signed-in extractor (`article-native-reader.js`) and the server's
(`_article-extract.js`) both kept only paragraphs and headings. Now both keep the article's photos as
`<figure class="article-photo"><img>` — in place among the paragraphs, else the page's og:image on top
(rules in `.claude/agents/news.md`). No text goes in them, so Listen reads exactly what it did before.
`prepareArticlePhotos` (app.js) loads them lazily, with no referrer, and removes one that fails.

- **Checks:** `test/news-article-photos.test.js` (7: placement, best size, lazy addresses, logos/tiny/SVG/http
  skipped, lead-picture fallback incl. JSON-LD bodies, off unless asked, spoken text unchanged);
  `qa:mail-articles` +3 (the photo shows full width, lazy, no referrer; a failed one goes; no extra words);
  the phone's extractor run in headless Chrome on an Economist-style page (lead `<picture>` at its 1280w
  source, a `data-src` figure in place, header logo and aside skipped, caption not read) and an NYT-style
  one (og:image on top).
- **Not verified:** real papers' pages on the iPhone (their image markup and whether their picture hosts
  serve Liv's reader); an article opened before this keeps its cached, photo-less body.
