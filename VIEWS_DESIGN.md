# Views: Personal, Household, Business — design & plan

Status: **DIRECTION AGREED (owner, 2026-10-20). Build step 2 (the view shell) merged to `main` in #140 (§13) and deployed 2026-10-20 with the data split (#143). Step 1's migration (`migrations/2026-10-20-views-spaces.sql`, §2.1) applied to prod 2026-10-20. Steps 3–6 and 8 built on `claude/views-data` (§14). Step 7 partly (Google calendars need nothing extra; Finance accounts wait on a decision, §11). Step 9 (TestFlight) is the owner's.** Written from the design docs and the decisions in §10; items marked *check in code* still need confirming on `main` before their step is built.

Goal: the app splits into three views, each with its own pages, data and look:
- **Personal** is the user's own space.
- **Household** is shared with everyone in the household.
- **Business** is shared with everyone in the business.

You switch between views by swiping on the view band. For now only the owner (admin) has more than one view; his partner has Household only.

---

## 1. The three views

| View | Pages | Shared with | Page menu |
|---|---|---|---|
| **Personal** | The whole app as it is today (all page groups) | Nobody: always that user's alone | Grouped accordion (PAGE_GROUPS_DESIGN) |
| **Household** | Calendar, Meal Plan, Finance, Shop, Watch, Listen | Every household member | Flat list, no group tabs |
| **Business** | Calendar (more later) | Every business member | Flat list |

The look and UI are the same in all three views, including the dock and the news/scores ticker. What tells the views apart is mainly each view's display settings (colour scheme, light/dark, later festive themes), which are **kept per person, per view** (§6).

---

## 2. Data model

### 2.1 Spaces

*Revised 2026-10-20 after reading the live database (migration `migrations/2026-10-20-views-spaces.sql`, step 1).*

| View | Where it lives | State rows |
|---|---|---|
| **Personal** | the user (no table) | `u-<uid>:<section>` — already exists |
| **Household** | the existing household group: `live_groups` + `live_group_members` | `<groupId>:<section>` — already exists |
| **Business** | **new** `live_spaces` + `live_space_members` | `<spaceId>:<section>` in `tableplan_states` |

```sql
create table live_spaces (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'business' check (kind in ('business')),
  name text not null, created_by uuid not null references auth.users,
  created_at timestamptz not null default now()
);
create table live_space_members (
  space_id uuid references live_spaces on delete cascade,
  user_id  uuid references auth.users on delete cascade,
  role text not null check (role in ('owner','manager','employee')),
  display_name text not null default '', joined_at timestamptz not null default now(),
  primary key (space_id, user_id)
);
```

