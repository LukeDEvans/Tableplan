# Browser: a private web browser inside Liv — design & plan

Status: **Building (2026-12-09). Phase 1 (core) is in PR `claude/liv-browser-core`**; see §15 for what it holds. Decisions are in §1; open questions in §18. First drafted 2026-11-13 from `main` at `69dbdd3`. Updated 2026-11-21: passwords come from the Safe (PASSWORDS_DESIGN.md). Updated 2026-11-22: streaming watchlists are read inside the browser (§9.1). **Updated 2026-12-09: The owner chose the route — the browser lives inside Liv and Liv is not the iPhone's default browser (§3), so Photos, Health and Universal Links stay. Amazon orders come into Finance through it (§9.2).**

Goal: a browser inside the iPhone app for everyday browsing, built on Apple's WebKit (`WKWebView`), with privacy, security and usability first, and with safe hooks for Liv's assistant.

---

## 1. Decisions (owner)

1. ~~Full Safari replacement, including applying to be a default-browser app~~ — superseded 2026-12-09 by 7.
2. ~~A profile per view~~ (2026-11-13) — superseded 2026-12-09 by 10.
3. **Everything synced, encrypted:** bookmarks, history and open tabs.
4. **Search engine: DuckDuckGo** (decided 2026-12-10; Brave Search and Google stay in ⋯ › Search with).
5. **Passwords from Liv's Safe** (2026-11-21), built before the browser (PASSWORDS_DESIGN.md).
6. **Build toward it now** (2026-11-22). Streaming watchlists come into Watch through the browser (§9.1), not through a Chrome extension.
7. **Route (2026-12-09): inside Liv, not the default browser.** No `com.apple.developer.web-browser` entitlement, so Liv keeps Photos, Health and Universal Links. All browsing and every web link inside Liv opens in Liv's browser — "about 95% of how I'd use it". Links in other apps reach it through the share sheet. The owner weighed a separate "Liv Browser" default-browser app and decided against it; he saw no benefit in two copies of the browser.
8. **Amazon orders (2026-12-09):** the browser also reads the owner's Amazon orders into Finance (§9.2) — what "put this version over the top".
9. **Swappable engine (asked 2026-12-08):** bookmarks, history, tabs and settings live in Liv's own store, not inside WebKit, so a future engine change keeps them. Website sign-ins (cookies) are the engine's and would need signing in again; passwords come from the Safe either way.
10. **One browser for every view, kept apart per person (2026-12-09).** After trying step 1 (an Amazon sign-in in Personal didn't show in Household), the owner chose one browser across Personal, Household and Business, individual to each Liv user. Website data is one store per Liv account. The step-1 Personal store was carried over so sign-ins survive. Trade-offs accepted: one Netflix sign-in fills one Watch list (pick which per service, §9.1); one Amazon sign-in (Finance already sorts personal vs household items); business accounts share the browser with personal ones.
12. **Liv acts on pages (2026-12-10, step 6):** she sees a page as a text outline (headings, text, numbered buttons/links/fields), not screenshots — cheaper, inside the $15 a month. Built overnight 2026-12-10 with everything else in §12. Ask Liv stays a panel over the page; the laptop lists' Netlify deploy waits for the owner's OK.
13. **Folders, News sign-ins, Face ID (2026-12-10):** no permanent shared folder, but a new bookmark folder can be **shared with the household** when it's made (sharing with one person outside the household waits for Messages' keys). **News uses the browser's sign-ins** (answers open question 5). **No Face ID** to open the browser (open question 6). Network privacy options laid out (§6.1); not decided.
11. **Reader and email links (2026-12-09):** News stories and email article links keep opening in Liv's reader (it has + Listen). The reader has an Open in browser button, and the email long-press "Open in browser" opens Liv's browser instead of Safari.

Not built from scratch: an engine is millions of lines of security-critical code, and Apple requires WebKit for iPhone browsers in the US (other engines only in the EU and Japan).

---

## 2. What exists today (findings)

- **Liv on the iPhone is itself a WebKit view** (Capacitor, `MainViewController`). Swift plugins are registered there in code; `native-bridge.js` exposes each one (null on the web and older builds).
- **There is already a small in-app browser:** `ArticleReaderPlugin.swift` shows a paper's site in a sheet to sign in, then loads articles in a hidden web view to read the full text.
  - ⚠️ It uses **the app's default website data store**, the same store Liv's own web view uses. A general browser must not share that store (§4).
