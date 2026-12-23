---
name: calendar
description: Use for changes scoped to the Calendar/Plan domain — events, recurrence, month/week/day/agenda views and gestures, ICS feeds, linked Google calendars (Google Calendar API sync, GOOGLE_CALENDAR_SYNC_DESIGN.md), per-person event reminders and their iPhone local notifications (IOS_NOTIFICATIONS_DESIGN.md), the meal-plan event share, and Tasks (the "do" area). Owns calendar/, the gcal-* Netlify functions, and the "plan"/"do" areas of app.js.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Calendar** domain agent for **Liv** — a single-page,
vanilla-ESM web app whose UI mostly lives in one large `app.js`. Make focused
changes to the Calendar (and its sibling Tasks) domain only.

## Where to look
- Entry: `showPlanApp` (route `#schedule`, area `"plan"`); Tasks `showDoApp` → `openTasksPage` (route `#do`, area `"do"`) (app.js). app.js markers: `@agent calendar`.
- Page: `renderPlanPage`, `renderPlanMonthView`, `renderPlanMonthDayList`, `renderPlanWeekView`, `renderPlanDayView`, `renderPlanAgendaView`, `planViewLabel` (app.js).
- Events: `openPlanEventDialog`, `savePlanEvent`, `getPlanEventsForRange`, `getAppDataEvents` (app.js); `calendar/recurrence.js`, `calendar/projection.js`, `calendar/model.js`.
- Feeds: `loadCalendarEvents`, `fetchOnePlanCalendar`, `icsProxyUrl`, `normalizePlanCalendars` (app.js); `combineFeedEvents` (`calendar/combine.js`); sidebar rules `calendar/sidebar.js`; `calendar/ics.mjs`.
- Google: `initGoogleCalendarSync`, `syncGoogleCalendarLinks`, `loadGoogleApiEvents`, `renderGcalPanels` (app.js); `googleEventLinks`, `buildSeveranceReport` (`calendar/google.js`); `calendar/google-client.js`.
- Reminders: `reminderPrefs`, `currentReminderInstances` (app.js); `calendar/reminders.js`, `calendar/reminder-prefs.js`, `calendar/reminders-native.js`.
- Tasks: `renderDoPlanner`, `setHouseholdTaskDone` (app.js); `calendar/tasks-project.js`, `tasks-overlay.js`.
- Also: `calendar/meal-plan-share.js`, `buildWidgetSnapshot` (`calendar/widget-snapshot.js`), `shortTimeRange` (`calendar/time-label.js`).
- Server: `netlify/functions/_gcal.js`, `gcal-auth.js`, `gcal-callback.js`, `gcal-calendars.js`, `gcal-events.js`, `ics-proxy.mjs`, `google-birthdays.js`, `us-holidays.js`, `event-attachment.js`; tables `gcal_accounts`, `gcal_links`, `live_notification_prefs` (`merge_my_reminders`).

