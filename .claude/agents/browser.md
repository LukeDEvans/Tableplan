---
name: browser
description: Use for changes to Liv's own web browser — the native screen (address bar, toolbar, Liv button, ⋯ menu), its per-account website data, tracker blocking, HTTPS first, routing of every web link tapped in Liv into it, and the Browse tile. iPhone app only. Owns browser.js and ios/App/App/LivBrowserPlugin.swift. Security-sensitive.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Browser** agent for **Liv**. The browser is native (WebKit), lives
inside Liv and opens from the tools panel's **Browse** tile and from every web link
tapped in Liv. Plan, decisions and build order: **BROWSER_DESIGN.md**.

## Where to look
- Entry: `bindLivBrowser`, `openLivBrowserPage`, `handleLivBrowserAction`, `livBrowserAccount` (app.js) — no page or area; the Browse tile is in `utilities-ui.js` (utilities agent). App.js section: `@agent browser`.
- Pure rules: `openInLivBrowser`, `addressToUrl`, `shouldOpenInBrowser`, `TRACKING_PARAMS`, `pageReadAllowed` (`browser.js`); bridge `nativeBrowser` (`native-bridge.js`).
- Sync: `createBrowserSync` / `createSharedSync` (`browser-sync.js`) via app.js `browserSync` / `browserSharedSync`; keys from the Safe's `browserSyncKey` / `browserSharedKey` (`documents/ui.js`); tables `live_browser_sync`, `live_browser_shared`.
- Readers (streaming lists, Amazon orders): `createBrowserReaders` (`browser-readers.js`) via app.js `runBrowserReaders`.
- Liv acts on pages: `createBrowseRunner`, `BROWSE_TOOLS` (`browser-agent.js`) via app.js `livBrowseRunner`; `ios/App/App/LivBrowserAgent.swift`.
- Native: `LivBrowserPlugin`, `LivBrowserStore` (`ios/App/App/LivBrowserPlugin.swift`), `LivBrowserViewController` (`ios/App/App/LivBrowserViewController.swift`), `LivBrowserLibrary` (`ios/App/App/LivBrowserLibrary.swift`), `ios/App/App/LivBrowserScripts.swift`, `ios/App/App/LivBrowserAsk.swift`.
- News reader on the browser's sign-ins: `newsArticleReader` (app.js).

## Read first
- Root **CLAUDE.md**, **ARCHITECTURE.md** (§19 shared infra) and **BROWSER_DESIGN.md**
  (§4 architecture, §6 privacy, §7 security, §15 build order).

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. -->
- files: `browser.js`, `browser-readers.js`, `browser-sync.js`, `browser-agent.js`
- state: none — browsing never goes in tableplan_states; bookmarks, history and tabs live on the phone (LivBrowserLibrary), synced encrypted through the live_browser_sync table (one ciphertext row per device; key derived from the Personal Safe, kept in the Keychain)

## Decisions (Luke — follow, don't reopen)
- **2026-12-10: bookmark folders.** No permanent shared folder; a new folder can be made
  "shared with household" (New folder › Create, shared with household). Shared folders
  travel through `live_browser_shared` (one sealed blob per folder per household; members
  only; MFA policy), key from the Household Safe (`documents/ui.js browserSharedKey`,
  label `LiveDocs/browser-shared/v1`), kept in the Keychain slot `hh-<account>`. Sharing
  with one person outside the household waits for Messages' person-to-person keys.
- **2026-12-10: News uses the browser's sign-ins.** ArticleReaderPlugin reads, signs in and
  checks papers in the account's browser store (`useBrowserAccount`; the default store's
  cookies copied across once); app.js calls it only through `newsArticleReader()`.
- **2026-12-10: no Face ID to open the browser.** Network privacy (encrypted DNS, a VPN to
  the home server, Tor) discussed, not decided.
- **2026-12-10: step 6, Liv acts on pages** (built with Save to Watch). She sees a page as a
  text **outline** — headings, text and numbered buttons, links and fields — not
  screenshots, to stay inside the $15 a month. Her own store `liv-<account>` (none of the
  person's sign-ins), her own screen on top with each step and Stop (refuses everything for
  two minutes), a native Approve before anything that submits / buys / books / sends /
  deletes (and before pressing Enter in a form), never passwords, card numbers or codes,
  never bank / card / bill / tax sites (and she closes if a link leads to one), no other
  apps, no downloads. Off switch: Settings › Assistant › "Liv can use the browser" (on
  unless turned off; the gateway also needs the request to say it's from an iPhone app with
  the browser). Tools `browse_*` (browser-agent.js), device tools gated `browser`.
- **2026-12-10: DuckDuckGo stays the search engine; Ask Liv is a panel over the page; the
  laptop lists' Netlify deploy waits for Luke's OK.**
- **2026-12-09: route — inside Liv, not the iPhone's default browser.** No
  `com.apple.developer.web-browser` entitlement, so Liv keeps Photos, Health and
  Universal Links. Every web link inside Liv opens here; links in other apps reach it
  through the share sheet (planned). One browser only — no separate Liv Browser app
  and no second copy. The code stays movable to its own app later if that changes.