- **Why Business doesn't reuse `live_groups`:** about eight Netlify functions find "the user's group" with `live_group_members?user_id=eq.X&limit=1` and no ordering. A second membership there could make any of them pick the business group (SimpleFIN writing balances into business rows, for example). Separate tables can't be picked up by them.
- **Access:** members can read their spaces and member lists; nobody can create a space or change membership from the app. Until the Business roles are decided (decision 24), that goes through the service role only.
- **State rows:** `tableplan_states` RLS gets one more condition, "member of the space this row belongs to". The existing three (the owner's legacy `personal` row, `u-<uid>` rows, household group rows) are copied unchanged, so Personal and Household access doesn't change. Business rows use the existing section sync, and only the owner loads them, so egress stays small.
- **Security fix in the same migration:** today any household member can set her own `live_group_members.role` to `admin` (an own-row update policy plus a table-wide UPDATE grant). The views are admin-only and decided by that role, so clients may now update only `display_name` and `personal_disabled_pages` on their own row, which is all the app sends. Anon's leftover privileges on the group tables are revoked.
- **Seed:** one business space named "Business" (placeholder) with the owner as owner.

### 2.2 Where data lives

Rule: **every stored item belongs to exactly one space.** No item is ever stored in two places, which means there's no copying, no drift and no merge between views.

- **Household:** today's shared state, unchanged in place (decision 1).
- **Personal:** what is only the user's today. That's Mail, News, Recreate (Exercise, Leisure; Explore moved to Household 2026-10-22), Scores favourites, Weather locations, the user's own calendars and private Finance accounts. *Check in code* which `tableplan_states` sections and tables are already per-user and which are per-group; the migration (§8) is mostly re-labelling.
- **Business:** new and empty. Business calendar events are stored under the business space.

Egress rules carry over from IOS_NOTIFICATIONS_DESIGN §2 and the egress lessons:
- Business gets **its own rows and tables**, never extra keys inside existing hot `tableplan_states` rows.
- Don't bump `STATE_SCHEMA_VERSION`.
- No changes to `mergeStates` tombstone semantics.

### 2.3 Layers: how information flows between views

Personal is a **window** onto everything the user belongs to (decision 2):
- Personal's Calendar shows the user's own events **plus** the Household and Business calendars they've switched on, each in that calendar's own colour.
- Personal's Meal Plan **is** Household's meal plan (decision 22): one plan, owned by Household, shown and edited from Personal. There's no separate personal plan.
- These are **live reads, never copies**. A manager's edit to the business schedule shows up in every employee's Personal view at once.

**Who decides (decision 3):** the receiver opts in, one calendar at a time. For example: "Show *Acme schedule* in my Personal calendar." It's stored in the user's own settings:

```js
personalLayers: { "<spaceId>:<calendarId>": { calendar: true } }
```

- Household and Business never show Personal items.
- Personal items leave Personal only when the user shares a specific item. *(Item sharing isn't built in v1; nothing leaves Personal.)*
- Editing a layered event from Personal edits it in its home space, and only if the user's role there allows it.

### 2.4 Specific areas

- **Recipes (decision 4):** there's one recipe box, owned by Household. Personal's Meal Plan reads it. Mail AI recipe intake, the website-photo backfill and Recently deleted all target Household.
- **Finance (decision 5):** each account is assigned to Household or Personal. Joint accounts go in Household and personal accounts in Personal, and Personal can show Household accounts as a layer.
  - Alerts follow the account.
  - SimpleFIN stays one connection per user; only where each account *shows* changes.
  - *Check:* the finance durable store and backups key correctly per space.
- **Google calendars (decision 6):** each linked calendar is assigned to a view.
  - Defaults: calendars shared with the household go to Household, and the user's own primary goes to Personal.
  - Existing linked calendars are assigned once during migration, defaulting to Household (that's where they are today).
  - `gcal_links` gains a `space_id` column.
- **Reminders:** they stay per-user in `live_notification_prefs`, keyed by event id. That already works across views.
- **Watch & Listen (decision 16):** fully shared in Household. That means one watchlist, one queue and **shared play positions**: whoever played last sets where the other resumes (decision 21). Personal keeps the owner's own lists.
- **Tasks (decision 20):** they hang off the Calendar. Household's Calendar holds shared Tasks and Personal holds the user's own. Personal can show Household Tasks as a layer, the same way it shows calendars.
- **Mail AI recipe toggles (decision 23):** they stay in Settings → Mail AI, and Meal Plan settings links to them. Recipes they bring in land in Household's recipe box.

---

## 3. Who sees what

| User | Views | Swipe |
|---|---|---|
| The owner (admin) | Personal, Household, Business | Yes |
| Wife | Household only | No |

- **For now multi-view is admin-only.** It's gated by a server-checked flag, not just hidden UI. Spaces a user isn't a member of are never fetched.
- The partner's app shows the **"Household" band** in the cursive font, with no chevrons and no swiping (decision 12). Her page list is Household's six pages, which covers everything she uses (decision 13).
- **Business is visible to the owner from day one** with an empty Calendar (decision 19).

---

## 4. Switching views

**Order on screen:** Household | Personal | Business, and it's **cyclical**.
- Finger moves **right**: the view to the left slides in (Personal → Household → Business → Personal).
- Finger moves **left**: the opposite direction (decision 8).

**Where swipes count (decision 9, changed by decision 24):**
- on the **landing page**, a swipe **anywhere on the page** (not only the band), except from a text box or something that scrolls sideways itself;
- on a page, only on the **view band** in the open page menu. Swipes anywhere else on a page keep their normal meaning (card rows scroll, iOS's edge swipe, the menu's accordion).

**Switching from a page (decision 25):** with the page menu open, a swipe, the chevrons or the arrow keys change **only the menu**: the band shows the new view's name and the menu lists its pages. The page on screen, its data and its look stay as they are until a page in the new view is picked; picking one switches the view and opens that page. Closing the menu without picking keeps the current view.

The band is shown:
- on the **landing page**, below the LDE sailboat logo;
- on any **page, while the page dropdown menu is open**, where it replaces that page's own band in the header.

In both places it uses the cursive font of the page-menu tabs and the Meal Plan.

**Fallbacks (decision 10):**
- **‹ ›** chevrons on either side of the view name in the page menu (not on the landing page, decision 24);
- the **left/right arrow keys** on the laptop, active on the landing page or while the page menu is open.

**Starting view (decision 11):**
- The app reopens in the **last view used**, saved per device in localStorage.
- First launch and new devices open in Personal. The partner always opens in Household.

**Switching:**
- The new view's display settings apply immediately, including its colour scheme. That's the main cue that you've moved.
- Switching from a page lands on that page in the new view if it exists there. Otherwise it lands on the new view's landing page.
- Playback in the dock continues across switches.

**Links, routes and notifications (decision 17):**
- Every route carries its view, e.g. `#household/calendar`, `#personal/news`.
- Old routes without a view (`#calendar`, `#leisure`, notification URLs already scheduled on phones) open in **Personal**, or in the item's own view when the item is known.
- A reminder or link pointing at another view **switches automatically** and opens the item.

---

## 5. Shared chrome

- **The dock** is the same in every view and its contents don't change.
- **The ticker** is the same in every view.
  - In Personal, tapping a game opens the Scores page, as today.
  - In Household and Business, tapping opens a **small game card** (a pop-up with the score and details) and stays in the current view (decision 15). The partner can use it too.
  - *Check:* the ticker's data source must not depend on Personal's Scores page being loaded.

---

## 6. Display settings per view

Display settings are kept **per person, per view**, synced across that person's devices (decision 14):

```js
display: {
  personal:  { scheme, mode: "light"|"dark"|"auto", festive },
  household: { … },
  business:  { … }
}
```

- This is where the Light/Dark/Auto control comes back (SETTINGS_AUDIT §7.3).
- The Display screen is built per view from the start, so festive themes slot in beside the mode.
- Defaults are three clearly different schemes, so the views are distinguishable before anyone customises them.
- The setting is registered in `SETTINGS_REGISTRY` with scope **you**. The registry also gains a `view` column.

---

## 7. Settings

- Settings opens **for the current view**:
  - *Pages* shows that view's pages;
  - *Display* shows that view's scheme;
  - page settings appear only for pages in that view.
- Household and Business settings are shared with members. Only admins/owners can change them.
- The old Household/Personal scope switch (`setAllScopes`, `globalScope`, section scopes) is **retired** (decision 18). Old scope values are read once by the migration (§8), then removed.
- New screens:
  - **Calendar → "Show in my Personal calendar"**: the list of Household and Business calendars with a switch for each (the layer opt-in).
  - **Finance → Accounts**: a view picker per account.
  - **Google Calendar**: a view picker per linked calendar.
  - **Admin → Spaces**: the business name and its members/roles (just the owner for now).

---

## 8. Migration (one time, admin-run)

1. Create the owner's Business space with the owner as owner.
2. Mark the existing household group as the **Household** space. No shared data moves.
3. For each data area, decide whether it's Household or Personal, using today's per-user/per-group split and any old section `scope` values.
   - Show the owner **one confirmation screen** listing what lands where before anything is written.
4. Assign existing Google calendars and Finance accounts. Both default to Household, and the owner can move any to Personal on the same screen.
5. Retire the scope switch.

The migration must be **safe with older clients**. Older TestFlight builds don't know about views. They must keep reading and writing Household data exactly as today, and must never see or overwrite Personal or Business data.
- That means Personal and Business data lives in **new rows/tables** that old clients never load. Existing shared rows stay in place.
- *Check:* any field stripping, like the `calendar/model.js` whitelist or the recipe row column lists. A new field on an existing row is at risk; a new row isn't.

---

## 9. Build order

1. **Spaces + access:** `live_spaces` / `live_space_members`, the `tableplan_states` clause, locking `role` against self-promotion, Business space for the owner. Done: `migrations/2026-10-20-views-spaces.sql`, applied in the Supabase SQL editor 2026-10-20 and checked read-only afterwards (one business space with the owner as owner; members can't update `role`; spaces read-only to clients). Checked against a recreated copy of the live schema: `scripts/check-views-spaces-migration.mjs` (27 checks).
2. **View shell:**
   - the band on the landing page and in the open page menu;
   - swipe on the band, chevrons and arrow keys;
   - the cyclical order and remembering the last view;
   - per-view page lists (Household and Business flat);
   - routes with a view prefix and the old-route fallback.
   - At this step all three views still show the same data. It's a UI-only step, so the gestures and the look can be felt early.
3. **Display per view:** the Display screen, three default schemes, and Light/Dark/Auto back.
4. **Data split + migration (§8):** Personal vs Household, the confirmation screen, retiring the scope switch.
5. **Business calendar:** events stored under the business space; it appears in the Calendar's calendar list.
6. **Layers:** Personal Calendar showing opted-in Household/Business calendars and Household Tasks; editing in the home space. Personal's Meal Plan page points at Household's plan.
7. **Per-item assignment:** a view picker for Google calendars and Finance accounts.
8. **Ticker game card** in Household/Business.
9. **TestFlight build** (routes, band and gestures change).

---

## 10. Decisions (owner, 2026-10-20)

1. Today's shared data **becomes Household**. Personal starts with what was only the owner's.
2. Personal is a **window**: Household/Business show there as live layers, not copies.
3. Flow between views: the **receiver opts in**, per calendar.
4. **One recipe box**, owned by Household.
5. Finance: each account is **assigned to a view**.
6. Google calendars: each is **assigned to a view**.
7. Business: build the members/roles model now, **the owner only**.
8. Swipe: **finger right → Household** (order Household | Personal | Business).
9. Swipes count **on the band only**.
10. Fallbacks: **chevrons** and **arrow keys** (no dots, no tap-to-cycle).
11. Opens in the **last view used**.
12. Wife: **"Household" band, no swipe**.
13. Wife's pages: Household's six are enough.
14. Display: **per person, per view**, synced.
15. Ticker tap outside Personal: **small game card**.
16. Watch & Listen in Household: **fully shared**, including play positions.
17. Links to another view: **switch automatically**.
18. Old scope switch: **retired**.
19. Business: **visible now**, empty Calendar.
20. Tasks: **shared in Household, own in Personal**, with Household Tasks available as a layer in Personal.
21. Watch & Listen play positions: **shared, last played wins**.
22. Meal Plan: **one plan, Household's**, shown and edited from Personal.
23. Mail AI recipe toggles: **stay in Mail AI**, with a link from Meal Plan settings. This closes the SETTINGS_AUDIT open item.

Later the same day (owner, 2026-10-20, after the first deploy):

24. Landing page: **no chevrons**; on the phone a **swipe anywhere on the landing page** switches views (replaces decision 9 there; the page menu keeps band-only swipes and its chevrons).
25. From an open page, switching views in the menu **doesn't change the screen** until a page in the new view is picked.
26. The **Overview** (the day's write-up with Calendar / Tasks / Tonight) moves off the bottom of the landing page, where it widened the page and let it scroll sideways. It's **"Overview" at the top** of the landing links and the page menu and opens **a window over the current page**. **Personal view only.**
27. The **Business calendar holds only its own events**: no Bills, Meal Plan, Exercise, Tasks or Birthdays from other pages (`planShowsAppData()` in app.js).
28. **No group headings in any view** ("going back to not having the tabs"), and Personal's list drops Tasks (inside the Calendar), Meal Plan and Shop (Household only), Weather (the dock only) and Scores (back in News → Sports). The landing box loses the 240px minimum width the headings brought.
24. Business roles: **decided later**. Keep owner/manager/employee in the data now; define permissions with a security review before the first invite.

## 11. Open

- **Business permissions** (decision 24): what a manager vs an employee can do. Decide before anyone else is invited.
- **Finance accounts per view** (decision 5): The owner chose real privacy with one SimpleFIN connection split on the server (2026-10-20). Plan and open questions: [FINANCE_SPLIT_DESIGN.md](FINANCE_SPLIT_DESIGN.md).
- **Wife's Personal view:** she has none for now. If she gets one later, her current per-user items (reminders, display) carry over without migration.

## 12. Tests

- Unit:
  - the view order and cyclical swipe;
  - route parsing with and without a view prefix;
  - the last-view fallback;
  - per-view page lists;
  - layer filtering (opted-in only; Personal never leaks into Household/Business);
  - display settings resolving per person and view.
- RLS checks (PGlite with stubbed `auth`, as for the notification prefs):
  - a non-member can't read a space;
  - the partner can't read Personal or Business rows;
  - only owners change membership.
- Old-client safety: a simulated older client's save leaves Personal and Business data untouched.
- QA (390px and 360px):
  - swipe on the band from the landing page and from the open page menu;
  - chevrons and arrow keys;
  - swipes elsewhere don't switch views;
  - the partner's account shows only Household;
  - a reminder for a Household event switches views;
  - the ticker card in Household.
- Egress: no view code reads another space's rows. Check the Supabase API logs for 48h after each deploy.

## 13. As built: the view shell (step 2, branch `claude/views-shell`, 2026-10-20)

Every view still shows the same data. Nothing here touches Supabase tables, `mergeStates` semantics or `STATE_SCHEMA_VERSION`.

- **`views.js`** (pure): the order, labels, each view's pages, who has which views, the starting view, the cyclical step, swipe detection, the `view/` route prefix, and per-view display prefs. Unit-tested in `test/views.test.js`.
- **The band** (`index.html` `#homeViewBand`, `#headerViewBand`; styles under "Views: the view band" in `styles.css`):
  - under the landing logo, always shown;
  - in the header while the page menu is open, in place of the page title. Tapping the name closes the menu, as the title did.
  - Swipes count on the band only: a horizontal drag of at least 36 px, clearly more sideways than vertical. Finger right steps left (Personal → Household → Business → Personal).
  - ‹ › chevrons, and the arrow keys on the landing page or with the menu open (never while typing or in a dialog).
  - The name slides out the way the finger went; reduced motion skips it.
- **Pages:** Personal keeps the six groups. Household (Calendar, Meal Plan, Finance, Shop, Watch, Listen) and Business (Calendar) list pages flat (`setFlatPageGroups` in `page-groups.js`). Tasks isn't listed in Household; it's still reached from the Calendar.
- **Switching** lands on the same page when the new view has it, otherwise on the landing page. Opening a page the view doesn't hold (the dock's weather, a link, a reminder) moves the admin to Personal; someone with Household only stays put.
- **Who:** the admin (the server's group role, or local dev) has all three; everyone else has Household only, with the band and no chevrons. Until the role loads, the device's last-known list stands in, so a cold start doesn't flash the wrong view.
- **Last view:** `live-view-v1` on the device (account-scoped, cleared on sign-out). A boot-time guess never overwrites it.
- **Routes:** for the admin, `#household/shop`, `#business`, …; old routes without a view still work. One-view people get no prefix.
- **Display per view:** Personal (or someone's only view) keeps `state.displayPrefs`. The admin's Household and Business looks are `state.viewDisplayPrefs` (`recreate` section, stamped per view in `TRACKED_SETTINGS`), defaulting to the **Household** and **Urban Greens** themes with the person's own mode. Settings › Display edits the view on screen and says which. The iPhone icon follows the primary view only, so switching views never triggers iOS's icon notice.
- **QA:** `npm run qa:views` (62 checks at 390 px and 360 px, including the household-member case); `qa:page-groups` still 47/47; boot check passes; full `npm test`.
- **Not verified:** the iPhone app (touch on WebKit, the band beside the header's buttons on a real phone); the Great Vibes font in the screenshots (the sandbox can't reach Google Fonts, so a serif stood in).
- **Known gap:** an older app build re-saving the `recreate` section drops `viewDisplayPrefs` (it lists that section's keys itself), which resets the Household and Business looks to their defaults. Logged in ISSUES.md.

## 14. As built: data per view, Business calendar, layers, game card (steps 3–8, branch `claude/views-data`, 2026-10-20)

Read from the live database first (read-only): The owner's own Calendar (4 events), Listen (16 podcasts), Watch and Tasks are already in his personal rows; the household rows hold the shared Meal Plan, Shop list, Finance, an older podcast list and an empty calendar; his partner's personal rows are essentially empty. So **no data moves**: each view picks which row a page reads, using the existing household / personal swap.

- **Which row each page reads** (`views.js` `scopeForView`):

  | Page | Personal | Household | Business |
  |---|---|---|---|
  | Calendar | own | household | business space |
  | Tasks, Watch, Listen | own | household | own |
  | Shop | household | household | household |
  | Explore (trips) | household | household | household |
  | Meal Plan, Finance, Recipes… | household (fixed, as before) | | |

  **Explore moved to Household (owner, 2026-10-22):** it's listed only in Household (so his partner has it too), and its trips are the household's, shared, in every view, so booking emails and the Calendar's trip bars reach the list Explore shows. Before the switch the household travel row held only an older copy of Türkiye 2026; it was set to the owner's own trips (Türkiye 2026, Grand Rapids — his copies were the newest) with one SQL update. Everyone's own travel rows were left as they were (his partner's holds the same older Türkiye copy). The first switch on a device can also run `applyStoredState`'s trip safety net, which restores that device's trip backup into an empty incoming row; with the household row already holding the same trips (same ids), that only merges what's there.
- **How:** `alignScopesToView()` runs after state has loaded and on every view switch, calling the existing `setSectionScope` per section. The swap now has three scopes for the Calendar. Shadows are keyed by scope: `shadowSections[section][scope]`, stored as `live-shadow-sections-v2`, with a one-time upgrade from the old single-copy shape. The rows are the same ones RLS already protects (personal `u-<uid>`, household `<groupId>`, business `<spaceId>` since the step 1 migration).
- **Egress on a switch:** a section is written only if it has unsaved changes, and the incoming row is re-downloaded only when a ~100-byte stamp check says another device changed it. Before this, the old toggle wrote and re-read every section each time.
- **Business calendar:** `loadBusinessSpace()` reads the admin's space once at sign-in (`live_space_members` → `live_spaces`) and keeps it on the device (`live-business-space-v1`), so a cold start that left off in Business knows the Calendar's row before the network answers.
- **Layers:** Personal's Calendar sidebar has "Show in my Personal calendar" with Household and Business switches (`state.viewLayers`, per person, stamped). Layer events are read-only and marked; their detail offers "Open in Household/Business", which switches views and opens the event there as an ordinary, editable event. Household tasks come with the Household layer as task chips. Household and Business never show Personal items (the old "personal-overlay" is gone). Reminders cover every view's events; business events never feed the meal plan.
- **Display per view (step 3):** done in step 2 (§13); nothing more needed.
- **Google calendars (step 7):** a linked Google calendar is listed in the Calendar row of the view it was added in, so it already belongs to that view. No picker needed.
- **Ticker game card (step 8):** in Household and Business, tapping a game opens a small card (score, status, venue, broadcasts) from the same CDN-cached scores function, and stays in the view. `scores-ui.js` `gameCardHtml`.
- **Retired:** the household/personal switch (`setAllScopes`, the header toggle markup and CSS).
- **Verified:** `npm test` (2558; the views tests now actually run, since vitest's include list was missing them); `npm run qa:views` 83/83 (rows per view, Business calendar, layers on/off, open-in-view, game card, Home glance, household member); `qa:page-groups` 47/47; `qa-gcal` 20/20; `qa-settings`; boot check.
- **Not verified:** against the real database with two devices; the iPhone app; Listen playback across a switch (ISSUES.md).

## 15. As built: Overview window, landing swipes, menu-only switching (decisions 24–26, 2026-10-20)

- **Overview:** `#overviewDialog` (index.html) holds the old home briefing (`renderHomeBriefing` / `renderHomeBriefingPanels`, same ids). `openOverview()` from `#homeOverviewBtn` / `#titleOverviewBtn`, the first entry in each menu, shown only when the view (the menu's view, for the page menu) is Personal. The AI write-up is fetched only when the window opens, not on every landing visit. Its Calendar / Tasks / Tonight panels close the window and open the page. Picking Overview from a menu showing Personal switches to Personal first.
- **Landing swipes:** `wireLandingSwipe()` on `#homeMainPage` (same 36 px, clearly-sideways rule); skipped from inputs, from anything that scrolls sideways, and while a dialog is open. The landing band has no chevrons and no touch handler of its own (mouse drag and the arrow keys still work on a laptop).
- **Menu-only switching:** `menuViewKey()` is the view the open page menu shows (`menuViewKey.view`, null = the current view). `stepCurrentView` routes to `stepMenuView` while the menu is open on a page; `syncPageMenuToView()` lists that view's pages (flat or grouped) and the Overview entry. `commitMenuView()` runs when a page (or Overview) is picked: `applyView(view, { keepPage: true })`, then the page opens. Opening or closing the menu drops an unpicked view.
- **Checks:** `qa:views` 105/105 (no landing chevrons, Overview placement / window / panel, swipes on the logo and the list, the menu showing Personal and Business while Household's Calendar stays, closing keeps the view, picking News / Calendar / Overview switches), `qa:page-groups`, boot check, full suite.

## 16. As built: flat menus, a shorter Personal list, Scores back in News (decision 28, 2026-10-20)

- `views.js`: `VIEW_PAGES.personal` is now a list (Calendar, News, Finance, Watch, Listen, Mail, Explore, Exercise, Leisure); `isFlatView` is always true. Opening Meal Plan or Shop from Personal (a link, the Overview's Tonight panel) moves to Household (decision 17); Weather from the dock opens in whatever view you're in.
- Menus: the Tasks, Weather and Scores buttons are gone from both menus and `pageNavButtons()`; `PAGE_GROUPS` drops them. The group markup stays (flat), so headings could return in one place.
- Scores: News → Sports has Scores / Stories tabs again (the #134 change to `news-ui.js` reverted); `showScoresApp` and `#scores` open News → Sports → Scores; the Scores page markup is removed. The ticker opens a game there in Personal (a game card in Household / Business). Settings › Pages: Scores follows News's switch.
- `.home-links.page-groups` no longer has `min-width: min(240px, 80vw)`.
- Checks: `qa:page-groups` rewritten for flat menus (39), `qa:views` 110, `qa-ticker`, boot check, unit tests.


## Update 2026-12-06: Overview removed

The owner dropped **Overview** from the landing list and the page menu: Liv is becoming a full assistant and handles the day's rundown. The `#homeOverviewBtn` / `#titleOverviewBtn` entries, `#overviewDialog`, `openOverview` / `renderHomeBriefing` / `renderHomeBriefingPanels` / the briefing stream, and their styles are gone. Decision 26 and §15's Overview notes are historical. `qa:views` now checks that no Overview entry or window exists.

## Decision history (moved from .claude/agents/views.md 2026-12-15)

## Your scope (edit these)
- **`views.js`** (pure, tested in `test/views.test.js`): `VIEW_ORDER`, `VIEW_PAGES`,
  `availableViews`, `startingView`, `stepView`, `swipeStep`, `viewForPage`,
  `splitViewHash` / `viewHash`, `scopeForView`, `VIEW_TOGGLE_SECTIONS`, `rowIdForScope`,
  the mirror scope stamp (`mirrorScopeStamp`, `resolveBootScopes`) and `layerViewsFor`.
- **`page-groups.js`**: `PAGE_GROUPS` and the (now flat) menu markup helpers.
- **`app.js`**, the sections under "Views: Personal, Household, Business": `applyView`,
  `stepCurrentView`, `menuViewKey` / `commitMenuView`, `wireLandingSwipe`,
  `alignScopesToView`, `loadBusinessSpace`, and `pageNavButtons()`.
  `setSectionScope` and the shadow store are **state-sync infra** you call, not own —
  changing them is a shared-infra change.
- **Data:** `state.viewLayers` (per person, stamped). The admin's per-view looks
  (`viewDisplayPrefs`) belong to the settings agent.

## Decisions (owner) — keep these true
- Three views: **Personal** (Calendar, News, Finance, Document, Watch, Listen, Photos,
  Mail, Exercise, Leisure; Photos is Personal only until it can share into Household,
  The owner 2026-11-16), **Household** (Calendar, Meal Plan, Finance, Shop, Watch, Listen, Explore),
  **Business** (Calendar, Document — the owner 2026-12-05). Only the admin has more than one; everyone else has Household
  only, with the band and no chevrons. Multi-view is gated by the server's role, not
  hidden UI.
- Order Household | Personal | Business, cyclical; finger right steps left. On the
  landing page a swipe **anywhere** switches (no chevrons there); in the open page menu
  only the band, its ‹ › and the arrow keys switch, and they switch **only the menu**
  until a page is picked (decisions 24–25).
- Menus are **flat in every view** (decision 28). No menu entry for Tasks (inside the
  Calendar), Weather (the dock) or Scores (a News section). A new page goes in
  `PAGE_GROUPS`, both menus' markup, `pageNavButtons()` and `VIEW_PAGES` for every view
  that should hold it — `test/architecture-page-groups.test.js` checks they agree.
- **No Overview entry** (owner, 2026-12-06): the Overview window and its menu entries were removed — Liv (the assistant) gives the day's rundown now. Don't bring back a briefing entry in the menus.
- Meal Plan, Shop and Explore are Household's only; Explore's trips are the household's
  list in every view. The Business calendar shows only its own events
  (`planShowsAppData()`), and business events never feed the meal plan.
- Personal is a **window**: Household / Business calendars and Household tasks show as
  opt-in, read-only layers; editing happens in the home view. Household and Business
  never show Personal items.
- Finance in Personal reads `u-<uid>:finance` only once the person owns a personal
  account (`hasPersonalFinance`); the off-screen finance copy is never written to the
  device.
- Old routes without a view prefix open in Personal (or the item's own view); a link
  or reminder into another view switches automatically.

## Data-safety rules (these broke before — 2026-10-27)
- **Every section that switches rows between views must be in `VIEW_TOGGLE_SECTIONS`.**
  `test/architecture-view-scopes.test.js` fails if a `"toggle"` section in
  `SECTION_SCOPE` escapes the leak guards (the mirror's scope stamp, boot taking scopes
  from the local copy, and the "row still on screen" check before a refresh or conflict
  merge). Personal Listen and Watch were copied into the household rows before these
  guards existed.
- A merge or save must only ever touch the row on screen. Never write a household shadow
  wholesale from Personal; the one cross-view write (ticking a household task from
  Personal) is a fresh read plus a conditional PATCH on `updated_at`.
- **Delete lists are per view** (owner, 2026-11-11): a key whose section has a row per view
  records its deletes for the row they were made in, so removing an id from the household's
  list never removes it from a person's own (`state-sync.js` "Per-view delete lists";
  `tombstoneOwner` / `recordDeletion` / `mergeStates`' `dead` in `app.js`). A delete is
  stored under the plain key (older builds read it; older deletes stay in force) and under
  `key@owner` — `u-<userId>`, `household` or the business space's id. A merge of a row that
  is not on screen names that row's scope (`writeInactiveSection`). Read deletes with
  `deletedIdsFor(key)`, never `state.tombstones[key]`, in a per-view section. QA:
  `npm run qa:view-deletes`.
- **Emptying a row on the server doesn't stick** — merges are unions, so any device's old
  copy puts it back. Use a one-time row reset (`views.js` `applyRowReset`, 2026-10-28,
  Household Listen and Watch): write the row with a new `<section>RowReset` id and every
  key spelled out; a device whose copy lacks that id takes the row as it is. Only sections
  in `ROW_RESET_SECTIONS` carry the key (it's in their `STATE_SECTIONS`). Write the reset
  only after the code is deployed and old tabs reloaded.
- No new hot keys in existing `tableplan_states` rows, no `STATE_SCHEMA_VERSION` bump,
  no new polling; a view switch costs a stamp check, not a re-download.

## Verify
`npx vitest run test/views.test.js test/architecture-view-scopes.test.js
test/architecture-page-groups.test.js`, `npm run qa:views` and `npm run qa:view-deletes` (delete
data/tableplan-state.json first), `npm run qa:page-groups`, `npm run check:boot`. Changes
that matter on the phone (touch, the band beside the header buttons) also need a
TestFlight build — say so in its `undeployed/` entry.
