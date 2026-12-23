# Google Calendar two-way sync — design & plan

Status: **Phase 1 merged (PR #90) and deployed 2026-10-13; TestFlight pending.** Phase 2 not started. Direction approved by the owner 2026-10-12.

Goal: events and calendars added in Google Calendar appear in Tableplan automatically, and events created/edited/deleted in Tableplan on a Google-backed calendar land in Google.

**Why (the arc):** The owner and his partner currently use Google Calendar for everything. Through the transition, the owner experiments in the app while his partner stays exclusively on Google, and **both must see the same information.** Tying the app to Google in the mid-term is accepted. **Long term the app becomes the master copy and is severed from Google** (§9). Every phase is built so that exit stays cheap.

---

## 1. What exists today (findings)

**Linked Google calendars are read-only iCal scraping.**
- `state.calendars` holds Google *secret iCal URLs*. `loadCalendarEvents()` (app.js ~19235) calls `netlify/functions/google-calendar.js`, which fetches the `.ics` and parses only `SUMMARY` + `DTSTART` date + a yearly flag.
- Render (app.js ~24512–24530) projects every Google event as **all-day, no start/end time**, with id `gcal:<calendarId>:<date>:<summary>`.
- Consequences:
  - Google events never carry times, so the meal-plan "place by time of day" rule can't work for them (an 8a–4p shift can't land on lunch).
  - Ids are built from the title, so renaming an event in Google silently breaks local hides (§16) and overrides (§15).
  - No write path exists, and the iCal URL can't support one.

**Useful infrastructure already in place:**
- A working Google OAuth flow for Gmail (`gmail-auth.js` / `gmail-callback.js` / `_gmail-shared.js#getValidAccessToken`) using `GOOGLE_CLIENT_ID/SECRET`, offline refresh tokens, and a daily re-arm scheduler (`gmail-watch-rearm.js`).
- The provider registry in `calendar/sources.js` already models `readOnly` / `writable`, and `calendar/normalize.js` already produces canonical events with stable `externalId`.
- `calendar/reconcile.js` (hide/override) is pure and ready to key off real Google event ids.
- The event editor already distinguishes "this occurrence" vs "series" (exceptions + one-off split, app.js ~24356). That maps directly onto Google instance vs. master edits.

**Constraints to respect:**
- `CALENDAR_AUTHORITY_FLIP.md` holds Phase 4. Nothing here may make `calendarSources` authoritative or touch `mergeStates` tombstone semantics.
- Egress lesson: keep new per-user/per-poll state **out of `tableplan_states`** and use dedicated tables, as `mail_accounts` / `mail_sweep_state` do.
- `STATE_SCHEMA_VERSION` is finance-only. Don't bump it for this.

---

## 2. Core decision (recommended): Google is the authority for Google calendars

Don't mirror Google events into `planEvents`. Treat Google-backed calendars like the ICS sources already are: **fetched, cached per device, never written into synced state.** The only difference is that they're writable through a server function.

Why:
- **No merge/tombstone exposure.** Google events never pass through `mergeStates`, so the held authority-flip problem and delete-resurrection can't occur.
- **No echo loops and no two-master conflicts.** Each event has exactly one owner. App edits go straight to Google, then the cache refreshes.
- **Low Supabase egress.** Event data flows Google → Netlify → device. Supabase only stores tokens and small sync metadata.
- **Shared Google calendars come free.** If the owner's wife shares a calendar with him in Google, it shows up in his `calendarList` automatically.

Tradeoff: editing a Google event requires being online. Phase 2 blocks offline edits with a clear message; an offline queue is optional later (§6).

The alternative (mirror into `planEvents` with a `googleEventId` map plus a server writer into section rows) was rejected. It needs server writes into hot merged rows, loop suppression, and conflict resolution. That's far more risk for little gain.

---

## 3. Data model

New Supabase table (migration in `migrations/`), RLS: service role only.

```sql
create table gcal_accounts (
  user_id       uuid primary key references auth.users on delete cascade,
  google_email  text not null,
  refresh_token text not null,          -- consider pgsodium/vault encryption
  access_token  text, expires_at timestamptz,
  scopes        text[],
  updated_at    timestamptz default now()
);
create table gcal_channels (            -- Phase 3 only (push)
  channel_id text primary key, user_id uuid, google_calendar_id text,
  resource_id text, expires_at timestamptz, token text
);
```

