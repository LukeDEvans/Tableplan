# Native iOS app (Capacitor) — Stage 0 runbook

Goal of Stage 0: get the **existing web app** booting inside a native iOS shell on
your iPhone. Nothing native-audio yet — this just proves the foundation and
surfaces the wiring issues we tackle in Stage 1. It does **not** change the web
app or its Netlify deploy; Capacitor is entirely additive.

The web assets are **bundled into the app** (your choice), so the app works
offline and frontend updates ship via an Xcode/TestFlight build — no Netlify
deploy needed for the app itself.

---

## What I already added (in the repo)
- `capacitor.config.json` — `appId: com.mrlukedevans.live`, `appName: "Live"`,
  `webDir: "dist"` (your Vite build output). **Change `appId`** if you want a
  different bundle identifier; it must match what you set in Xcode + register as
  an App ID in the Apple Developer portal.
- `native-bridge.js` — the seam for later stages. In a browser it's inert; in the
  native app `isNativeApp()` is true. Already used to **skip the service worker in
  the native shell** (a SW there fights Capacitor's asset serving and can stop the
  app booting).
- `package.json` scripts: `npm run ios:sync` (build web + copy into iOS) and
  `npm run ios:open` (open Xcode).
- `.gitignore` entries for the generated `ios/` build artifacts.

---

## Prerequisites (one-time, on your Mac)
1. **Xcode** — install from the Mac App Store, open it once to finish setup.
2. **Xcode command-line tools:** `xcode-select --install`
3. **CocoaPods** (Capacitor uses it for iOS): `brew install cocoapods`
   (or `sudo gem install cocoapods`).
4. Your **Apple Developer account** signed into Xcode:
   Xcode → Settings → Accounts → **+** → Apple ID.

## Steps
Run these from the project root (`please-ask-questions-if-i-should`):

```bash
# 1. Install Capacitor (adds the deps to package.json)
npm install @capacitor/core @capacitor/cli @capacitor/ios

# 2. Generate the native iOS project (reads capacitor.config.json)
npx cap add ios

# 3. Build the web app and copy it into the iOS project
npm run ios:sync

# 4. Open the project in Xcode
npm run ios:open
```

Then **in Xcode**:
1. Select the **App** target → **Signing & Capabilities** tab.
2. Set **Team** to your Apple Developer account, and confirm the **Bundle
   Identifier** matches `com.mrlukedevans.live` (or your chosen appId).
3. Plug in your iPhone, select it as the run destination (top bar).
4. Press **▶ (Run / ⌘R)**.
5. First run on the phone: **Settings → General → VPN & Device Management →**
   trust your developer certificate, then reopen the app.

## What to check (and report back)
- ✅ Does the app **boot and render**? Can you navigate the tabs?
- ⚠️ **Sign-in / Supabase:** does logging in work? (Auth redirects in a webview
  can misbehave — a Stage 1 item.)
- ⚠️ **Data loads:** do Finance / Mail / Media pull their data? (These call your
  Netlify functions cross-origin — CORS from the `capacitor://localhost` origin is
  a Stage 1 item.)
- ⚠️ **Gmail specifically will likely fail to authorize** — Google blocks OAuth in
  embedded webviews; moving it to a native auth flow is a planned Stage 1 task.

Tell me exactly what works and what doesn't, and I'll write the Stage 1 fixes
(CORS, auth flow, any SW/asset issues).

---

## After a code change (the update loop)
```bash
npm run ios:sync   # rebuild web + copy into iOS
# then Run again in Xcode (or `npm run ios:open`)
```
No Netlify deploy is involved for the native app.

## TestFlight from GitHub Actions (no Mac needed, works from a phone)

`.github/workflows/ios-testflight.yml` builds the app on a GitHub-hosted Mac and
uploads it to TestFlight. It runs the tests, `npm run ios:sync`, then archives,
signs and uploads. Signing is automatic via an App Store Connect API key (Apple's
cloud-managed certificate), so nothing is exported from a Mac. The build number
is a UTC timestamp (e.g. `20260928.1845`), so it always increases.
`.github/workflows/ios-compile.yml` compiles the app unsigned on every PR/push
that touches native code (`ios/**`, `native-bridge.js`, Capacitor config,
package files), so a Swift error shows up on the PR.

### One-time setup (all doable in a phone browser)
1. **Create the API key.** appstoreconnect.apple.com → Users and Access →
   Integrations → App Store Connect API → Team Keys → **+**.
   - Name it e.g. "GitHub TestFlight".
   - Access: **Admin**. Cloud-managed signing needs Admin; App Manager can
     upload but can't create the distribution certificate.
   - Note the **Key ID** and the **Issuer ID** (shown above the key list).
   - **Download** the `.p8` file. Apple lets you download it only once.