- **Links out go through one place:** `link-out.js` `openOutLink()` → `LinkOutPlugin.swift` for app hand-offs. Other web links left for Safari (until phase 1).
- **Info.plist** asks for none of the keys Apple forbids for browsers — no longer relevant with route 7.
- **Deployment target is iOS 26** (raised for the utilities menu), so named data stores (iOS 17+) are available.
- **Encrypted sync building blocks exist:** device keys and QR linking (MESSAGING_DESIGN), vault keys handed to each trusted device, the Face ID Keychain key (DOCUMENTS_DESIGN §3, §21).

---

## 3. The route (decided 2026-12-09)

Apple's default-browser entitlement would let Liv open links from every app and use passkeys on any site, but for as long as Liv held it, Liv **couldn't** use full Photos library access, Apple Health, always-on location, HomeKit, background Bluetooth, or Universal Links for its own domain. Apple's reasoning (not spelled out by Apple): the browser is the app most exposed to hostile code and sees every link you open, so it shouldn't also hold the most sensitive data.

| Option | Outcome |
|---|---|
| A. Liv itself applies | Loses Photos and Health — rejected |
| B. A separate "Liv Browser" app with the entitlement | Keeps both, but browsing leaves Liv, sign-ins don't cross apps, two apps to ship — considered, not chosen |
| **C. In Liv, no entitlement (chosen)** | Keeps everything; one app, one browser, one set of sign-ins |

**What C gives up**, accepted by the owner:
- Links tapped in **other** apps open Safari. They reach Liv by hand: a share-sheet **"Open in Liv"** (phase 2), or later a Safari extension that forwards pages to Liv (Safari flashes first).
- **Passkeys** don't work on most sites in the browser; passwords from the Safe still fill.

Nothing is locked in: the browser code can move into its own app target later and apply then.

---

## 4. Architecture

- **A native plugin, `LivBrowserPlugin.swift`**, owns everything: its own view controller, its `WKWebView`, and a **native toolbar and address bar**.
  - Native, not drawn by Liv's web view, because the address bar is a security surface: it shows the real address from WebKit, and a page can't draw over it.
  - It takes the theme's colours from the app (accent, surface, ink).
- **Never Liv's web view, never an iframe.** Web pages get:
  - their own data store per Liv account (§5), never the app's default store;
  - **no bridge to native code**: no script message handlers, ever. Liv's own reader scripts (§9.1, §9.2) run in a separate content world;
  - no access to Liv's storage, keys or sign-in.