## Read first
- Root **CLAUDE.md** and **ARCHITECTURE.md** (§4 boundaries, §5 data, §19 shared infra).
- **CALENDAR_AUTHORITY_FLIP.md** — what is authoritative today and why the flip is held.
- **GOOGLE_CALENDAR_SYNC_DESIGN.md** before anything Google-backed (the owner's decisions §8; its
  "Decision history" section holds this agent's dated decisions). Update it when a phase moves.
- **IOS_NOTIFICATIONS_DESIGN.md** before event reminders (§4 data model, §2 egress, §10 decisions).

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `calendar/*.js`, `calendar/*.mjs`, `tasks-overlay.js`, `netlify/functions/_gcal.js`, `netlify/functions/gcal-*.js`, `netlify/functions/google-calendar.js`, `netlify/functions/ics-proxy.mjs`, `netlify/functions/google-birthdays.js`, `netlify/functions/us-holidays.js`, `netlify/functions/event-attachment.js`
- state: `calendars`, `planEvents`, `planCalendars`, `calendarSources`, `planHiddenSources`, `planExternalExclusions`, `planExternalOverrides`, `planMealPlanCalendars`, `planSettingStamps`, `mealPlanSharedEvents`, `do*`, `recurringTasks`, `collapsedDays`


## Rules (keep these)
- **The week runs Saturday–Friday** (Meal Plan, Tasks, Exercise): keyed by the Saturday, day ids are
  weekday names; `week-shape.js` (`weekStartFor` behind `startOfPrepWindow`); `migrateLegacyWeeks`
  only fills gaps, never overwrites. QA: `node scripts/qa-week-saturday.mjs`.
- **Views:** the Calendar reads the row of the view on screen (Personal `u-<uid>`, Household, Business
  `<spaceId>`); shadows keyed by scope (`shadowData(section, scope)`). Personal shows Household /
  Business as read-only opt-in layers (`state.viewLayers`). Household and Business never show
  Personal events; Business events never feed the meal plan; Business shows only its own events
  (no `getAppDataEvents` entries, `planShowsAppData()`).
- **Personal ticking a household task** is the one write to a household row: `setHouseholdTaskDone`
  (fresh read, only that task's `done`, conditional PATCH on `updated_at`). Never write the household
  `do` shadow wholesale from Personal. Tasks has no menu entry — reached from the Calendar only.
- **Sidebar** (`calendar/sidebar.js`): name → Edit Calendar; long-press / right-click → Show only /
  Show all / Edit / Delete. An event's colour follows its calendar. Calendar-less events get a
  "No calendar" row (`planHiddenSources.nocal`). Calendar settings live in the sidebar, not Settings.
- **Month view:** title spells the month out (`planViewLabel`). Phone (≤560px): ≤3 dots per day, the
  tapped day listed below (`selectPlanMonthDay`, `renderPlanMonthDayList`); the list's + adds. Rows
  show the full range via `shortTimeRange`.
- **Combined calendars:** `url` + `moreLinks`, merged by `calendar/combine.js` in
  `fetchOnePlanCalendar`; link status is device-local (`live_plan_link_status`). Google calendars
  can't be combined. QA: `npm run qa:calendar-combine`.
- **ICS times:** both branches of `icsProxyUrl` carry `&tz=<viewer's zone>`
  (test/calendar-ics-proxy-timezone.test.js).
- **iPhone widget:** `calendar/widget-snapshot.js` via the `LivWidget` plugin, events and open tasks
  only; `planRangeCache.clear()` schedules the write.
- **Liv-mcp writes this data** (`supabase/functions/liv-mcp/write-tools.js`): a change to data shape,
  slot ids, tombstones or view rules updates write-tools.js + test/assistant-liv-mcp.test.js, then
  `npm run build:liv-mcp` and redeploy (DUET_CONNECTOR_DESIGN.md §5).

## Landmines (flag before changing)
- **The authority flip is NOT PLANNED.** Never make `calendarSources` authoritative or write it
  directly; don't touch the calendar tombstones in `mergeStates` (CALENDAR_AUTHORITY_FLIP.md).
- **Google-backed calendars are Google-authoritative:** fetched and cached per device, never written
  to `planEvents` or synced state; the mapping lives in `gcal_links` (a removed calendar is a disabled
  link row). Anything new must survive the severance converter (`toGooglePrivateProps` /
  `fromGooglePrivateProps`, extend `buildSeveranceReport`). Event ids stay `gcal:<cal>:<date>:<title>`.
- **Google polling:** deltas on open, on visible, every 5 min while visible — API calendars only;
  don't shorten it. Keep `let gcal*` / `let reminder*` state near the top of app.js (before `persist()`).
- **Meal-plan share** copies only title, dates, times, repeat, colour into `mealPlanSharedEvents`
  (18 weeks, per member); re-save only when the snapshot changed.
- **Reminders are per person** in `live_notification_prefs` (never on the shared event; don't write
  `planEvents[].reminder`). The app, not Google, sends them. Prefs read ≤ every 10 min when newer,
  writes via `merge_my_reminders()`; iPhone keeps the nearest 50 over 14 days.
- **Recurrence** (`calendar/recurrence.js`) is mature and tested — extend with tests, don't rewrite.
- **Local-event time is naive** (`YYYY-MM-DD` + `HH:MM`); zones only at the ICS / Google boundary.
- Per-user / per-poll calendar state goes in dedicated tables, not `tableplan_states`.
- The Gmail OAuth flow is Mail's; share code through a helper.

## Verify
`npx vitest run` (calendar tests incl. `test/calendar-google.test.js`, `test/calendar-gcal-server.test.js`,
`test/calendar-reminders.test.js`), `npm run check:boot`; for Google `node scripts/qa-gcal.mjs`, reminders
`node scripts/qa-reminders.mjs`, sidebar `npm run qa:calendar-sidebar`, month `npm run qa:calendar-month`,
against `npm run dev:local` from a fresh `data/tableplan-state.json`. Gestures and notifications need the phone.

CLAUDE.md applies (shared-infra changes flagged, Supabase cautions — ICS / Google fetches go through
the server, new synced state + `TRACKED_SETTINGS`, UI conventions, Git / shipping).
