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
- files: `utilities-ui.js`, `home-assistant.js`, `home-ui.js`, `scan-route.js`, `liv-search.js`, `calculator.js`, `calculator-ui.js`, `clock-model.js`, `clock-ui.js`, `wallet-model.js`, `wallet-ui.js`, `barcode.js`, `song-recognizer.js`, `shazam-ui.js`
- state: `walletCards`, `walletCardsPersonal`, `songMatches`

## Home (Luke, 2026-12-09 — HOME_DESIGN.md)
- **Home Assistant is the hub**, on its own small box (a Home Assistant Green), not on the
  coming home server. Liv talks only to Home Assistant, over its WebSocket API, straight from
  the device — never through Netlify or Supabase. The connection is open only while the Home
  sheet is open or a Liv home tool runs; reconnects are bounded (`RECONNECT_DELAYS_MS`).
- **Home is the first tile** in the tools panel; it opens the Home sheet (`home-ui.js`): room
  tabs, readings/sensors as chips, devices three to a row; tap = main action, hold = controls.
- **Unlocking, opening a garage/gate and disarming the alarm always ask first** — from a tap
  or from Liv (`needsConfirm`). Don't add a way around it.
- The address and token are **per Liv account, on the device only**, encrypted in the
  `liv-home` store (messaging's Keychain wrap key on the iPhone). Never in synced state.
- Until they're saved the sheet and Liv's tools run the **demo home** (`demoHomeData`), and
  say so. Liv's tools: `home_status` (read) and `home_control`; quick commands ("turn off
  the kitchen lights") run instantly only when they name something in the house.

## Decisions (Luke, 2026-12-03 — supersede the menu/icon lines below)
- **Settings lives in the tools panel**: Profile and Settings tiles, then the page's own
  settings list (`#appMenu`, kept with its ids and handlers) under the page's name. No gear button.
- **The Liv button** (Luke's drawing, traced to a theme-coloured vector) replaces Settings'
  corner: **tap = Chat with Liv, hold = talk**; the speech marks pulse while listening.
  The tools button is tap only.
- **Tools open as a grid**, tiles three to a row (changed from four, 2026-12-03, for thumb reach): an icon with a small label under it.
  Chat with Liv is no longer in the list.
- **Icons are the buttons** (no square tiles), 50px, theme accent. **Shazam** uses Apple's
  one-colour Shazam icon (`SHAZAM_ICON_SVG`, from the pack Luke downloaded) in the theme's
  accent — don't redraw its shape.
- **Settings holds the page's settings**: on a page with its own, the Settings icon swaps the
  panel to that list (‹ back, page's items, then All settings); otherwise it opens Settings.
  The back arrow uses `data-tools-back` — `data-settings-back` belongs to the Settings dialog.

## Decisions (Luke, 2026-11-19 — follow, don't reopen)
- **A dropdown** from the corner button, a **plain one-line list** in the app-menu style:
  Chat with Liv, Scan, Camera, Shazam, Calculator, Clock, Wallet. No groups, no second
  line under an item. ("Talk to Liv" was dropped 2026-11-20: it opened the same chat.)
- **Icon: nine dots**; while held for talking the dots become a moving sound wave.
- **Press and hold = talk to Liv** (release sends, slide away cancels); in the chat the mic
  button talks too. Liv answers **aloud only when you talked** (typed → written only).
- **Chat with Liv** replaces the landing-page search box / "Ask Liv": instant results
  from all of the person's views under the box, "Ask Liv: …" first. One running
  conversation per person **on the device**, with **New chat**.
- **Laptop:** items that don't work there are left off (no Camera, no Shazam, no alarms).
- **Scan:** tapping it opens the scanner straight away (the photo picker where there's no
  document camera; no Camera / Library step, 2026-11-20). A photo already taken goes to
  Receipts from the **Photos** page's photo view ("Receipt", `sendToReceipts`).
  Then Liv suggests (on-device text, no AI call) Receipt / Document /
  Recipe / Article; Document asks the page (Household / Personal / Business — the one on
  screen first), folder and name. **Receipt asks which page it's for** (Luke, 2026-12-05;
  `scanPageChoices` / `showScanPageStep`): Household as before; Personal makes it a
  Personal purchase (`view: "personal"` rides on the receipt queue item) and files it
  straight into Personal › Receipts; Business files it only as a document in
  Business › Receipts (no Business books yet, so it never reaches Finance).
- **Timers' time left comes from their Live Activity** (2026-12-13): `LivClockPlugin.list()`
  reads `AlarmPresentationState` (fire date / total − elapsed), so a pause from the Watch is
  exact; the "from now" estimate is only a fallback.
- **Calculator and Clock look and work like the iPhone's** (2026-11-20). Calculator:
  black, round keys, the whole expression in the big line while typing and moved to the
  grey line after "=", ⌫ in place of AC while typing, History (list icon) and Basic /
  Scientific (calculator icon, bottom left). Clock: bottom tab bar World Clock · Alarms ·
  Stopwatch · Timers, large titles, Edit / +, wheel pickers, alarm rows with switches
  (device records `live-clock-alarms-v1` reconciled with AlarmKit by `reconcileAlarms`),
  fastest/slowest laps, timer Recents. Always dark, whatever the theme. Use our own icons,
  never Apple's artwork.
- **Clock:** alarms and timers through **AlarmKit** (iOS 26 minimum); the recipe timer
  also schedules an AlarmKit timer. Stopwatch, timers, world clocks and alarm records are
  kept per device. **Timers show on the Lock Screen / Dynamic Island / Watch** (Luke,
  2026-12-13): they're AlarmKit countdowns with a Live Activity (`LivTimerActivity.swift`
  in the widget extension), with Pause/Resume/Cancel buttons; the phone's list is the
  truth for system timers (`reconcileTimers`, on open and on return to the app).
- **Shazam:** opening it **starts listening at once** (2026-11-20); **History** (top right)
  lists songs found before. Our own wave mark, never Shazam's logo. ShazamKit behind `song-recognizer.js` (swappable adapters — Luke prefers
  not to depend on Apple); a per-person history (`state.songMatches`, the person's
  `listen` row) with Save to Listen.