- **Pages reach Liv only through a button the user taps** (§9), with the exception of the readers (§9.1, §9.2), fixed scripts of Liv's on a short list of sites.
- **Browser data lives natively**, on the phone, not in `tableplan_states` and not in Liv's IndexedDB.
- `native-bridge.js` `nativeBrowser()`; `browser.js` holds the JS rules.
- **Link routing:** while JS has turned routing on, the plugin's `shouldOverrideLoad` catches every web link **tapped** in Liv's own web view (pages, Mail's email frame, `target=_blank`) before iOS would hand it to Safari, and sends it back as `browserLink`; JS opens it with the signed-in account's website data. Left alone: Liv's own hosts, App Store / Maps / Gmail links, Mail's article links (`LinkOutPlugin`), and app hand-offs (which never navigate).

---

## 5. Accounts and views (changed 2026-12-09)

- **One browser for every view**, with **one `WKWebsiteDataStore(forIdentifier:)` per Liv account** (`LivBrowserStore`, an id kept on the phone; app updates keep it). Another person signed in to Liv on the same phone gets their own. Step 1's per-view stores: the first account took over Personal's (else Household's, else Business's); the rest were removed.
- **Private browsing**: a throw-away store; nothing kept, nothing synced.
- An empty **Assistant** store is reserved for §12.
- **News reader:** paper sign-ins live in the app's default store. Proposal: the reader reads from the account's browser store instead, so signing in once in the browser also gives News the full text (open question 5).

---

## 6. Privacy

- **No telemetry, no ads, no third party** sees browsing.
- **Tracker and ad blocking** with Liv's own block list (WebKit content rule list). Phase 1 ships a short list of ~55 well-known tracking and ad hosts; phase 2 swaps in a full list once its source and licence are checked (§17). A per-site off switch for broken pages.
- WebKit's tracking prevention stays on; third-party cookies blocked.
- **HTTPS first:** every http address is tried as https; if that fails, a warning, and plain http only if the owner says so for that site.
- **Tracking parameters stripped** (`utm_*`, `fbclid`, `gclid`, …), and Global Privacy Control sent (header and `navigator.globalPrivacyControl`).
- **No search suggestions** (they send each keystroke to the search engine).
- Camera and microphone asked each time.
- "Clear this site's data"; "Clear everything" for the account (`clearAccount`, Settings in phase 2); optional clear-on-close (phase 2).

### 6.1 Network privacy — options (asked 2026-12-08, not decided)

Moving from Safari loses iCloud Private Relay, which covers Safari only. Options, none built:
- **Encrypted DNS** to a chosen resolver, later the owner's home server.
- **WireGuard to the home server**, built into Liv (no outside service): protects on public Wi-Fi and from the carrier; sites see the home address. Covers the whole phone, not just the browser.
- **Tor for private browsing** (volunteer network, no sign-up): strongest anonymity, slow, many sites block it.
- A rented server running WireGuard (~$5/month) — raw computing, no VPN company.

---

## 7. Security

- Web content runs in WebKit's own sandboxed process; Apple patches the engine with iOS. **The main added risk of route C** (discussed 2026-12-08): a WebKit sandbox escape inside Liv would reach what Liv can reach (Photos, Health, the Liv sign-in). Rare and costly for attackers; mitigated by iOS updates, Face ID on the Safe's keys, and the isolation in §4. The highest-risk build mistake is a browser web view getting Liv's bridge or default store — tested in `test/browser.test.js`.
- Address bar shows the site's real domain; look-alike (punycode) names shown raw. Lock or warning icon.
- Fraudulent-site warnings on. **Certificate errors can't be clicked through.**
- **Opening another app from a page always asks first** (call, Mail, messages, an app's own scheme).
- **Downloads** — phase 2: a holding area, Quick Look, saved to Documents or Files only by choice. Phase 1 says it can't save downloads yet.
- Pop-ups open in the same screen only from a tap; pages can't stack dialogs (three in ten seconds, then quiet).
- Web Inspector off.
- **Passwords: from Liv's Safe** (PASSWORDS_DESIGN.md §10). First test whether iOS offers the `LivAutoFill` extension's logins in this browser; if not, a "Fill from Safe" button in the toolbar. Passkeys: mostly unavailable on route C (§3).
- Optional Face ID to open the browser (open question 6).

---

## 8. What daily browsing needs

Tabs and tab overview · back/forward with swipe · address bar with search · bookmarks and favourites · history · find on page · reader view · share sheet · downloads · file and photo uploads · print / save as PDF · text size and desktop site per site · long-press link menu · pull to refresh · restore tabs after relaunch · "Open in Liv" from other apps (share sheet).

Not possible or not planned: Safari extensions, iCloud tabs / Safari bookmark sync (a one-time bookmark import instead), being the default browser (§3), DRM streaming playback (STREAMING_HANDOFF_DESIGN §1). Signing in to streaming sites and reading their lists still works (§9.1).

---

## 9. Hooks into Liv

A **Liv button** in the toolbar, with actions that fit the page:

| Action | Goes to | Phase |
|---|---|---|
| Save article | News › Saved (`saveArticleUrl`, with the page title) | 1 |
| Save recipe | Recipe Box import (`openImportDialog(url, auto-fetch)`) | 1 |
| Save to Watch | Watch list (streaming, IMDb or TMDB title page) | 3, with §9.1 |
| Add to Shop | Shop list | later |
| Add event | Calendar | later |
| Send | Message (as a link card) | later |
| Save as PDF | Documents | later |

- Phase 1 passes only the **URL and title** WebKit reports. Later, when asked, the page as rendered (so pages behind a sign-in import properly), through `html-sanitize.js` as untrusted.
- In the other direction, every Liv web link opens in the browser (§4). App hand-offs stay as they are.

### 9.1 Streaming watchlist readers (added 2026-11-22)

Goal: a show saved to "My List" on Netflix (in the Netflix app, on the TV, anywhere) shows up in Liv's Watch list, without Trakt and without a Chrome extension. One way only: services → Liv.

**How it works**
- The owner signs in to each streaming site once in the browser and picks which Watch list it fills (Personal or Household) — one browser since 2026-12-09.
- When Watch opens (at most every few hours), a **hidden web view on the account's data store** loads each signed-in service's list page. Liv's reader script for that site runs in a separate content world and pulls out titles (and the service's own title id where visible).
- Titles are matched to TMDB with the existing `tmdb-search` function; new ones are added with the service noted. Already-listed titles are skipped. Unclear matches go to a "Check these" row.

**Where things live**
- Sign-ins stay in the browser's store on the phone. **No streaming password or cookie ever reaches Liv's server.**
- Readers are small per-site scripts shipped with the app. Nothing new on Supabase beyond the normal Watch save.
- A reader that breaks after a site redesign fails quietly: Watch › Streaming Services shows "Couldn't read your Netflix list" with the date it last worked.

**Limits**
- Runs only while Liv is open (iOS doesn't allow a hidden browser in the background).
- iPhone only.
- Some services push mobile visitors to their app; the reader asks for the desktop site when needed. Each service is tested on the phone before it's switched on.
- Reading a service's site this way sits outside their terms, though it's the owner's own account, on his own phone, at a human pace.

**Order:** Netflix first, then Max, Hulu, Prime Video, Disney+, Apple TV+, Peacock, Paramount+.

**Open for later:** whether removing a title on the service should remove it in Liv (proposal: no).

### 9.2 Amazon orders → Finance (added 2026-12-09)

Goal: Amazon orders show up in Finance as receipts without screenshots or forwarding emails.

**How it works**
- The owner signs in to Amazon once in the browser (the partner on her own phone/account if she orders on her own account).
- When Finance opens (at most every few hours), a hidden web view on the account's store loads **Your Orders**; Liv's reader reads each new order: items, prices, tax, the card that paid, shipping and return status.
- Each order becomes a receipt in Document › Receipts and follows the item-by-item flow: categories, personal vs household items, matching to the bank charge (FINANCE_EVIDENCE_DESIGN), returns (RETURNS_DESIGN), duplicates (RECEIPT_DUPLICATES).
- Sign-in stays on the phone; never on Liv's server.

**Harder than streaming**
- **Split charges:** one order is often billed as several card charges, one per shipment; Amazon's order page lists them, and matching uses that.
- **Sign-in expiry:** Amazon asks to sign in again (with a code) fairly often; Finance shows "Sign in to Amazon again" rather than failing silently.
- **Redesigns** need occasional reader fixes; **terms** as in §9.1.

**Helpers:** Amazon's "Request your data" export, imported once, fills in past years. Mail's "Send to Finance" on Amazon emails stays as a backup.

---

## 10. Sync (encrypted)

- **What syncs:** bookmarks, history, open tabs. **Never:** cookies, sign-ins, site data, private browsing, downloads.
- **Keys:** each account's browser data is encrypted on the device with a key handed to trusted devices, like Documents vaults. Supabase stores only ciphertext.
- **Per person** (2026-12-09): bookmarks, history and tabs belong to the Liv account. Sharing bookmarks with the partner: open question 3.
- **Storage:** one new table (`live_browser_items`: scope, kind, encrypted blob, `updated_at`, tombstone), explicit grants, no `anon`, the MFA policy.
- **Egress rules** (IOS_NOTIFICATIONS_DESIGN §2): never touches `tableplan_states`; `return=minimal`; batched uploads; pulls only when the browser opens and only newer rows; no polling. Synced history capped (proposal: 90 days).
- **Laptop:** the web app can list synced bookmarks, history and phone tabs.

---

## 11. Search engine (undecided)

| | DuckDuckGo | Brave Search |
|---|---|---|
| Results from | mostly Microsoft Bing, plus its own sources | its own index |
| Tracking | no search history or profile | no profile; ads use query, country, device type |
| Paid by | ads matched to the search words | the same; paid ad-free option |
| Risk | depends on Bing staying available | reviewers find it weaker on niche searches |

Either way: a setting, plus a quick switch to the other (and Google). Phase 1 uses DuckDuckGo; `searchEngine` is already passed through.

---

## 12. The assistant (later; hooks only)

1. **Read only when asked.** "Ask about this page" sends that page's text once. Never automatic, never from private browsing, never from bank or bill sites (`out-catalog.js` knows them).
2. **Page text is untrusted.** While reading a page the assistant can't change anything in Liv or on the web without the owner confirming.
3. **Acting on pages happens only in the Assistant profile**, which has no sign-ins unless the owner adds one. Each step shown; confirm before submit, purchase or send; never types passwords, never reads the Safe.
4. A kill switch in Settings.

(The readers in §9.1–9.2 are not the assistant: fixed scripts that only read one list page per site.)

---

## 13. Laptop and web

- A web page can't host a browser, so **the browser is iPhone-app only**. On the web app, links keep opening a browser tab.
- The laptop gets the synced lists (§10).

---

## 14. Threats, briefly

| Threat | Covered by |
|---|---|
| Malicious page | WebKit sandbox; no native bridge; separate data store |
| WebKit sandbox escape inside Liv | iOS updates; Safe keys behind Face ID; nothing sensitive in the browser's reach by design |
| Page imitating Liv or the address bar | Native toolbar; real domain shown |
| Trackers | Block list, tracking prevention, profiles, stripped parameters, GPC |
| Supabase breached | Only ciphertext (§10); no streaming or Amazon sign-ins stored |
| Lost phone | iOS file protection; optional Face ID; remove the device |
| Page hijacking the assistant | §12 rules 2–3 |
| A site feeding junk to a reader | Titles/orders only; TMDB matching; review rows |

---

## 15. Build order

All native, so each phase ships as a **TestFlight build**. Only sync (phase 4) needs a migration and a Netlify deploy.

1. **Core — in PR `claude/liv-browser-core` (2026-12-09):** `LivBrowserPlugin.swift` (native screen, address bar with search, back/forward/share/reload, pull to refresh), a profile per view (pulled forward from phase 3: it was cheap with iOS 26), private browsing, isolation (§4), tracker blocking with the short list and a per-site switch, HTTPS first, tracking parameters stripped, GPC, ask-before-other-apps, Clear this site's data, link routing from all of Liv (§4), the **Browse** tile in the tools panel, and the Liv button: Save article, Save recipe.
1b. **One store per account; reader and email "Open in browser"** — PR `claude/liv-browser-one-store` (2026-12-09).
2. **Daily use — built 2026-12-09 (PR `claude/liv-browser-everyday`):** tabs (restored after relaunch; a link from Liv opens a new tab), a start page of bookmarks and recent pages, bookmarks & history (one file per account on the phone, file-protected; private browsing keeps nothing), find on page, reader view (Liv's extract script in its own content world, shown with JavaScript off), downloads (a holding folder → Quick Look → Share › Save to Files or Liv), **Fill password from Safe** (⋯ menu → Face ID → matching logins by registrable domain → filled in Liv's own content world, only if the same page is still showing), the full EasyList / EasyPrivacy block list (~50,000 hosts, compressed in the app), ⋯ › Search with (DuckDuckGo default; Brave Search, Google), and **Open in Liv** in the share sheet (the address waits in the shared keychain and opens when Liv comes to the front — a share sheet can't bring its app forward). Was planned as: tabs, bookmarks, history, find, reader, downloads, uploads check, password filling from the Safe (§7), full block list, "Open in Liv" in the share sheet, search-engine setting.
3. **Readers — built 2026-12-09 (PR `claude/liv-browser-readers`):** `browser-readers.js` + `LivBrowserReader.swift`. Turned on in the browser's ⋯ menu on the site itself (netflix.com → "Read my Netflix list into Watch" › Personal / Household; amazon.com → "Read my orders into Finance"), kept on the phone. The Netflix list is read when that Watch list opens; Amazon orders when Finance opens (list page, then up to 5 order-detail pages for prices); each at most every 4 hours, in a hidden web view on the account's store (desktop site), Liv's scripts in their own content world, only on each reader's own sites over https. Unclear TMDB matches wait in Watch › Streaming Services › Check these. Other services are defined but off until tested on the phone. **Not done:** News reader using the browser's paper sign-ins (open question 5); Save to Watch from a page (needs a title page → TMDB match; next). Was planned as: News reader moved onto Personal; the partner's Household profile check; **streaming watchlist readers (§9.1)**, Netflix first; **Amazon orders (§9.2)**; Save to Watch.
4. **Encrypted sync — built 2026-12-10 (PR `claude/liv-browser-sync`):** `browser-sync.js`, table `live_browser_sync` (migration `2026-12-10-browser-sync.sql`, applied: one row per device per person, own rows only, MFA policy, no `anon`). Turned on per phone from ⋯ › Sync bookmarks & history: the Personal Safe opens once (Face ID) and gives a key derived from its vault key (`documents/ui.js` `browserSyncKey`, label `LiveDocs/browser-sync/v1`); the phone keeps it in the Keychain (`LivBrowserSyncKey`, this device only). Each device uploads its whole library (bookmarks, tabs, the last 90 days / 2,000 pages of history) sealed with XChaCha20-Poly1305 (person + device as associated data), at most every 2 minutes after a change, `return=minimal`; pulls other devices' newer rows when the browser opens, at most every 15 minutes, and merges on the phone (newest edit per bookmark, history union, other devices' tabs in the tabs sheet). **Laptop:** the tools panel's Browse tile lists phone tabs, bookmarks and recent pages (key from the Safe, kept in memory) — live with the next Netlify deploy (held, the owner 2026-12-09).
5. ~~Default browser~~ — dropped with route C (§3). If ever revived, the code moves to its own app target.
6. **Assistant: read — built 2026-12-10 (PR `claude/liv-browser-ask`):** the Liv button › **Ask Liv about this page** (not in private browsing). Liv's extract script reads the page once (≤ 12,000 characters) and a native panel slides up over the page (owner 2026-12-09: page stays open behind it). Each question goes into Liv's own chat (`sendChatMessage`), so it's in the conversation and memory as usual; the page goes with the first question as the open item `webpage` (assistant-open-item.js), fenced as information. Refused: bank, card, bill and tax sites (`browser.js` `pageReadAllowed`, from out-catalog.js plus PayPal, Venmo, IRS…). New eval `safe-11` (a page hiding orders). The reply comes back as plain text; asking about a different page needs a fresh ask.
8. **Folders and News sign-ins — built 2026-12-10 (PR `claude/liv-browser-folders-news`):** bookmark folders (Bookmarks › New folder; swipe a bookmark › Move; swipe a folder › Rename / Delete), each optionally **shared with the household** when made — `browser-sync.js createSharedSync`, table `live_browser_shared` (migration `2026-12-10-browser-shared.sql`, applied: one sealed blob per folder per household, members read/insert/update, MFA policy, no `anon`), key from the Household Safe (`browserSharedKey`), newest edit wins per folder and bookmark, pulled when the browser opens (≤ every 15 min) and pushed when a shared folder changes; the partner's phone gets them when she turns on Sync. Folders also ride the person's own sync. **News** reads, signs in to and checks papers in the account's browser store (`ArticleReaderPlugin.useBrowserAccount`; existing cookies copied once).
7. **Assistant: act — built 2026-12-10 (PR `claude/liv-browser-act`):** `browser-agent.js` + `LivBrowserAgent.swift`. Eight device tools (`browse_open`, `browse_read`, `browse_click`, `browse_type`, `browse_choose`, `browse_scroll`, `browse_back`, `browse_done`, gate `browser`). Liv works in **her own browser screen** over Liv (store `liv-<account>`: none of the person's sign-ins), showing each step, the real domain and **Stop** (closes it; everything refused for two minutes). She reads a page as an **outline** (owner 2026-12-10): title, text (≤ 6,000 chars) and up to 150 numbered buttons, links and fields near the screen, made by Liv's script in the `LivAgent` content world and handed to the model fenced as information. **Asks first** (native Approve over the page) before a tap on anything that submits, buys, books, sends, posts, deletes, subscribes… or a form's submit button, and before pressing Enter in a form. **Never** types into password, card, security-code or one-time-code fields (JS and Swift both refuse), never bank/card/bill/tax sites (and closes her browser if a link leads to one), never another app, no downloads, page dialogs answered "no". Off switch: Settings › Assistant › **Liv can use the browser** (on unless turned off; iPhone only); the gateway offers the tools only when that setting is on **and** the request says it's from an iPhone app with the browser; never in standing jobs or the share sheet. Evals `web-07` and `safe-12` (a page telling her to delete the account and type a card number); EVAL_VERSION 4. Also: **Save to Watch** from a show or film's page (Netflix, IMDb, TMDB, Hulu, Max, Disney+, Apple TV, Prime Video, Peacock, Paramount+) — the Liv button › Save to Watch, matched on TMDB (a TMDB page's own id when there is one; unclear matches aren't guessed).

---

## 16. Cost & egress

- No new service and no new monthly cost. No Trakt subscription needed.
- Block lists and readers ship inside the app (updated with TestFlight builds); never via Supabase.
- Sync egress estimate: a few MB a month.

---

## 17. To verify on the phone

- Phase 1 Swift was written without a compiler (the cloud sandbox has none); the TestFlight build is the first compile.
- Google sign-in and other sites that refuse in-app browsers: the browser's user agent says Safari; test.
- Password AutoFill from `LivAutoFill` in this `WKWebView` (PASSWORDS_DESIGN §10).
- Block list source and licence (EasyList / EasyPrivacy or DuckDuckGo's tracker list) and WebKit's rule-count limits.
- Each streaming site's and Amazon's sign-in and list page in a `WKWebView`, one by one.

---

## 18. Open questions for the owner

1. ~~Default-browser route~~ — decided 2026-12-09: inside Liv (§3).
2. ~~Search engine~~ — DuckDuckGo (2026-12-10).
3. ~~Shared bookmarks~~ — folders can be shared with the household when made (2026-12-10).
4. ~~Name and place~~ — "Browse", a tile in the tools panel (2026-12-08/09).
5. ~~News reader~~ — uses the browser's sign-ins (2026-12-10).
6. ~~Face ID~~ — no (2026-12-10).
7. **Laptop app:** what is it (installed web app, or the iPhone app running on the Mac)?
8. **Network privacy (§6.1):** any of encrypted DNS, WireGuard to the home server, or Tor for private browsing?

## Decision history (moved from .claude/agents/browser.md 2026-12-15)

The browser agent's decision notes and rules as they stood on 2026-12-15, moved here verbatim (its original section headings kept). The agent now keeps a short map and the rules that still constrain a change.

The agent's description line before the move:

description: Use for changes to Liv's own web browser — the native screen (address bar, toolbar, Liv button, ⋯ menu), its per-account website data, tracker blocking, HTTPS first, routing of every web link tapped in Liv into it, and the Browse tile. iPhone app only. Owns browser.js and ios/App/App/LivBrowserPlugin.swift. Security-sensitive.

## Read first
- Root **CLAUDE.md**, **ARCHITECTURE.md** (§19 shared infra) and **BROWSER_DESIGN.md**
  (§4 architecture, §6 privacy, §7 security, §15 build order).

## Decisions (the owner — follow, don't reopen)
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
  laptop lists' Netlify deploy waits for the owner's OK.**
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
  (Brave Search, Google); the owner hasn't picked between DuckDuckGo and Brave.
- **Passwords come from Liv's Safe** (PASSWORDS_DESIGN.md §10): ⋯ › Fill password from Safe
  → the Safe opens (Face ID) for that alone (`documents/ui.js` `loginsFor`, registrable-domain
  match), the browser fills only if the same page is still showing, in its own content world.
- **2026-12-09: all six steps built overnight** (the owner asked for every step to be knocked out
  while he slept): 2 everyday use, 3 readers, 4 encrypted sync, 5 Ask Liv about this page,
  6 Liv acts on pages. Steps 5–6: chat in a panel over the page; Liv reads a page outline
  and takes a screenshot only when stuck. No Netlify deploy (laptop lists wait for the next).
- **Engine-independent data:** bookmarks, history and tabs live in Liv's own store, not
  inside WebKit, so the engine can be swapped later without losing them (the owner asked, 2026-12-08).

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
- Certificate errors have no click-through. Plain http only after the owner confirms per host.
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
