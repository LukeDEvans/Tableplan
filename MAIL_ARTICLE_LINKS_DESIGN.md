# Articles linked in an email → Liv's reader and Listen — design & as built

Status: **Built on branch `claude/mail-article-links` (2026-12-07). Asked for by the owner, 2026-12-07**: "a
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

The owner: Star Tribune links "open the article in a web page, not the Liv app". Two causes:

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

## 6. Long-press → straight to Listen (owner, 2026-12-07)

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
  the signed-in reader), and against real newsletters' links — the rules may need tuning once the owner uses it.

## 7. Already read? Say when, offer Remove (owner, 2026-12-13)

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
- **A slim read record (the owner's call, 2026-12-13).** `news_articles` rows are pruned ~5 days after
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


## 8. Photos in the reader (owner, 2026-12-13)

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

## Decision history (moved from .claude/agents/mail.md 2026-12-15)

The Mail agent's scope, rules and dated decisions as they stood before the agent became a code map (verbatim).

## Your scope (edit these)
- **Reading frame:** `mail-frame.js` (sanitizing, image handling, fit/size; app.js
  only injects `onReady` and the embedded-image fetch) and `html-sanitize.js`.
- **`app.js`:** `showMailApp`, `loadMailList` / `renderMailListToolbar`, labels
  (`loadMailLabels`, `renderMailLabelTabs`), threads (`openMailThread`,
  `renderMailThread`, `renderMailMessage`, `openMailAttachment`,
  `loadMailEmbeddedImage`), the connect screen (`renderMailConnectState`), the
  **Mail suggestions** bell (`loadMailSuggestionsPanel`, `renderMailSuggestions`),
  Mail → gear → Automation (`MAIL_AI_FEATURES`, panel kind `mail-ai`; each row's write-up opens from its (i)
  button). Search: `showMailApp`, `renderMail`, `MAIL_AI_FEATURES`.
- **Server:** `gmail.js` (the session-authenticated action endpoint), `gmail-auth.js` /
  `gmail-callback.js` (OAuth with signed state via `_oauth-state.js`; the iPhone app
  returns through the WebAuth sheet), `gmail-watch-rearm.js` (daily) and
  `gmail-webhook.js` (Pub/Sub push — always ACK 200), `_gmail-shared.js`
  (`getValidAccessToken`, `runInboxSweep`), `sweep-background.js`, `_mail-jobs.js`
  (durable processing engine), `scheduled-email.js` (15-minute snooze wake only),
  `recipe-digest.js` / `_recipe-digest.js`.
- **Send to Finance** (owner, 2026-11-22): `mail-receipt-ui.js` (`createMailReceiptModule`) —
  the open email's ⋯ menu → `gmail.js` `readReceipt` (reuses the sweep's `extractReceipt`)
  → a check sheet → Save puts it in the one receipts list through Shop's
  `importFinanceInboxReceipts` (id = Gmail message id, the same as the sweep's, so never
  two receipts) and files the email's text as a PDF (`email-receipt-pdf.js`, finance)
  in Document › Receipts. **Manual only** (the owner chose the button over auto-filing), so
  like Send to Explore it has no Automation toggle; the sweep's automatic
  `receiptExtract` is separate and unchanged.
- **Data:** tables `mail_accounts` and `mail_sweep_state` (service role only — per-user
  state stays **out of `tableplan_states`** for egress). Client config in the `config`
  section: `mailAiSettings`, `mailMoveMemory`.
- **(2026-11-30) Bottom-up layout:** Messages | Mail tabs along the window's foot, Mail's bar (☰, search, bell) just above, search box ringed like the buttons; the list reads oldest → newest down the screen and opens at the newest (`scrollMailListToNewest`); the list toolbar sits under the rows.

## Rules (from CLAUDE.md — do not drift)
- **Every AI email feature has a toggle** in Mail → gear → Automation: add it to
  `MAIL_AI_FEATURES` (the UI renders itself) and have the server check
  `state.mailAiSettings.<key>`. **On by default** (`defaultOn: true`; the server treats
  only an explicit `false` as off). **Exception: `assistantMailRead` stays OFF by
  default** — only an explicit `true` turns it on. Don't "fix" it to match.
- **Reading frame:** set the frame up when its markup is parsed, never on `load`;
  `loading="lazy"` does nothing in the sandbox (remote images park on `data-lz-src`
  and get their source as they near the screen); remote images **always** load, with
  1×1 and known tracking URLs stripped — there's no switch (owner, 2026-10-14: Settings
  › Mail Reading and the "Display images" menu item are gone). Images never touch
  Supabase. Run `npm run check:mail-frame` after
  any frame change.