- **Wallet:** cards and tickets with barcodes; **Household** (`state.walletCards`, the
  household `config` row) and **Personal** (`state.walletCardsPersonal`, the person's
  `recreate` row); **IDs live in the Documents Safe** (Face ID); links out to Apple
  Wallet / Google Wallet; payment cards stay in those wallets.

## Native pieces
- `ios/App/App/LivClockPlugin.swift` (AlarmKit), `ios/App/Shared/LivClockShared.swift`
  (alarm metadata, the stored timer details, the Live Activity's intents — in both the
  app and widget targets), `ios/App/LivWidget/LivTimerActivity.swift` (the timer Live
  Activity), `LivCameraPlugin.swift` (camera →
  photo library), `SongRecognizerPlugin.swift` (ShazamKit — needs the ShazamKit App
  Service on the App ID), and `QrScanPlugin.swift`'s `barcodes: true` option for Wallet.
  Seams in `native-bridge.js`: `nativeClock`, `nativeCamera`, `nativeSongRecognizer`.

## app.js glue (keep thin)
- "Utilities menu" section: `bindUtilitiesMenuButton`, `openUtilitySheetFor`, Scan
  routing (`routeScan`, `runScanDestination`, `scanPageChoices`, `showScanPageStep`,
  `showScanDocumentStep`, `fileBusinessReceipt`,
  `fileScanToDocuments`), `systemClockTimer`, `walletDeps`, `shazamDeps`.
- Chat section: talking (`startLivTalk` / `finishLivTalk` / `cancelLivTalk`,
  `speakLivReplyIfTalked`), instant search (`livSearch`, `renderChatSearch`,
  `openSearchRef`), and the assistant's `search` tool.
