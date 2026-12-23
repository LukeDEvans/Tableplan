---
name: browser
description: Use for changes to Liv's own web browser — the native screen (address bar, toolbar, Liv button, ⋯ menu), its per-account website data, tracker blocking, HTTPS first, routing of every web link tapped in Liv into it, and the Browse tile. iPhone app only. Owns browser.js, browser-sync.js, browser-readers.js, browser-agent.js and the LivBrowser*.swift files. Security-sensitive.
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
- **BROWSER_DESIGN.md** (§4 architecture, §6 privacy, §7 security, §15 build order; its "Decision history" holds what moved out of this file), **PASSWORDS_DESIGN.md** §10. Don't reopen a decision; ask the owner.
- CLAUDE.md applies (deploys need the owner's OK, MFA policy on new tables); ARCHITECTURE.md §19.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. -->
- files: `browser.js`, `browser-readers.js`, `browser-sync.js`, `browser-agent.js`
- state: none — browsing never goes in tableplan_states; bookmarks, history and tabs live on the phone (LivBrowserLibrary), synced encrypted through the live_browser_sync table (one ciphertext row per device; key derived from the Personal Safe, kept in the Keychain)

## Rules (keep these)
**Security (never loosen)**
- Pages load only in `LivBrowserViewController`'s own `WKWebView` — never Liv's web view, never an iframe in it.
- Each Liv account has its own `WKWebsiteDataStore(forIdentifier:)` (`LivBrowserStore`), never the app's default store; Private = `.nonPersistent()` and writes nothing. Liv's agent uses its own store `liv-<account>` with none of the person's sign-ins.
- No `WKScriptMessageHandler`s on browser web views, ever. Liv's page scripts run only in their own content worlds (`LivBrowserScripts.swift`, `LivAgent`).
- Address bar and toolbar are native; the address shown is WebKit's. Certificate errors have no click-through; plain http only after the owner confirms per host; opening another app always asks.
- `TRACKING_PARAMS` (browser.js) and `LivBrowserAddress.trackingParams` (Swift) are the same list; `addressToUrl` and `LivBrowserAddress.url(for:)` the same rules (test/browser.test.js).
- Password fill comes only from the Safe (`loginsFor`), and only if the same page is still showing.

**Product rules**
- Inside Liv, not the iPhone's default browser (no web-browser entitlement, so Photos, Health and Universal Links stay). One browser for every view, kept apart per Liv account. No Face ID to open it.
- Every web link tapped in Liv opens here (`browserLink`), except News stories and email article links, which open in Liv's reader; app hand-offs (`link-out.js`) and Liv's own hosts are left alone.
- DuckDuckGo is the default search engine (switch in ⋯ › Search with).
- Bookmarks, history and tabs live in Liv's own store (`LivBrowserLibrary`), not WebKit's, so the engine can be swapped. Synced only as ciphertext (`live_browser_sync`, key from the Personal Safe; shared folders `live_browser_shared`, key from the Household Safe).
- News's reader uses the account's browser store (`useBrowserAccount`); app.js calls it only through `newsArticleReader()`.
- Liv acting on pages (`browser-agent.js`): she reads a text outline, not screenshots (only when stuck); native Approve before anything that submits, buys, books, sends or deletes (and Enter in a form); never passwords, card numbers or codes; never bank / card / bill / tax sites; no other apps, no downloads; Stop refuses everything for two minutes; off switch Settings › Assistant › "Liv can use the browser".
- Readers (streaming lists, Amazon orders) run at most every few hours, only while Liv is open.

## Verify
- `test/browser*.test.js`. Swift can't be compiled in the cloud sandbox: every native change ships as a TestFlight build and is checked on the phone.

## Out of scope
- The Browse tile and tools panel (`utilities-ui.js`, utilities agent); the Safe's logins (documents agent).