- **Pinch to zoom (owner, 2026-10-16):** an email can be pinched in and out (iPhone
  two-finger pinch; laptop trackpad pinch = ctrl+wheel / Safari gesture events). The
  app's viewport is `user-scalable=no`, so the frame zooms itself (`pinchZoom` option,
  mail-frame.js "Pinch to zoom"): from the fitted size up to 4×, the spot between the
  fingers held still, the `.mail-msg-zoom` wrapper scrolling sideways. Layout never
  reflows, only scale changes. While zoomed in, a one-finger sideways drag pans the
  email instead of paging to the next one (the pager walks out of the frame).
  **On the iPhone the pinch is native** (owner, 2026-12-11 — it never worked there):
  WebKit runs no listener inside the sandboxed frame, so `LinkOutPlugin.swift`'s
  `MailPinchRelay` (a UIPinchGestureRecognizer that recognizes alongside WebKit) sends
  "mailPinch" { phase, scale, x, y }; app.js `wireMailNativePinch` turns on
  `useNativeMailPinch` and passes them to `handleNativeMailPinch`, which finds the
  `.mail-msg-zoom` under the fingers and drives the same zoom (`host.pinchFromOutside`).
- The Mail suggestions bell follows the notifications-window rules.
- **Removed (owner, 2026-10-14):** the weekly review email (Settings › Email, its
  functions and dialogs) — don't rebuild it. `scheduled-email.js` keeps only the
  snooze wake.
- "Save to News" is Mail's name for saving an email's article (News owns Saved).
- **Attachments open inside the app** (owner, 2026-10-15): every attachment, not just
  PDFs. iPhone → the `AttachmentPreview` plugin (`ios/App/App/AttachmentPreviewPlugin.swift`,
  Quick Look + Share), which downloads straight from `gmail-attachment.mjs`; web → the
  `#mailAttachmentViewer` dialog, drawn by `mail-attachment-viewers.js` (PDF / bitmap
  images / plain text inline; since 2026-11-13 a CSV as a table, a calendar invite as
  its events with **Add to Calendar** — the event editor opens filled in, nothing is
  saved until the owner saves it — a contact card with **Add to Contacts** through
  `importContactsVcf`, audio / video in a player; Download for the rest). The owner wants
  every attachment to open inside the app (2026-11-13), using the Document page's own
  editors for Office files. **Word (.docx)** opens in the word processor's preview mode
  (`documents/editor/host.js` `openDocxPreview`: view only, from memory, nothing
  stored; **Save to Document** makes it a document in the view's Document page through
  `documentsUi.addConverted`); a file that can't be read falls back to Download with
  the reason. Spreadsheets and slides follow when their editors can read .xlsx / .pptx;
  HTML / .eml and zip are not built yet. The iPhone still opens every attachment in
  Quick Look. The viewer reaches other pages only through what app.js
  injects (`showMailAttachment`). `gmail-attachment.mjs` streams raw bytes (Netlify's streamed limit is
  20MB, vs ~6MB buffered, which with base64 meant 3.5MB); over ~19.5MB → Gmail. The
  old base64 `attachment` action stays as the fallback (and serves `cid:` images).
  **Security:** the sender controls the declared type — never render HTML/SVG in the
  page, never create a blob with the sender's type (`mail-attachment-view.js`), and put
  every value from a file in through `textContent` (CSV cells, invite and contact
  fields). A contact's photo shows only when it is an inline bitmap; never a URL.

## Domain landmines (do NOT change without flagging)
- **The sweep is bounded and idempotent** (ARCHITECTURE §8): claims a run atomically,
  writes once per batch, files emails only after the write succeeds, and the seen
  records make retries safe. Don't add per-message writes or self-rescheduling.
- **The sweep feeds News and Recipes.** Newspaper emails become News stories and
  newsletter articles (`_news-links.js`, `_news-articles.js`); NYT Cooking emails keep
  their recipe behavior. Changes to what gets filed or converted are cross-domain —
  check with the **news** agent's rules (NEWS_INTAKE_DESIGN §6, §8).
- **Auth:** never weaken the signed OAuth state; guard token-refresh retries (an
  unguarded loop once caused an auth storm). Google Calendar has its own connect flow
  (`_gcal.js`) — don't merge the two.
