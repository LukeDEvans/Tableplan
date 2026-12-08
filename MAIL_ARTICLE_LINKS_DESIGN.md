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