2. **Add GitHub secrets.** github.com → LukeDEvans/Tableplan → Settings →
   Secrets and variables → Actions → *New repository secret*. The GitHub mobile
   app can't edit secrets, so use the website (fine in a phone browser).
   - `ASC_KEY_ID`: the Key ID
   - `ASC_ISSUER_ID`: the Issuer ID
   - `ASC_KEY_P8`: the full text of the `.p8` file, including the
     `-----BEGIN PRIVATE KEY-----` / `-----END PRIVATE KEY-----` lines. A
     base64 of the file also works.
   - *(optional)* `VITE_VAPID_PUBLIC_KEY`: same value as in Netlify, if web
     push should work in the native build.

   On an iPhone: open the downloaded `.p8` in Files, copy its text, and paste
   it into the secret.
3. The app record (bundle ID `com.mrlukedevans.live`, team `6RTNUZR7K5`) must
   already exist in App Store Connect. It does if TestFlight has had a build.

### Sending a build
- **GitHub mobile app:** Tableplan → Actions → *iOS → TestFlight* → **Run
  workflow** (branch: `main`). To test a branch, pick it under "Use workflow
  from"; the build uses that branch unless you type a different ref.
- **Website:** the same place, under the Actions tab.
- **Or ask Claude** in a session: "send main to TestFlight". It can start the
  workflow.

About 15–25 min for the build, then 5–15 min of App Store Connect processing
before it appears in TestFlight. If a step fails, the run log shows the
`xcodebuild` errors.

**Cost:** macOS runners use GitHub Actions minutes at 10× the Linux rate on
private repos. The free 2,000 min/month comes to roughly 200 macOS minutes,
about 8–12 TestFlight builds, less whatever the compile check uses.

## Native Apple Music

In the app, Apple Music runs on Apple's native MusicKit (`AppleMusicPlugin.swift`)
instead of MusicKit JS: sign-in is Apple's own permission prompt (no popup), songs
play natively, and music keeps going with the phone locked. The browser/PWA still
uses MusicKit JS. The web side is `music-applemusic-native.js`.

**One-time setup:** developer.apple.com → Certificates, Identifiers & Profiles →
Identifiers → `com.mrlukedevans.live` → **App Services** tab → tick **MusicKit** →
Save. Without it the Apple Music API calls fail with an authorization error.
(Already enabled for `com.mrlukedevans.live` — the owner, 2026-09-30.)