- Contacts lives inside the Mail page (contacts mode) but is the **contacts** agent's.
- **Gmail rate limits** (owner, 2026-11-05, after "Quota exceeded … Units per minute
  per user" on fast folder switching): Gmail's per-user quota is enforced over a short
  window, so bursts matter. `gFetch` / `gBatchGet` retry a rate limit (429, or 403
  `rateLimitExceeded`/`userRateLimitExceeded`) **exactly once** after a delay — never a
  loop, and a rate-limited batch **never** falls back to parallel individual calls.
  Rows still unloaded show as "Couldn't load" (`loadFailed`), not dropped. The owner chose
  **no client-side auto-retry** (storm risk).
- **Folder cache is always fresh, never TTL-stale** (owner, 2026-11-05): the first page
  of a plain folder is cached with the mailbox `historyId`; returning to it sends
  `ifUnchangedSince` and the server answers `unchanged` from one `history.list` (2 units)
  or does a full load. The owner rejected a plain time-based cache and a folder-switch
  debounce as noticeable downgrades — don't add them. Any action that changes a list
  (`move`/`snooze`/`unsnooze`/`send`/non-peek `get`) clears the cache; Refresh always
  does a full load. Read-ahead stops the moment a folder switch starts.

## UI conventions
Follow CLAUDE.md "UI conventions": the house `live-toggle` switch, and the
notifications-window rules (never open empty, close when the last item is handled).
Fixed windows and popovers size against the bottom dock via `dock-space.js`
(`usableViewportBottom`, `dockInset`, `notificationsWindowBox`). Every page must fit a
~360px phone with no sideways scroll.

**Thread menus (owner, 2026-10-14):** the move / snooze / more menus close on a tap
anywhere outside them (listened for on `pointerdown`, since iPhone Safari sends no click
for a tap on a plain area), on a tap on the email itself (the email frames ignore taps
while `body.mail-menu-open` is set), on a second tap of the button that opened them,
and on Escape. A new thread menu uses `wireMailMenuDismiss(anchor)` and checks
`mailMenuToggleClosed(anchor)` first.

**Reading surface in dark mode:** `.mail-thread-panel` stays white and carries the
LIGHT version of the active theme's tokens (and its own `color`), so everything on it
reads on white. Menus attached to `<body>` use `var(--paper)`, which follows the theme.
`test/theme-contrast.test.js` checks the panel's tokens.

## Search covers all mail (owner, 2026-11-17)
A Mail search looks through all of the person's mail, as Gmail's does (spam and trash
excluded), not just the open folder: `loadMailList` sends `labelIds: []` when there's
a query. Emptying the search box brings the folder back.

## Liv's standing jobs read Mail (owner, 2026-12-06)
`gmail.js` lets liv-mcp run a standing job's Mail search as its owner: the service key
(compared in constant time, or confirmed with Supabase when the Edge Functions hold it
in another format) plus `x-liv-user`, and **only** `list` or `get` with `peek: true` —
anything else is 403. liv-mcp checks the household's Mail switch
(`mailAiSettings.assistantMailRead`) first; the share sheet never gets Mail. Tests:
`test/mail-liv-jobs.test.js`. Don't widen the allowed actions without the owner.

## Articles linked in an email open in Liv (owner, 2026-12-07)

Tapping an article link in any email opens it in Liv's reader (News's reader, a
session-only copy; signed in to the papers on the phone) instead of Safari, with
**+ Add to Listen**; other links (unsubscribe, accounts, shops) still open in the
browser. An **"N articles"** button above an email lists every article it links to,
each with + (Add to Listen). Adding saves it like News › Save (News › Saved and
Listen's queue). No automatic adds to Listen (owner, same day). Which links count:
`mail-articles.js` (`classifyMailLink`, `articleLinksFromAnchors`); wiring: app.js
"Articles linked in an email". See MAIL_ARTICLE_LINKS_DESIGN.md.
Holding an article link shows Liv's own menu (Add to Listen · Open in Liv · Open in
Safari; LinkOutPlugin.swift `LivLinkMenuDelegate`), right-click in a browser (owner,
2026-12-07). WebKit runs no listener inside the email frame, so on the iPhone/Mac app
article links go through LinkOut (`mail-article.liv.invalid` + token), never a click handler.
Holding any other web link (in an email or anywhere in Liv) shows Liv's Open · Copy Link ·
Share menu from the same delegate — the empty configuration that was meant to fall back to
WebKit's menu showed nothing (owner, 2026-12-11: couldn't copy a link from an email).

## 9. Short in-text links (owner, 2026-12-18)