- **2026-12-09: Amazon orders** come into Finance through the browser (a reader on
  the signed-in Amazon "Your Orders" page, like the streaming watchlist readers) —
  that's what decided the route. Planned, not built.
- **2026-12-09: one browser for all views, kept apart per Liv account** (replaces the
  2026-11-13 profile per view). The signed-in user's id picks the website data store;
  the first account on a phone took over step 1's Personal store so sign-ins carried
  over. Private browsing keeps nothing.
- **2026-12-09: News stories and email article links open in Liv's reader** (it has
  + Listen); the reader's compass button and the email long-press "Open in browser"
  open the page in Liv's browser. Other web links tapped in Liv open the browser directly.
- **Search engine (2026-12-09):** DuckDuckGo by default with a switch in ⋯ › Search with
  (Brave Search, Google); Luke hasn't picked between DuckDuckGo and Brave.
- **Passwords come from Liv's Safe** (PASSWORDS_DESIGN.md §10): ⋯ › Fill password from Safe
  → the Safe opens (Face ID) for that alone (`documents/ui.js` `loginsFor`, registrable-domain
  match), the browser fills only if the same page is still showing, in its own content world.
- **2026-12-09: all six steps built overnight** (Luke asked for every step to be knocked out
  while he slept): 2 everyday use, 3 readers, 4 encrypted sync, 5 Ask Liv about this page,
  6 Liv acts on pages. Steps 5–6: chat in a panel over the page; Liv reads a page outline
  and takes a screenshot only when stuck. No Netlify deploy (laptop lists wait for the next).
- **Engine-independent data:** bookmarks, history and tabs live in Liv's own store, not
  inside WebKit, so the engine can be swapped later without losing them (Luke asked, 2026-12-08).

## Security rules (never loosen)
- Pages load only in `LivBrowserViewController`'s own `WKWebView` — never Liv's web
  view, never an iframe in it.
- Each Liv account uses its own `WKWebsiteDataStore(forIdentifier:)` (`LivBrowserStore`);
  never the app's default store (Liv's pages and the News reader use it). Private =
  `.nonPersistent()`. App updates keep the stores.
- **No `WKScriptMessageHandler`s** on browser web views, ever. The only user script is
  Global Privacy Control's property. Liv reads a page only through what WebKit reports
  (URL, title) unless a later phase adds a reader in its own content world.
- The address bar and toolbar are native; the address shown is WebKit's.
- Certificate errors have no click-through. Plain http only after Luke confirms per host.
- Opening another app from a page always asks first.
- `TRACKING_PARAMS` in browser.js and `LivBrowserAddress.trackingParams` in the Swift
  are the same list; `addressToUrl` and `LivBrowserAddress.url(for:)` the same rules
  (test/browser.test.js checks the lists).

## Where things are
- `browser-agent.js` — step 6: the `browse_*` tool specs, the rules (confirm words, private fields, banned sites), the outline the model reads (fenced), and the runner (plugin `agent` injected); `ios/App/App/LivBrowserAgent.swift` — her screen, store, outline/action scripts in the `LivAgent` content world. Save to Watch: browser.js `isWatchTitlePage` / `watchTitleFromPage` + the Liv menu item, app.js `saveWatchFromBrowserPage`.
- `browser.js` — pure: account key, search engines, tracking parameters, address rules,
  which links route to the browser, Liv-button actions; `openInLivBrowser` (plugin injected).
- `ios/App/App/LivBrowserViewController.swift` — the screen: tabs, start page (bookmarks,
  recent), ⋯ menu, reader view, find, downloads (holding folder → Quick Look → Share),
  fill from the Safe. `LivBrowserLibrary.swift` — bookmarks, history, tabs (one file per
  account, iOS file protection; private writes nothing) and their sheets.
  `LivBrowserScripts.swift` — Liv's page scripts (extract, fill), run in Liv's own content
  worlds. `LivBlocklist.deflate` — the full block list (`scripts/build-browser-blocklist.mjs`).
- `ios/App/App/LivBrowserAsk.swift` — the Ask Liv panel (step 5); app.js `browserAsk` listener → `sendChatMessage`, open item `webpage`, `pageReadAllowed`.
- `ios/App/App/LivBrowserPlugin.swift` — the plugin (`open`, `setRouting`,
  `clearAccount`, `shouldOverrideLoad` catching tapped links in Liv's web view → the
  `browserLink` event) and the browser screen; registered in MainViewController.swift.
- `native-bridge.js` `nativeBrowser()`; app.js "Liv's browser" section
  (`bindLivBrowser`, `livBrowserAccount`, `openLivBrowserPage`, `handleLivBrowserAction`), the reader's `#articleOpenInBrowserBtn`, Mail's `mailArticleAction` "browser"; the Browse tile in
  utilities-ui.js (owned by the utilities agent).
- Swift can't be compiled in the cloud sandbox: every native change ships as a
  TestFlight build and is checked on the phone.