**Check on the phone after a TestFlight build:** Settings → Apple Music → turn it on
→ Sign in (Apple's prompt appears) → play a Discover song; lock the phone and let it
run into the next song; use the lock-screen play/pause and next buttons.

## Signing in to Liv with Apple or Google

The website's sign-in is a redirect flow: the browser leaves for the provider and
comes back to the site. In the app that can't come back, so in the app
(`isNativeApp()`) Apple / Google sign-in runs in the WebAuth sheet
(`ASWebAuthenticationSession`, `signInWithOAuthInApp` in app.js):
`signInWithOAuth({ skipBrowserRedirect: true, redirectTo: com.mrlukedevans.live://auth-callback })`,
the sheet returns that URL, and the session is set from it (`parseOAuthCallback`:
a PKCE `?code=` or implicit-flow `#access_token=…&refresh_token=…`).
**One-time setup:** Supabase → Authentication → URL Configuration → Redirect URLs →
`com.mrlukedevans.live://**`. The email code works everywhere without it.

## Full subscriber articles (NYT, Economist, Star Tribune)

The server fetch reads article pages anonymously from a cloud IP, so paywalled
papers give it a teaser. In the app, `ArticleReaderPlugin.swift` reads them on the
phone instead: News → ⚙ Sync Settings → **Newspaper sign-ins on this device** →
Sign in opens the paper's site in an in-app browser; the login cookies stay in the
app's website data (never sent to our server). The same sign-in turns News on for
that paper: when the sheet closes, the phone checks which papers are signed in and
sends the server only that answer (NEWS_PAGE_DESIGN.md §4). Opening an article from one of the
three papers then loads it in an invisible web view with that login and runs the
extractor from `article-native-reader.js` in the rendered page. If the result still
looks cut off, the server is tried too and the longer body wins; the reader shows
"Sign in" / "Reload full article" under a cut-off body. The sheet identifies as Safari (`applicationNameForUserAgent`) and records its
steps (host + path only), which the app sends with its next status report; the server
keeps the last one as `lastTrail` in `mailnewssubs_<user>` for diagnosing a stalled
sign-in. It opens a sign-in
provider's popup as a second web view over the page, which Sign in with Apple needs
(it hands its result back to the page that opened it); **not yet confirmed on a
phone**. Google refuses in-app browsers, so use Apple or email + password. The
browser/PWA is unchanged.

**Check on the phone after a TestFlight build:** sign in to The Economist there, then
open an Economist article saved from a news email; it should load in full. Repeat for
NYT and Star Tribune.

## Share sheet: order screenshots and order summaries → Finance

The app ships a Share Extension (`ios/App/ShareExtension/`, bundle ID
`com.mrlukedevans.live.ShareExtension`): share up to 4 screenshots of an online order,
or one order-summary PDF (Amazon → order → "Order Summary" → Save), and they're read
and added to Finance. Design and auth: RECEIPTS.md → "Share sheet".
It's the app's first entitlement (a keychain group shared by the app and the
extension), which is why the CI archive is now signed ad hoc instead of unsigned.

**First TestFlight build with it:** the App Store export registers the new bundle ID
with the API key (`-allowProvisioningUpdates`). If the export fails with a profile or
bundle-ID error, register `com.mrlukedevans.live.ShareExtension` at
developer.apple.com → Identifiers (no capabilities to tick) and run it again.

**Check on the phone after a TestFlight build** (needs the `share-receipt` function
deployed): open the app once (it stores the share token), take a screenshot of an
Amazon order, tap the screenshot → Share → Live. The sheet should say "Added to
Finance" with the merchant and total; then open Finance → Insights → Receipts. For a
summary: in Amazon open the order → Order Summary → Save → Live. If Live isn't in that
sheet, Amazon is sharing a link rather than a PDF; use Print → pinch out on the preview →
Share → Live instead.

## Calendar widget (LivWidget)

A WidgetKit extension (`ios/App/LivWidget/`, bundle ID `com.mrlukedevans.live.LivWidget`)
shows the Calendar on the Home Screen and Lock Screen (owner, 2026-12-03): small (what's
next today), medium (today's list), large (the next days), Lock Screen rectangular and
inline. Long-press → Edit Widget picks the view (Personal / Household / Business, or
"Last used in Liv").

- **Data:** the app writes one snapshot per view (`calendar/widget-snapshot.js`: today +
  13 days of the Calendar's own merged list — events and open tasks; meals, workouts and
  bills left off) into the shared keychain group via the `LivWidget` plugin
  (`MainViewController.swift`) and `Shared/WidgetSnapshotStore.swift`. It writes when the
  calendar changes (every `planRangeCache.clear()`), debounced, only if the snapshot
  changed, and right away when the app goes to the background. The widget reads no
  network and costs no Supabase egress. A view's widget fills in once Liv has shown that
  view. Sign-out clears every snapshot.
- **Why a keychain group, not an App Group:** it already survives the CI's ad hoc archive
  + cloud-signed export (see Share sheet above); `scripts/ios-check-entitlements.sh` now
  checks `LivWidget.appex` carries it too.
- **Taps:** `liv-widget://open?view=…&date=…[&event=…]` (`CFBundleURLTypes` in
  App/Info.plist) → `SceneDelegate` → `LivWidgetInbox` → the plugin's `widgetOpen` event
  or `takePendingOpen()` → app.js `openFromWidget` switches view, opens the Calendar on
  that day and, for an event the Calendar edits, the event.
- **Lock Screen sailboat (owner, 2026-12-04):** a second widget in the same extension, `LivLogo` (accessory circular only): the sailboat as a vector shape (`LivLogoShape`, traced from `home-logo.png` with the strokes thickened; an image showed as a blank square on the Lock Screen) and `liv-widget://home`, which opens the landing page. No data, never refreshes.
- **Lock Screen weather (owner, 2026-12-05):** `LivWeather` (accessory circular, the sailboat's size): the condition's picture fills the circle with the temperature cut out of it as negative space (`LivWidget/WeatherGlyph.swift`; clouds are SF Symbols, the sun and moon are drawn there; check a layout change with the `Widget preview` workflow, which renders every condition on a Mac — push a `claude/<name>-preview` branch); a tap opens the Weather page (`liv-widget://weather`). The place and latest reading come from the dock ticker (`weather-ui.js` → `widgetWeatherPayload` → plugin `setWeather` → keychain `weather`). When that reading is over 20 minutes old the widget asks NWS directly (points → nearest station's latest observation, else the first hourly period; no key, no Netlify/Supabase), about every 30 minutes; nothing older than 3 hours is shown.
- **Refresh:** iOS decides; the timeline also redraws at each event's start and end and
  at midnight, so "next up" moves along without the app.

**First TestFlight build with it:** the export registers the new bundle ID with the API
key. If it fails with a profile or bundle-ID error, register
`com.mrlukedevans.live.LivWidget` at developer.apple.com → Identifiers (no capabilities)
and run it again.

## Opening streaming apps (LinkOut plugin)

`LinkOutPlugin.swift` (registered in `MainViewController.swift`) is how Watch and
Scores hand a title or a game to the service's own app — STREAMING_HANDOFF_DESIGN.md.
`open({ appUrls, webUrl })` tries each app link in order (an https link only as a
universal link, a custom scheme only if it's in `allowedSchemes`), then the website.
No Info.plist change: `open` doesn't need `LSApplicationQueriesSchemes`. A new scheme
in `link-out.js` must go in `allowedSchemes` too (a test checks).

**Check on the phone after a TestFlight build:** Settings › Admin › Beta › Link Test —
tap each service, then "Copy results" and paste them into a chat. Then Scores during a
live game: the Watch buttons open Xfinity Stream / the network's app.

## Coming next (not now)
- **Stage 1:** CORS + Supabase auth + Gmail native OAuth + confirm asset serving.
- **Stage 2:** native background-audio queue + on-device TTS behind `native-bridge.js`.
- **Stage 3:** native Apple Music. **Stage 4:** TestFlight for personal install.