"Some embedded article links don't offer the ability to send to listen." The Economist's climate
newsletter links a short phrase inside its prose ("Self-interest gets results") through its own
click-tracker (`click.e.economist.com/?qs=…`, opaque — no address inside). The tracker rule wanted a
headline (4+ words), so the link was left alone and the iPhone showed iOS's own menu. Now a phrase of
2+ words (not a button label or the paper's name) on **a paper's own tracker in that paper's own
email** counts as a probable article (`phrase: true`); the phrase stands in as the title until the
reader fetches the real headline. Email services' trackers still need a headline.

- **Checks:** `test/mail-articles.test.js` +1 (the phrase is taken and listed; one word, button words,
  the paper's name, another sender, an email service's tracker aren't).

## 10. Closing the reader goes back to the email (owner, 2026-12-20)

"When I go to push the back button or close the browser, I get moved back to the inbox, rather than the
email from which I clicked the link." Closing the reader went back to Mail through `showMailApp()`, which
re-ran `initMailPage` → `loadMailList`, and that closes the open email. Now the reader's origin records the
open email (`makeReaderOrigin` `detail` = thread id, set in `snapshotReaderOrigin` only on Mail with an email
showing), and `returnToReaderOrigin` calls `showMailApp(null, null, { keepView: true, threadId })`: Mail is
shown as it was — same folder, list, scroll and email — with no reload. If Gmail isn't connected yet or the
page was never set up, it enters Mail the usual way. `qa:mail-articles` +1 (fails on the old code, with a
faked connected Gmail); `test/media-reader-return.test.js` +1.

## Unsubscribe and Block sender (owner, 2026-12-20)

The owner gets many GitHub emails while developing and couldn't keep up with unsubscribing (GitHub's link only stops one
thread). Decided: both an **Unsubscribe** and a **Block sender** in an open email's ⋯ menu; blocked mail is **archived
under a "Filtered" label** (chosen over Trash or mark-read). Unsubscribe: `_mail-unsubscribe.js` reads List-Unsubscribe
from the email re-read on the server; one-click (RFC 8058) POST only to a public https host, no redirects; else a mailto
request sent from his address; else the page opens in Liv's browser. Block: a Gmail filter `from:<address>` → add
Filtered, remove INBOX, plus one batch move of what's already in the inbox (≤ 500). Unblock (toast or Automation ›
Blocked senders) deletes only filters of that exact shape, never one he made in Gmail. `test/mail-unsubscribe.test.js`.


## 11. One copy per article (owner, 2026-12-21)

"The same economist article will play back to back." Two newsletters linked one story with
different tags (`etear=nl_today_2`, `etear=nl_candb_6`). The saved check only ignored a list of
known tracking tags, and `etear` was not on it. Also, a click-tracker shows its real address only
after it is followed, and nothing compared it again then.

- **One rule for "the same article"** (`savedArticleKey`, `news-saved-dupes.js`; server mirror
  `_news-article-key.js`): a known paper's article is its host and path, whatever the query; anything
  else keeps the conservative `canonicalizeUrl` (two trackers never match on their path).
- **Tidying** (`settleSavedDuplicates`): at boot, when Listen opens, and once a link just added has
  been followed. The oldest save stays and takes over a narration, body or pin it lacks. Always the
  oldest, so two devices tidying at once cannot delete each other's survivor. A copy in the player or
  reader is left for next time; finishing any copy marks the others read.
- **The queue lists one row per article** whatever is saved (`oneRowPerArticle`).
- Not covered: newsletters themselves. NYT's Global Update came on Dec 20 and 21 with the same subject;
  those are two emails, so both stay.
- Checks: `test/news-saved-dupes.test.js`; `qa:mail-articles` +4. Not verified on the iPhone.

## 12. Ask before adding a repeat (owner, 2026-12-30)

"Repeat articles still say 'added to listen'. When an article is already on the list or is an article I have
listened to recently, I would like a notification to see if I actually want to add it to the queue again."

**Cause.** A newsletter's link is often a click-tracker, so Liv didn't know which article it was when it said
"Added to Listen". Once the link had been followed, §11's tidying took the copy out without a word. An article
finished earlier and met again through a tracker wasn't recognised at all, and was added.

**Now** (`addMailArticleAsking`, app.js; replaces §7's add-then-Remove for email links):

- **New:** "Adding to Listen…", then "Added to Listen" once the link has been followed and the article is known
  to be new (after 15 s it says so anyway; the check still finishes). It's saved from the start, so closing Liv loses nothing.
- **Already in the queue:** not added; "Already in Listen: “Title”" with **Move to end**. One copy only (§11).
- **Read before:** not added; "You read “Title” on Dec 3" with **Add again**. Any recorded read counts, however old.
- Unanswered after 10 s = not added. Several questions show one after another, and an "Added" never covers one.
- **Where:** the long-press menu, the Articles sheet's +, and the reader's + Listen (this phone's own record only).
  Save to News asks the same ("Already saved" when it is). News's own ⋯ Save still adds, then offers Remove.
- **Add again takes a fresh id** when the old one was read or deleted; a deleted id would be deleted again by the next sync.
- **Known gap:** if the paper's page can't be read (signed out, a human check), the tracker's address stays unknown,
  so a repeat can still get through.
- The laptop web app learns where a tracker led from `fetch-article`'s new `finalUrl` (next deploy).
- Checks: `qa:mail-articles` (+7), `test/news-read-record.test.js` (+2), `test/mail-articles.test.js` (+1).
  Not verified on the iPhone.