In synced `plan` state, a Google-backed calendar entry in `state.calendars` gains fields but **keeps its existing app `id`**, because local events and meal-plan settings reference calendars by id (Decision #1):

```js
{ id, name, color, enabled, source: "linked",
  provider: "google-api",               // vs legacy iCal "google-ics"
  googleCalendarId: "primary" | "…@group.calendar.google.com",
  ownerUserId,                          // whose token reads/writes it
  accessRole: "owner"|"writer"|"reader",// from calendarList
  readOnly: accessRole === "reader",
  showOnMealPlan }                      // existing per-calendar switch
```

Register a provider in `calendar/sources.js`: `{ id: "google-api", readOnly: false, writable: true }`.

Device-local (localStorage, alongside the existing linked-source cache): event cache per calendar plus `lastSyncedAt`.

---

## 4. Server functions (Netlify, alongside the Gmail ones)

| Function | Purpose |
|---|---|
| `gcal-auth` | Builds the consent URL. Scope: `https://www.googleapis.com/auth/calendar` (the one configured in Phase 0; needed for creating calendars in Phase 2). Uses `access_type=offline`, `include_granted_scopes=true`. **Sign `state`** with an HMAC + nonce. The Gmail flow's `state` is plain base64 `{userId}`, which is forgeable; fix it there too. |
| `gcal-callback` | Exchanges the code and upserts `gcal_accounts`. Redirects to `/#plan?gcal_connected=1`. |
| `gcal-calendars` | `calendarList.list` → returns calendars with id, summary, color, accessRole. |
| `gcal-events` | `events.list` per calendar with `singleEvents=true` over a window (e.g. −60d…+400d). Delta mode uses `updatedMin=<lastSyncedAt>&showDeleted=true`. Returns normalized events (see mapping). Authorizes that the caller owns the token **or** the calendar is household-visible (`showOnMealPlan`) and the caller is in the same `live_group`. |
| `gcal-write` | `{op: insert\|patch\|delete, calendarId, eventId?, scope: "instance"\|"series", event, etag}`. Sends `If-Match: etag`. A 412 means it changed in Google: return the fresh event and let the client re-prompt. |
| `gcal-watch-rearm` *(Phase 3)* | Hooked into the existing daily schedule: renews `events.watch` channels. |
| `gcal-webhook` *(Phase 3)* | Validates `X-Goog-Channel-Token`, bumps a tiny `gcal_sync_state.version`, and ACKs 200 always (same pattern as `gmail-webhook`). |

Share token refresh with `_gmail-shared.js#getValidAccessToken` by extracting a `_google-oauth.js`. On `invalid_grant`, clear the row and surface "Reconnect Google Calendar" in the app.

**Event mapping (Google → canonical, via `normalizeExternalEvent`):**
- `externalId` = Google `id` (instance ids for recurring occurrences); `recurringEventId` is kept for series edits.
- `start.date` → `allDay:true`; `start.dateTime` → `date` / `startTime` / `endTime` in the event's `timeZone`, converted to the viewer's local time.
- Multi-day: `end.date` is exclusive in Google, so subtract a day for `endDate`.
- `summary → title`, `description → notes`, `location → location.name`.
- `reminders.overrides[0].minutes → reminder`.
- Keep `etag` and `htmlLink`.

Real start/end times also fix meal-plan placement for Google events.

---

## 5. Client changes (app.js + calendar/)

1. **Connect UI** in Calendar settings: "Connect Google Calendar" → `gcal-auth`. After connecting, show the `calendarList` with a toggle per calendar (default on for owned calendars, off for subscribed ones like holidays). New calendars added in Google show up on the next list refresh with a "New" badge.
2. **Migrate legacy iCal entries in place.** The secret iCal URL contains the calendar id (`/calendar/ical/<urlencoded-id>/private-…/basic.ics`). On connect, match each `provider`-less linked entry to its `calendarList` item, set `provider:"google-api"` + `googleCalendarId`, and **keep the app id and color**. Re-key existing hides/overrides from `gcal:<cal>:<date>:<summary>` to the new `<calId>:<googleEventId>` by matching date+title once. Leave unmatched entries on the iCal path.
3. **Fetch path.** `loadCalendarEvents()` branches:
   - `google-api` calendars go through `gcal-events` (delta after the first load), with timed events.
   - Legacy ones go through the existing iCal function.
   - The render projection (~24512) stops forcing `allDay:true` for API-sourced events.
4. **Editing.**
   - For `google-api` calendars where `!readOnly`:
     - The editor opens normally instead of showing the read-only panel (`isExternal`, ~25132).
     - Save, delete, drag/resize, and "this event / all events" call `gcal-write`.
     - The local cache updates optimistically and rolls back on error.
   - Google-backed writable calendars appear in the editor's calendar picker, so "new event in the app → lands in Google" is just picking that calendar.
   - Offline: disable save with "Needs a connection to update Google".
5. **Freshness (Phase 1–2):** refetch deltas on app open, on `visibilitychange` to visible, and every 5 min while visible. No polling in the background or when hidden. Delta requests are tiny.

---

## 6. Phases

**Phase 0: Google Cloud console — ✅ DONE (owner, 2026-10-12)**
- ✅ Google Calendar API enabled on the existing OAuth project.
- ✅ Scope `https://www.googleapis.com/auth/calendar` added to the consent screen. This single full scope covers Phases 1–2 (events, calendar list, and creating calendars for the automatic move). `gcal-auth` should request exactly this scope.
- ✅ Publishing status confirmed **In production** (owner, 2026-10-12). Keep it there: in *Testing*, refresh tokens for sensitive scopes expire after 7 days.

**Phase 1: Read via API (biggest immediate win) — ✅ MERGED (PR #90) and DEPLOYED 2026-10-13**
- As built: `migrations/2026-10-12-gcal-accounts.sql` (`gcal_accounts` + `gcal_links`), `netlify/functions/_gcal.js` + `gcal-auth` / `gcal-callback` / `gcal-calendars` / `gcal-events`, `calendar/google.js` (pure mapping + severance converter), `calendar/google-client.js` (device cache + link reconciliation), app.js glue (search "Google Calendar API sync"), panel in the Calendar sidebar's Add Calendar dialog (the old Settings → Calendars dialog was removed with the settings cleanup, SETTINGS_AUDIT.md).
- Deviations from §3–5, on purpose:
  - The app↔Google mapping is authoritative in **`gcal_links`** (server), not only on the `state.calendars` entry. Older deployed clients strip unknown fields from `state.calendars` when they re-save the plan row, so the entry's `googleCalendarId` is just a cache that every status sync re-applies.
  - A removed calendar is a `gcal_links` row with `enabled=false`, so discovery never re-adds it. Re-adding mints a fresh app id, because the old one is tombstoned.
  - Plan-calendar event ids stay `gcal:<cal>:<date>:<title>`, so hides and renames made before the switch keep working. A second same-titled event that day gets `#<googleId>` appended. Stable Google-id-based ids are a Phase 2 item (needed for editing anyway).
  - The 5-minute refresh touches only API calendars, never the legacy iCal feeds.
  - The iPhone app connects in Apple's sign-in sheet (WebAuth plugin, `?client=ios`), exactly like Gmail; `gcal-callback` sends the sheet back to `com.mrlukedevans.live://gcal`. Older app builds without the plugin are told to connect from a browser. The signed state reuses `_oauth-state.js` with its own purpose (`gcal-oauth-state-v1`).
  - Google API calendars can be switched to **Show on Meal Plan** (Edit Calendar dialog). Their timed events flow through `calendar/meal-plan-share.js` like subscribed feeds, read from the device's Google cache. After a refresh, the share is re-saved only if its snapshot actually changed.
  - Originally built on `integration`, which turned out to be far behind `main`. It was ported onto `main` the same day; `main` is the real base.
- QA: `test/calendar-google.test.js`, `test/calendar-gcal-server.test.js`, and `scripts/qa-gcal.mjs` (headless, 20 checks against the real client paths with mocked functions; run on a fresh local state).
- **Before it works in production (owner):**
  1. ✅ Migration applied to prod (2026-10-12, via the Supabase MCP). Verified: both tables exist, RLS on, no policies, only `postgres`/`service_role` hold privileges.
  2. Redirect URI `https://effervescent-malabi-e0af55.netlify.app/.netlify/functions/gcal-callback` (see 3).
  3. ✅ Redirect URI added to the OAuth client (owner, 2026-10-12).
  4. ✅ Merged to `main` (PR #90, 2026-10-13). **Remaining: a `[deploy]` (needs the owner's OK) and a TestFlight build.** No new env vars. Post-deploy steps are in `UNDEPLOYED.md`.
- Original Phase 1 scope:
- Ship: `gcal_accounts` migration, `gcal-auth/callback/calendars/events`, connect UI, in-place migration, timed events, auto-discovered new calendars.
- Also ship the **severance converter + dry-run report** (§9) now, not at the end.
- Done when: an event added in Google appears in the app with correct times on next open/focus, and a new Google calendar shows up in settings.

**Phase 2: Write-back + move to Google (automatic)**
- Ship: `gcal-write`, editor/drag/delete wiring, instance vs. series, etag conflicts, Google calendars in the picker.
- **Automatic move to Google on connect.**
  - Show one confirmation screen listing every local calendar, **pre-checked to move**; the owner can uncheck any to keep it app-only.
  - Requires the full `calendar` scope (to create calendars).
  - Household calendars are created in one owner's Google and shared to the other spouse via Google ACL.
  - Copy events with idempotency keys (`extendedProperties.private.tpEventId`) so retries or a second device can't duplicate.
  - Keep the app calendar id; flip the entry to `provider:"google-api"`.
- **New calendars created in the app default to Google.**
- **App-only fields round-trip through `extendedProperties.private`**: `showInMealPlan`, `chores`, `addToDo`, `attachment`, per-event `color`, `tpEventId`. Unit-test the round-trip, because a Google edit must never drop them.
- **Offline outbox (required, since local calendars now live in Google):** queued `gcal-write` ops in IndexedDB, replayed in order on reconnect with etag checks. Conflicts surface as a "changed in Google" prompt.
- Done when:
  - an event created/edited/moved/deleted in the app appears in Google Calendar on the phone within seconds;
  - an offline edit lands after reconnect;
  - a conflicting edit shows a clear "changed in Google" prompt.

**Phase 3: Near-real-time (optional)**
- Ship: `events.watch` push → `gcal-webhook`, re-arm in the daily schedule.
- Clients learn about changes via a cheap version check on focus, **not** a Realtime subscription on a hot table.
- Only worth doing if the 5-min focus refresh feels slow.

*(Former Phase 4, "Move to Google," is now automatic and part of Phase 2.)*

---

## 7. Tests

- Unit (vitest, `test/`): Google→canonical mapping (all-day exclusive end, timezones, DST boundary, cancelled instances), iCal-URL→calendarId extraction, hide/override re-keying.
- Function tests with mocked Google responses: 401 refresh, `invalid_grant`, 412 etag conflict, household authorization check.
- Manual QA (`POST_DEPLOY_CHECKS.md` additions):
  - Create, edit, and delete in both directions on phone and laptop.
  - Recurring "this event" vs "all events".
  - Wife's meal-plan-flagged calendar is visible on the owner's device.
  - Revoke access in Google → "Reconnect" prompt appears.

---

## 8. Decisions (owner, 2026-10-12)

1. **Authority model:** Google-authoritative through the transition; the app becomes master at severance (§9).
2. **Connect flow:** a separate "Connect Google Calendar" button, independent of Gmail.
3. **Local calendars:** automatic move to Google on connect, with per-calendar opt-out (Phase 2).
4. **Offline edits:** the outbox is built in Phase 2, not later.
5. **Phase 3 push:** only if the 5-minute focus refresh feels slow.
6. **Severance:** planned from day one, with a dry-run report (§9).

---

## 9. Severance: making the app the master copy

The end state: the app owns all calendar data and the Google connection is removed. Because Google is authoritative until then, severance is a one-time **"Bring home" import**, not a toggle.

**Converter (built in Phase 1, kept green by tests):**
- Fetch each Google-backed calendar **unexpanded** (`singleEvents=false`) to get series masters + RRULEs.
- RRULE → app `recurrence` (`calendar/recurrence.js`):
  - daily;
  - weekly + `BYDAY`;
  - monthly by day or nth/last weekday;
  - yearly;
  - `INTERVAL`, `UNTIL`, `COUNT`;
  - `EXDATE` → `exceptions`.
- Anything the engine can't express (e.g. multiple `BYSETPOS`, `RDATE`, hourly) imports as individual expanded events within a horizon and is **listed in the report**.
- Modified single instances become an `exceptions` date on the series plus a one-off event, the same pattern the editor already uses for "this event only."
- App-only fields are restored from `extendedProperties.private`.
- If `tpEventId` exists, reuse it as the app event id, so events originally created in the app keep their ids.
- Calendars keep their **app ids and colors**, so meal-plan and household references survive.

**Dry-run report** (Settings → Calendar → "Ready to leave Google?"):
- Runs the converter without writing anything.
- Shows: N events / M series import cleanly, plus a list of anything that would degrade.
- Also lists what Google-only data would be lost (guests/RSVPs, Meet links, Google attachments).
- Usable any time during the transition, so readiness is measured, not guessed.

**The cutover (needs the owner's confirmation; irreversible in spirit):**
1. Run the report; resolve or accept any flagged items.
2. Write imported events into `planEvents` through the normal local write path (ordinary merge/tombstones; no `mergeStates` changes).
3. Flip each calendar entry from `google-api` to `local`, same id.
4. Disconnect: revoke the token, delete the `gcal_accounts` row, stop channels.
5. Leave Google's copies untouched (no deletes), so Google stays a frozen backup.

**Wife's transition:** severance only makes sense when she's moving too. Soft landing option: the app publishes a private iCal feed she subscribes to in Google, so she keeps seeing everything there (read-only) while edits happen in the app.

**Readiness criteria (what "the time is right" means):**
- [ ] Phases 1–2 shipped and stable for ≥ 4 weeks with no "missing/duplicate event" bugs in `ISSUES.md`.
- [ ] Dry-run report shows everything important importing cleanly.
- [ ] The owner has used the app (not Google) as his primary calendar for ≥ 1 month.
- [ ] His partner is willing to switch, or to use the read-only iCal feed.
- [ ] Nothing Google-only (shared invites from people outside the household, work calendars) still depends on Google.

A reminder to review these is set in the owner's Reminders app.

## Decision history (moved from .claude/agents/calendar.md 2026-12-15)

The Calendar agent's scope, decisions and landmines as they stood before the agent became a code map (verbatim).

- **The week runs Saturday–Friday (owner, 2026-12-11)** — Meal Plan, Tasks and Exercise alike:
  seven days, every one with breakfast, lunch and dinner, keyed by the Saturday; day ids are
  weekday names (`saturday` … `friday`). `week-shape.js` (pure, tested) holds the days, the
  week start (`weekStartFor` behind app.js `startOfPrepWindow`) and the **move from the old
  week** (Friday dinner → next Friday lunch, keyed by the first Friday, days `friday-start` …
  `friday-finish`): app.js `migrateLegacyWeeks` runs it in `normalizeState` and at the end of
  `mergeStates`, so a stale copy from a device that hasn't caught up only fills gaps; it
  never overwrites, and old Friday-keyed weeks are dropped. liv-mcp reads old weeks too and
  moves a row's old weeks before any write. Recurring tasks' and auto-fill rules' day lists
  map `friday-start`/`friday-finish` → `friday`. QA: `node scripts/qa-week-saturday.mjs`.

- Root **CLAUDE.md** and **ARCHITECTURE.md** (§4 boundaries, §5 data, §19 shared
  infra). Use existing conventions; don't invent new patterns.
**App links (owner, 2026-10-27; APP_LINKS_DESIGN.md):** the event detail offers Apple Maps / Google Maps directions for an event with a place, **Join meeting** and **Google Calendar** for Google events (`googleEventLinks` in `calendar/google.js`; `_gcal.js` `LIVE_FIELDS` now asks for `location,htmlLink,hangoutLink,conferenceData`, device cache only), and **Pay at …** on a Bills event (its `billName`).

## Your scope (edit these)
- **Pure modules (tested — prefer adding logic here over `app.js`):** `calendar/`
  — `recurrence.js`, `model.js`, `projection.js`, `tasks-project.js`, `sources.js`
  (provider registry), `reconcile.js` (hides/overrides), `normalize.js`, `ics.mjs`,
  **`google.js`** (Google → app mapping, link proposals, RRULE → app recurrence,
  the severance converter + dry-run report), **`google-client.js`** (device event
  cache `live-gcal-cache-v1`, delta requests, link reconciliation, panel rows), and
  **`meal-plan-share.js`** (household meal-plan event share — see below), and the
  event reminders: **`reminders.js`** (pure: per-user prefs values, instances,
  notification ids, schedule diff, legacy fold), **`reminder-prefs.js`** (the user's
  `live_notification_prefs` row: cached, throttled, merge-RPC writes, offline outbox)
  and **`reminders-native.js`** (iPhone local notifications through
  `nativeLocalNotifications()` in `native-bridge.js`).
- **Server:** `netlify/functions/_gcal.js` + `gcal-auth`, `gcal-callback`,
  `gcal-calendars`, `gcal-events` (and the future `gcal-write`). OAuth state is
  signed through `_oauth-state.js` with its own purpose (`gcal-oauth-state-v1`);
  `invalid_grant` clears the account and the app shows "Reconnect". Tables `gcal_accounts` / `gcal_links`
  (`migrations/2026-10-12-gcal-accounts.sql`): service role only, never read from
  the browser. `live_notification_prefs` + `merge_my_reminders()`
  (`migrations/2026-10-13-notification-prefs.sql`): each user reads/merges only their
  own row.
- **`app.js`:** the Plan sections — `activeAppArea === "plan"`
  (`renderPlanMonthView` / `WeekView` / `DayView` / `AgendaView`, `savePlanEvent`,
  drag/resize, pinch-zoom and swipe), the Google block (search
  `Google Calendar API sync`; its `let gcal*` state is declared near the top on
  purpose, before `persist()` can reach it — keep it there), and the Tasks area,
  `activeAppArea === "do"` (its bell sits on the Calendar page). Search:
  `renderPlan`, `planEvents`, `planCalendars`, `savePlanEvent`, `loadCalendarEvents`, `gcal`,
  and the reminders block (search `Event reminders (IOS_NOTIFICATIONS_DESIGN`; its
  `let reminder*` state sits with the gcal state near the top for the same reason).
- **Data:** `state.planEvents`; `state.calendars` (linked feeds, incl. Google API
  calendars with `provider: "google-api"` + `googleCalendarId`) and
  `state.planCalendars` (ICS/local) — **authoritative**; `state.calendarSources` —
  a derived mirror rebuilt in `persist()`; `state.mealPlanSharedEvents`; Tasks under
  the `do` section.

## The owner's decisions (keep them)
- **Views (VIEWS_DESIGN.md, 2026-10-20):** the Calendar reads the row of the view on screen — Personal: the person's own (`u-<uid>:plan`), Household: the household's, Business: the business space's (`<spaceId>:plan`, live_spaces). Shadows are keyed by scope (`shadowData(section, scope)`); the old two-scope `shadowSections.plan` shape is gone. The Personal calendar shows Household / Business events and Household tasks as **layers** (`source: "layer"` / `"layer-task"`, opt-in per person in `state.viewLayers`), read-only; opening one switches to its view. **Personal's Tasks list** (owner, 2026-10-26) shows a "Household" group (that day's household tasks + its chores) while the Household layer is on; ticking one is the one write Personal makes to a household row — `setHouseholdTaskDone`: fresh read, `setTaskDoneInDoData` (only that task's `done`), conditional PATCH on `updated_at`, retried twice. Never write the household `do` shadow wholesale from Personal (a stale copy would revert others' edits). Household and Business never show Personal events (the old "personal-overlay" is removed). Business events never feed the meal plan. **Tasks has no menu entry** (owner, 2026-10-20): it's reached from inside the Calendar only. **The Business calendar shows only its own events** (owner, 2026-10-20): none of the entries other pages add (Bills, Meal Plan, Exercise, Tasks, Birthdays — `getAppDataEvents`), and no sidebar switches for them (`planShowsAppData()`).
- **Sidebar rows (owner, 2026-12-08; `calendar/sidebar.js`):** tap a calendar's **name** → its Edit Calendar window (name, colour, **Outside calendars** — any non-Google calendar can pull in .ics/AMiON links; your own calendar that gains links keeps `ownEvents: true` so it stays in the new-event list — Show on Meal Plan, Delete). **Long-press** a row (phone) or **right-click** (laptop) → menu: **Show only this calendar** (that row on, every other calendar, app row, "No calendar" and layer off), **Show all calendars**, and for calendars Edit / Delete. **An event's colour follows its calendar**; the colour saved on the event is only a fallback (old events used to keep the colour they were saved with). Events with no calendar, or whose calendar was deleted, get a **"No calendar"** row (count, the colour most carry, switch `planHiddenSources.nocal`; tap its name to move them into a calendar). QA: `npm run qa:calendar-sidebar`.
- **Month view title spells the month out** (2026-10-15): "October 2026", at every
  width (`planViewLabel`), never "Oct, 2026".
- **Phone month view: dots in the grid, the tapped day listed below** (2026-10-26,
  "option C"; replaces dots-only). At ≤560px each day shows at most three colour
  dots (tasks as one hollow dot), no titles, no "+N". Tapping a day selects it
  (`planMonthSelectedDay`, `selectPlanMonthDay`) and lists all its events, tasks and
  paydays under the grid (`renderPlanMonthDayList`, rows shared with Agenda via
  `planAgendaRowTemplate`); it no longer opens the new-event dialog — the list's **+**
  does, and its date opens the day view. Opens on today (or the 1st). Wider screens
  keep titled chips and no list. QA: `npm run qa:calendar-month`.
- **(2026-11-30) Bottom-up layout only:** the bar is ☰ 🔍 · view ▾ Today · + 🔔 (`#planBarAddBtn`, hidden in Top-down); month view's day list has no date line or + — one line per event (`.plan-agenda-start` time range, then the title with "…"; no calendar names or ↻). The header over the window shows the month's name (owner, 2026-12-02: the selected day's full date there was confusing; it named the day from 11-30 to 12-02).

- **iPhone calendar widget (owner, 2026-12-03):** `calendar/widget-snapshot.js` turns `getPlanEventsForRange` (today + 13 days) into one snapshot per view, written through the `LivWidget` plugin into the shared keychain group; the widget (`ios/App/LivWidget/`) reads nothing else and never the network. Events and open tasks only — meals, workouts, bills stay off. `planRangeCache.clear()` schedules the write, so any new calendar data path that clears the cache reaches the widget for free. CAPACITOR.md → Calendar widget.

## Domain landmines (do NOT change without flagging)
- **The authority flip is NOT PLANNED — revisit only if a feature needs it (owner, 2026-12-13).** Never make `calendarSources` authoritative or
  write to it directly, and don't touch the calendar tombstone handling in
  `mergeStates` — see CALENDAR_AUTHORITY_FLIP.md (delete-resurrection).
- **Google-backed calendars are Google-authoritative.** Their events are fetched and
  cached per device; they are **never** written into `planEvents` or any synced
  section (design §2). The app↔Google mapping lives in **`gcal_links`** on the
  server; the `googleCalendarId` on a `state.calendars` entry is only a cache that
  each status sync re-applies (older clients strip unknown fields). A removed
  calendar is a disabled link row, so discovery never re-adds it.
- **Keep the exit cheap.** Long-term the app becomes master and leaves Google
  (design §9). Anything new on a Google event must survive the severance converter:
  app-only fields round-trip through `extendedProperties.private`
  (`toGooglePrivateProps` / `fromGooglePrivateProps`), and app calendar ids + colors
  never change. Extend `buildSeveranceReport` when you add something it can't import.
- **Event ids for Google calendars stay `gcal:<cal>:<date>:<title>`** (with
  `#<googleId>` only for a same-day duplicate) until Phase 2 switches to stable
  Google ids — hides and renames depend on them.
- **Polling:** the Google refresh is deltas on open, on becoming visible, and every
  5 min while visible — API calendars only, never the legacy iCal feeds, nothing in
  the background. Don't shorten it or poll Supabase.
- **Meal-plan share** (`meal-plan-share.js`): a calendar's **Show on Meal Plan**
  switch puts its events on the household meal plan; each member's personal flagged
  events are copied (title, dates, times, repeat rule, color only — no notes,
  location, chores) into `mealPlanSharedEvents` for an 18-week window, merged per
  member. Re-save the share only when its snapshot actually changed (egress).
- **Reminders are per person** (owner, 2026-10-13): a reminder goes only to each user
  who asked for it. Choices live in that user's `live_notification_prefs.reminders`
  (`{min}` | `{off:true}` tombstone | key absent), **never on the shared event** — new
  code must not write `planEvents[].reminder` (older clients still do; their value is
  the household admin's until folded once into the admin's prefs, and only after the
  device has read the server copy). Google events remind with Google's own settings
  for the user whose token read them (`own` from `gcal-events`); a household member's
  Google reminders never fire for someone else; an app-side choice per Google series
  (`gcal:<appCalId>:<seriesId>`) overrides, and removing the key (null) goes back to
  Google's. **The app, not Google, sends reminders** (owner, 2026-10-13) — so the owner can
  see what the app sends while moving off Google.
- **Reminder egress:** the prefs row is read at most every 10 min and only when newer
  (`updated_at=gt.`); writes go through `merge_my_reminders()`; nothing touches
  `tableplan_states`. On the iPhone, scheduling is local (iOS holds ≤64; we keep the
  nearest 50 over 14 days) and re-synced on persist, focus and the minute tick, cheap
  when unchanged.
- **Calendar settings live in the Calendar sidebar** (SETTINGS_AUDIT.md): the Google
  panel, add/edit/delete and Show on Meal Plan are in the Add/Edit Calendar dialog; the
  old Settings → Calendars dialog is gone. **Legacy iCal-linked Google calendars may be
  dropped** (owner, 2026-10-13: he can re-add any he still needs), so removing the
  `google-ics` fetch path later is approved; it hasn't been done yet.
- **Recurrence is mature and fully tested** (`calendar/recurrence.js`, incl. Feb-29 /
  month-end SKIP semantics). Extend with tests; don't rewrite.
- **Do not change local-event timezone semantics** (naive local `YYYY-MM-DD` + local
  `HH:MM`). Capture time zones only at the external import boundary (ICS, Google).

## Written from outside: Claude Duet (2026-11-17)
`supabase/functions/liv-mcp/write-tools.js` writes this domain's data directly in its
`tableplan_states` row, with tombstones and stamps, the way a device saves. When you change
this domain's data shape, slot ids, tombstone keys or view rules, update write-tools.js and
its tests (test/assistant-liv-mcp.test.js) in the same PR; then `npm run build:liv-mcp`
and redeploy the liv-mcp Edge Function. DUET_CONNECTOR_DESIGN.md §5.

**Month view day list shows the whole time range (owner, 2026-12-02):** each row reads "1–5p", "11a–1:30p", "9:30–10:15a" (a/p written once when both ends share it) via `shortTimeRange` in `calendar/time-label.js`; the column is 6.6em so titles line up.
**ICS times on the iPhone (2026-12-02):** the app's origin is capacitor://localhost, so `icsProxyUrl` takes its `/api/ics-proxy` branch, which the native fetch shim sends on to the deployed (UTC) function. Both branches must carry `&tz=<viewer's zone>` or every AMiON time comes back in UTC (the partner's 1–5p shift showed 7–11p). Guarded by test/calendar-ics-proxy-timezone.test.js.

**Combined calendars (owner, 2026-12-02; CALENDAR_COMBINE_DESIGN.md in the Liv project):** any subscribed calendar can hold several outside links — `url` is the first, `moreLinks: [{ id, url, label, addedAt }]` the rest (normalizePlanCalendars keeps them; https only, no repeats). `fetchOnePlanCalendar` fetches each link and merges them with `calendar/combine.js`: an event in two links shows once (same date, start, end, title); when links disagree (same day + title, overlapping different times) both copies stay, titled "⚠ …" with a note naming the other link's times; a link that failed this time keeps its cached copy. A link is **Ended** after 3 days of failures or with nothing from today on — device-local status (`live_plan_link_status`), shown in the calendar window's Links list with a remove ✕. Google calendars can't be combined (two-way synced). Old builds drop `moreLinks` when they rewrite the plan row, so a combined calendar needs every phone on a build with this. QA: `npm run qa:calendar-combine`.
