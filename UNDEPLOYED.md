# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **Calls step 0: Call Test** · PR (calls-step0-test) · iPhone (TestFlight) + Mac app; nothing needs a web deploy. Settings › Beta › Call Test (admin): a throwaway WebRTC call (up to 4 devices) with the iOS call screen (`CallTest` plugin) to check locked-phone / background audio before calls are built (CALLS_DESIGN.md §3). Needs `migrations/2026-11-29-call-test.sql` applied (Realtime policies for `calltest:` channels). Luke: run the test on the phone + Mac app and paste "Copy results". Remove the test and its two policies when the real calls build lands.
- **Christmas app icon** · PR (christmas-icon) · iPhone only (TestFlight). Evergreen with the sailboat logo in metallic gold and a few glints (`AppIconChristmas`); follows the Christmas theme (and Seasonal in December) when "Change the app icon too" is on. Nothing for the web.
- **Controls at bottom (trial switch)** · PR (controls-at-bottom) · client only (TestFlight / next deploy). Settings › Display › Layout › "Controls at bottom": on a phone, the page header (settings, page name, tools, plus a page's own row like Meal Plan's week arrows) moves to the bottom and the dock to the top, the player's colour running up behind the clock and battery (white status-bar text on the iPhone, StatusBarStylePlugin) with the ticker under the player; menus open upward. Per person, off by default, phone widths only; switching off restores the normal layout. Post-deploy: Claude runs `scripts/qa-controls-bottom.mjs` against the live site; Luke tries it on the iPhone.
- **Christmas theme** · PR (christmas-theme) · client only (TestFlight / next deploy). New Holiday theme in Settings › Display: light = pale mint page, evergreen buttons, red window outlines; dark = evergreen #226f54 page with gold buttons and faint gold glints; red dock with a moving gold shimmer edge in both. Seasonal now runs Christmas through December, and the holiday switch picks it on Dec 25. Post-deploy: Claude checks a few pages in both modes in Luke's Chrome (contrast, dock shimmer, mail reader).
- **Finance: accounts listed by category, then person** · PR #318 · client only (TestFlight / next deploy). Accounts tab groups by category (Retirement, Credit cards…) with people as subsections; category rename/delete apply across everyone. Post-deploy: Claude checks the Accounts tab (view + ⋯ › Edit accounts) in Luke's Chrome.
- **Listen: series hold fixes from the first real early-access episode** · PR (podcast-upcoming-fixes) · client only (TestFlight / next deploy). Numbered feed titles (`725. …`) now match Apple's, and a series stays held after the announced part lands until the next morning's check. Post-deploy: nothing extra beyond the #271 entry; Claude checks the Captain Cook hold in Luke's Chrome if a series is mid-release.
