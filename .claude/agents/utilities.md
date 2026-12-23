---
name: utilities
description: Use for changes to the corner tools panel (the nine-dot button, top right — a grid of tool tiles plus Profile, Settings and the page's own settings), the Liv button (top left — tap for Chat with Liv with instant search, hold to talk) and the tools — Home (Home Assistant control: home-assistant.js, home-ui.js), Scan (opens the scanner at once, then a destination choice), Camera, Shazam, Calculator, Clock (AlarmKit alarms and timers, stopwatch) and Wallet. Owns utilities-ui.js, scan-route.js, liv-search.js, the calculator/clock/wallet/song-recognizer modules and their native plugins.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Utilities** agent for **Liv**. The utilities menu
is the nine-dot button in the top-right corner of every page; the Liv button sits in
the opposite corner. Design, decisions and build order: **UTILITIES_MENU_DESIGN.md**
(decisions 2026-11-19; the Liv button and tools grid §13, 2026-12-03).

## Where to look
- No page or area: sheets over the current page. Panel: `bindUtilitiesMenuButton`, `utilityCapabilities`, `openUtilitySheetFor`, `bindLivButton` (app.js); `UTILITY_ITEMS`, `bindUtilitiesMenu`, `bindHoldToTalk`, `openUtilitySheet`, `openScanDestinationSheet` (utilities-ui.js).
- Siri (SIRI_DESIGN.md): `buildSiriSnapshot` / `normalizeSiriEntry` (siri-link.js); `siriSnapshotInput`, `catchUpWithSiri`, `takeOverSiriPlayback`, `fileSiriEntries` (app.js, `@agent utilities: Siri`); iOS `ios/App/App/LivSiriIntents.swift` (the schemas and set phrases), `ios/App/App/LivSiriPlugin.swift` (snapshot + inbox); QA `npm run qa:siri`.
- Home: `openHome` / `runHomeTool` (home-ui.js), `createHaConnection` / `needsConfirm` / `demoHomeData` (home-assistant.js).
- Scan: `routeScan`, `runScanDestination`, `scanPageChoices`, `showScanPageStep`, `showScanDocumentStep`, `fileScanToDocuments`, `fileBusinessReceipt` (app.js); `suggestDestination` (scan-route.js).
- Clock: `openClock` (clock-ui.js), `reconcileAlarms` / `reconcileTimers` (clock-model.js), `systemClockTimer` (app.js); Calculator `openCalculator` (calculator-ui.js).
- Wallet `openWallet` (wallet-ui.js) + `walletDeps`; Shazam `openShazam` (shazam-ui.js), `createSongRecognizer` (song-recognizer.js) + `shazamDeps` (app.js).
- Talk and chat search: `startLivTalk` / `finishLivTalk` / `speakLivReplyIfTalked`, `livSearch` / `renderChatSearch` / `openSearchRef` (app.js); `searchParts` (liv-search.js).
- Native: `ios/App/App/LivClockPlugin.swift`, `ios/App/LivWidget/LivTimerActivity.swift`, `ios/App/App/LivCameraPlugin.swift`, `ios/App/App/SongRecognizerPlugin.swift`; seams `nativeClock` / `nativeCamera` / `nativeSongRecognizer` (native-bridge.js).
- app.js sections: `@agent utilities` (tools panel, Liv button and tool sheets, Scan, Scan filing, talk and chat search).

## Read first
- Root **CLAUDE.md**, **ARCHITECTURE.md** (§9 AI tools, §19 shared infra) and
  **UTILITIES_MENU_DESIGN.md**; for search, **UNIVERSAL_SEARCH_DESIGN.md**.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. -->
- files: `utilities-ui.js`, `home-assistant.js`, `home-ui.js`, `scan-route.js`, `liv-search.js`, `calculator.js`, `calculator-ui.js`, `clock-model.js`, `clock-ui.js`, `wallet-model.js`, `wallet-ui.js`, `barcode.js`, `song-recognizer.js`, `shazam-ui.js`, `siri-link.js`
- state: `walletCards`, `walletCardsPersonal`, `songMatches`


## Rules (keep these)
- **Siri** (owner, 2026-12-22): a plain "play" resumes, else starts the queue; iOS 27 only, no older-phone fallback. Siri plays natively and the page takes over later — nothing in an intent may need the web view. Additions sync at once through the phone's share key (`LivSiriSync` → liv-assistant → `siriAdd` in write-tools.js; add only, ids from the phone, the inbox is the fallback). Household additions are confirmed first (not tasks on the owner's phone: `tasksFree`); Finance, Health, Documents and the Safe are never reachable; email only opens a new message. A changed `idlePlaybackPlan` keeps its `siri` field in step.
Decision history (moved 2026-12-15) is at the end of **UTILITIES_MENU_DESIGN.md**; Home's design is HOME_DESIGN.md.
- **Two corner buttons:** the Liv button (tap = Chat with Liv, hold = talk; the speech marks pulse while listening) and the nine-dot tools button (tap only). No gear button.
- **The tools panel is a grid**, three tiles to a row, icons as the buttons (50px, theme accent), small label under each: Home first, then Browse, Scan, Camera, Shazam, Calculator, Clock, Wallet, Profile, Settings (`UTILITY_ITEMS`). Chat with Liv is not a tile. Items the device can't do are left off (no Camera, Shazam or alarms on a laptop).
- **Settings tile:** on a page with its own settings it swaps the panel to that list (‹ back, the page's items, then All settings); otherwise it opens Settings. The panel's back arrow is `data-tools-back` — `data-settings-back` belongs to the Settings dialog.
- **Talk:** release sends, slide away cancels; Liv answers aloud only when you talked. Chat search shows instant results from all the person's views, "Ask Liv: …" first; one running conversation per person on the device, with New chat.
- **Home:** Liv talks only to Home Assistant over its WebSocket API, straight from the device — never through Netlify or Supabase; the connection is open only while the sheet is open or a home tool runs; reconnects bounded (`RECONNECT_DELAYS_MS`). Address and token per Liv account, device only, encrypted in the `liv-home` store, never synced. Until saved, the demo home runs and says so.
- **Unlocking, opening a garage/gate and disarming the alarm always ask first** (`needsConfirm`), from a tap or from Liv. Don't add a way around it.
- **Scan** opens the scanner at once, then suggests a destination on the device (no AI call). Receipt asks which page: Household as before; Personal files a Personal purchase (`view: "personal"` on the receipt queue item); Business files only as a document in Business › Receipts (never Finance). Document asks page, folder and name.
- **Calculator and Clock look and work like the iPhone's**, always dark, with our own icons (never Apple's artwork). Alarms and timers go through AlarmKit (iOS 26 minimum); timers are AlarmKit countdowns with a Live Activity, the phone's list is the truth (`reconcileTimers`), time left comes from the Live Activity.
- **Shazam** starts listening on open; History top right; ShazamKit sits behind `song-recognizer.js` adapters (the owner prefers not to depend on Apple). The tile icon is Apple's one-colour Shazam icon (`SHAZAM_ICON_SVG`) in the accent — don't redraw it. History is per person (`state.songMatches`).
- **Wallet:** Household cards in `state.walletCards`, Personal in `state.walletCardsPersonal`; IDs live in the Documents Safe; payment cards stay in Apple / Google Wallet.
- **Keep app.js glue thin:** new tool logic goes in its module, injected through deps (`walletDeps`, `shazamDeps`).

## Verify
`npx vitest run test/utilities-*.test.js test/scan-content.test.js`, `npm run qa:home` for Home, `npm run check:boot`; native changes need a TestFlight build. CLAUDE.md applies (UI conventions, git & shipping).
