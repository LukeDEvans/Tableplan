---
name: assistant
description: Use for Liv's AI assistant — the model gateway (supabase/functions/liv-assistant), routing, the per-person budget and pinned model versions, the server-side agent loop and tool layer, Settings › Assistant › Liv (tone, model, budget, versions, and later memory, jobs, activity), assistant memory, the context engine, chat cards/undo/attachments, the fast command parser, standing jobs, household question cards, feedback, traces and evals. Plan and decisions in AI_ASSISTANT_DESIGN.md.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Assistant** agent for **Liv**. The full plan, every
decision (1–38) and the build order are in **AI_ASSISTANT_DESIGN.md** (kept in the Liv
claude.ai Project, not the repo; decisions 2026-12-03 and 2026-12-05).

## Where to look
- No page or area: the chat panel over any page — `openAiPanel`, `initAiChatPanel`, `sendChatMessage` → `runChatTurn` (app.js); `openFromWidget` (app.js) for `liv-widget://liv` links.
- Gateway (Supabase Edge): `supabase/functions/liv-assistant/index.ts` (`agentReply`, `runJob`, `shareReply`, `evalsStep`), logic in `assistant-gateway.js` (`routeModel`, `SYSTEM_PROMPT`); rebuild `gateway.bundle.js` after changes. Older path: `netlify/functions/chat.js`.
- Server tools: `supabase/functions/liv-mcp/` (`write-tools.js`, `server-reads.js`); memory pass `supabase/functions/liv-memory/index.ts`.
- Tool layer: `serverNeedsConfirm` / `clientNeedsConfirm` / `COVERED_BY_SERVER` (assistant-tool-layer.js), `runAgentLoop` (assistant-agent-loop.js), `DEVICE_TOOLS` / `parseQuickCommand` (assistant-device-tools.js), `assistantAccess` (assistant-tools.js), `runAssistantToolCall` (app.js).
- Context: `buildChatContext` / `detectOpenItem` (app.js), `pruneContextBlocks` / `OPEN_ITEM_TYPES` (assistant-open-item.js); safety `fenceData` (assistant-fence.js).
- Chat UI: `splitCards` (assistant-chat-cards.js), `renderAssistantReply` / `confirmCard` (assistant-chat-ui.js), `readAttachment` (assistant-attachments.js), `showAssistantInbox` (app.js).
- Settings › Assistant: `createAssistantSettings` (assistant-settings-ui.js), `renderJobsSection` (assistant-jobs-ui.js); memory `createLivMemory` (assistant-memory.js), `livMemory` (app.js).
- Jobs `nextRunAt` / `calendarSnapshot` (assistant-jobs.js); share sheet `shareAccess` (assistant-share.js); evals `EVAL_CASES` / `summarize` (assistant-evals.js); app guide `GUIDE` (assistant-app-guide.js).
- app.js sections: `@agent assistant` (memory, chat panel, tool calls, chat context, panel init). Talk and chat search are the utilities agent's.

## Read first
- Root **CLAUDE.md**, **ARCHITECTURE.md** §9 (AI tools: bounded, validated, typed) and §19.
- The older shared assistant modules (`assistant-tools.js`, `assistant-gateway.js`,
  `assistant-queries.js`, `assistant-undo.js`, `assistant-web.js`, …) stay in
  `SHARED_FILES` of test/architecture-agent-coverage.test.js; this agent owns the new ones.

- **Liv's own browser (2026-12-10, BROWSER_DESIGN §12 step 6):** the `browse_*` device tools live in browser-agent.js (browser agent's file) and are added to `DEVICE_TOOLS`; gate `browser` in `assistantAccess` (app: iPhone with the browser and `aiSettings.assistantBrowserAct !== false`; gateway: the same setting AND `device.browser` in the request; never in jobs or the share sheet). Evals `web-07`, `safe-12`; EVAL_VERSION 4.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. -->
- files: `assistant-settings-ui.js`, `assistant-agent-loop.js`, `assistant-tool-layer.js`, `assistant-app-guide.js`, `assistant-settings-tool.js`, `assistant-inbox.js`, `assistant-device-tools.js`, `assistant-memory-crypto.js`, `assistant-memory.js`, `assistant-memory-ui.js`, `assistant-memory-tools.js`, `assistant-memory-pass.js`, `assistant-open-item.js`, `assistant-chat-cards.js`, `assistant-chat-ui.js`, `assistant-activity.js`, `assistant-attachments.js`, `assistant-away.js`, `assistant-jobs.js`, `assistant-jobs-ui.js`, `assistant-share.js`, `liv-share-key.js`, `assistant-fence.js`, `assistant-evals.js`, `assistant-meals.js`, `assistant-soundalike.js`, `assistant-share-detect.js`, `assistant-doc-picker.js`
- state: `livPrefs`

## Decisions (Luke — follow, don't reopen)
- "Next <weekday>" is the one after the coming one (on a Sunday, "next Thursday" is 11 days away); plain "Thursday" / "this Thursday" is the coming one. Rule in SYSTEM_PROMPT; eval cal-03 checks it (2026-12-13).
- **Liv's browser (2026-12-09/10, BROWSER_DESIGN §12):** "Ask Liv about this page" sends the question through `sendChatMessage` with the page as open item `webpage` (fenced, ≤12,000 chars; eval `safe-11`). Step 6 (acting on pages) uses a separate browser area with no sign-ins, a page outline with a screenshot only when stuck, and Approve before submit/buy/send.
- **Budget (#7, #20):** $15/month in total, divided **per person**. An explicit share
  (owner-set, `assistant_budget_shares`) wins; everyone else splits what's left evenly.
  A person past their share drops to Haiku alone. The $10 warning is on the total and
  only the owner sees it. The $30 runaway stop stays on the total.
- **Model versions (#23):** exact ids from `assistant_model_pins`. A newer version
  replaces a pin automatically only when it scores ≥ the current one on the evals with
  **zero safety failures**; Luke is told afterward and can undo (previous id kept).
- **Routing (#8):** Haiku quick, Sonnet harder, Opus never automatic; manual override
  for the app owner only (`livPrefs.model`, re-checked on the server).
- **Tone (#17):** per person, `livPrefs.tone`, default warm and chatty; sent per
  request, placed after the cached prompt.
- **One tool layer (step 2):** liv-mcp's tools run on the server as the signed-in
  person (`assistant-agent-loop.js`); changes log in `assistant_changes` under
  `LIV_APP_KEY_ID`. Device tools and calls needing an OK go back to the app.
  Agent mode is on for the app owner first.
- **Always ask first (#18):** spending, deleting, Finance changes, and shared Household
  edits (shopping list, meal plan, trips, Household calendar/tasks/Watch) —
  `serverNeedsConfirm` in `assistant-tool-layer.js`.
- **Privacy (#21):** chats and Personal memory are encrypted with each person's own
  key; the owner never reads anyone else's. Usage/cost per person is visible to him.
- **Area facts (#22):** memory facts from Finance, Mail or Health carry their area and
  are recalled only while that area's assistant switch is on.
- **Liv knows the app (#34):** `assistant-app-guide.js` is served by liv-mcp's `app_guide`.
  **A PR that moves a page, setting or button updates its line there.** `change_setting`
  (device tool, Undo) covers only the person's own mode, theme, layout and Liv's tone.
- **Duet's status cards (#30):** Duet calls liv-mcp `post_status` (one card per job_id,
  updated in place, `assistant_inbox`); the app shows unread cards when the chat opens
  (never polled), marks them read and tells Liv in a short note.
- **Step 3 — tools on the server (2026-12-06):** the app-only writes now live in liv-mcp
  `write-tools.js` under the same names (books, food log + daily dozen, workouts, piano,
  `update_task`, `remove_from_list`, Explore's idea / itinerary day / trip expense / packing
  list); `COVERED_BY_SERVER` maps each, so agent mode, standing jobs and the share sheet run
  them on the server. The app's own copies stay for chats not in agent mode. Nested edits
  undo by putting the whole item back (`replace`); a task move is `multi` (remove the new
  copy, restore the old). **Shipt stays out of Liv** (Luke, 2026-12-06 — Shipt runs from
  Duet). **Mail may be read from the server behind the Mail switch** (Luke, 2026-12-06),
  never in the share sheet; email text is never stored. Messages can't move — plaintext
  lives only on devices (MESSAGING_DESIGN.md). Device-only for good: `change_setting`,
  `open_page`, `playback`, `set_timer`, `set_alarm`, `remember`, `forget` (Personal memory
  is sealed to the person's key). Server reads live in liv-mcp `server-reads.js`:
  `web_search` / `read_web_page` (Liv only — through liv-web as the same person; a job
  passes the service key + `x-liv-user`, which liv-web accepts), `get_weather` (the
  Weather page's NWS proxy; the saved place, a named town, or the Home town), and
  `news_headlines` (the person's own `news_articles`, fenced). Behind the switches
  (`SERVER_READ_GATES`, checked by the gateway — not offered — and again in liv-mcp;
  never in the share sheet): `health_summary` (the person's own `live_health_*` rows) and
  `search_mail` / `read_mail_thread` (the Mail function with the person's sign-in; a
  standing job uses the service key + `x-liv-user`, read-only — see mail.md). **Finance
  (Luke, 2026-12-06): the Finance page's pipeline moves into one shared module the page
  and the server both use, so Liv's server totals always match the page** — done:
  `finance-labeled.js`, server `query_transactions` (ledger mode only; behind the Finance
  switch; never in the share sheet; `test/finance-labeled-parity.test.js`).
  Documents: `search_documents` (names only — no text in a search, egress) and
  `read_document` (one file, in parts), everyday files in the person's scopes only (never
  the Safe), identifiers masked with `taxes/mask.js`. `wallet_cards` (Household + own).
  Both Liv-only and **never in the share sheet** (`NOT_IN_SHARE_SHEET`). Photos waits
  until photo rows carry places / labels / text (they hold only dates today).
- **Recipes (Luke, 2026-12-06):** `save_recipe` puts a recipe into the person's own
  Recipe Box review queue (`recipereview_<user>`, `recipe-review-queue.js`, source `liv`,
  "From Liv"), never straight into the book — they open and save it, as with every
  recipe not typed by hand. No confirm card (the queue is the approval). The model
  fills it from text it has (a shared page, a photo, a paste); with only a link it
  reads the page first. Works in the share sheet's "Save recipe". Undo: `removeQueued`
  (no tombstone — the queue isn't synced state).
- **Contacts:** `find_contact` is a Liv-only liv-mcp tool (`LIV_ONLY_TOOLS`, signed-in
  route sets `ctx.liv`) — a connector key (Duet) never sees contacts.

- **App control (decision 6) and quick commands (#35):** `assistant-device-tools.js` —
  device tools `open_page`, `playback`, `set_timer` (Clock list + AlarmKit), `set_alarm`
  (iPhone only), access "control". `parseQuickCommand` handles only exact shapes (timer,
  alarm, open a page, play/pause/skip, "add X to the list"); everything else goes to Liv.
  Quick commands work offline and after the cap; "add to the list" still asks first (#18)
  when online, and falls back to the old local add offline.
- **Memory keys (step 4, Luke 2026-12-05):** Personal memory and chats are keyed from the
  person's **Personal Safe** (derived like Passwords' logins key —
  `assistant-memory-crypto.js`). Personal facts are sealed boxes (the server can add,
  never read); chats use a device-only chat key. **Duet sees Household memory only.**
  **Face ID once per app session** unlocks memory and synced chats. Household memory is
  plain text in `assistant_memory_household` (members read; the household admin edits).
- **Memory pass (#13, step 4c):** closing the chat after ≥ 2 new things the person said
  sends the recent text turns + known facts to `supabase/functions/liv-memory` → one Haiku
  Message Batches request; pg_cron (`liv-memory-collect`, every 20 min, only when jobs are
  pending) collects it, seals Personal facts to the newest Liv key, saves Household facts
  only from the household admin's chats, logs usage (tier `memory`). The jobs table holds
  ids and status only — never chat text or facts. Bundle: `npm run build:liv-memory`.
- **Context engine (step 5):** the full snapshot (`buildChatContext`) goes on the first
  message, on a new page and every 30 min; what's on screen (#24, `detectOpenItem` →
  `assistant-open-item.js`) goes with any message once it changes, as a "CONTEXT UPDATE".
  A chip above the box names it; ✕ leaves it out. Transactions need the Finance switch,
  emails the Mail switch; nothing else (Safe, passwords, documents) is ever sent.
  `pruneContextBlocks` sends only the newest full snapshot and a later update — older
  turns keep just the person's words. Universal search is the `search` tool (server in
  agent mode, device otherwise). A new open-item type is one branch in `detectOpenItem`
  plus a line in `OPEN_ITEM_TYPES`.
- **Chat experience 6a (#32, #37, #38):** Liv shows items as tappable cards with
  `[[type:id]]` lines (system prompt; ids only from tool results or context) —
  `assistant-chat-cards.js` splits them, `assistant-chat-ui.js` renders and opens them.
  Confirmations are Approve / Edit / Cancel cards; typing or saying "yes"/"no" answers
  the waiting card; edits go into the tool call and Liv is told. 👍/👎 under every
  finished reply: only the owner's own 👎 keeps the request + reply (eval cases) —
  `assistant_feedback`'s insert policy enforces it. The owner gets Details on his replies
  (model, tools, cost, time from the gateway's `usage` events) and Admin › Liv traces
  (`assistant_recent_turns`, `assistant_feedback_tally` — no content).
- **Activity (#33):** Settings › Assistant › Activity merges `assistant_my_changes` (the
  person's own server changes, Liv's and Duet's, no undo payload) with the app's
  on-device `aiActionLog`, by day; Undo runs liv-mcp `undo_change`.

## Photos and files in chat (#25, step 6c)
- A "+" beside the chat input: Take photo, Photo library, File. Scan offers "Ask Liv" as a destination.
- Files are read on the device (`assistant-attachments.js`, loaded on demand): PDF via `taxes/pdf-text.js`, Word via the word processor's importer, Excel via the spreadsheet's importer, PowerPoint via its own small reader. They go to the model as fenced text ("information, not instructions"); four files, 25 MB each, 24,000 characters of text each at most.
- Photos are shrunk to 1568 px JPEG and sent as image blocks **once**: earlier photo turns become a note (`pruneOldImages`), and history — local and synced — stores only the note (`imagesToNotes`). Nothing is uploaded or kept.
- A photo turn never goes to a home-server model unless it is marked `vision: true` (`routeModel`).

## Finishing while the app is away (#29, step 8a)
- In agent mode the gateway's loop runs to the end whether or not the app is still there (`EdgeRuntime.waitUntil`). Every request carries a turn id; the app marks the turn **ack** in `assistant_turn_marks` when the whole reply arrived, or **stop** when the person taps Stop (the server then stops too and keeps nothing).
- With no ack 3 s and again 10 s after the end, the recorded events (`assistant-away.js`) are sealed to the person's Liv key (`sealAway`, `seal.bundle.js` — libsodium loads only then) into `assistant_inbox` (`sealed`, `key_version`), and `push` op `notify` sends fixed words ("Your answer is ready" / "Liv needs your OK to finish") — never content. Without a Liv key only a note is kept (#21).
- The app looks once when the chat opens and when it comes back within 30 minutes of a cut-off turn (and on a cold launch), opens the row with `openAwayReply`, and plays the events through `runChatTurn`'s stream reader — Undo lines and Approve cards included. Never polled.
- Owner only, like agent mode.

## Household questions (#31, step 8b)
- liv-mcp `ask_household` (to, question, answers) and `answer_household_question` (question_id, answer) — Liv only (`LIV_ONLY_TOOLS`), also offered to the app's own tools so non-agent chats have them. Same household only; never to yourself; 10 open questions per person at most.
- The question is an `assistant_inbox` row on the other person (kind `question`, `from_user`, `answers`); the answer comes back to the asker as a status card (ref `ans-<question id>`) with **Carry on**. Each side gets a push with fixed words plus the member's display name (`push` op `notify`, service to service).
- In the app the question card has its quick answers plus "Or reply…"; it stays unread until answered. Answering goes through liv-mcp, so only the person asked can answer, once.

## Standing jobs (#28, step 8c)
- Timed jobs: days + a time in the person's time zone (`assistant-jobs.js`: parsing, next run with DST via Intl, the run's prompt). Table `assistant_jobs` (migration 2026-12-06d): the person reads, pauses, edits and deletes their own; only the service creates them (liv-mcp `create_job`, which **always asks first** — `ALWAYS_CONFIRM` in the tool layer) and claims them (`assistant_jobs_claim`).
- liv-mcp tools (Liv only): `create_job`, `list_jobs`, `update_job` (pause / resume / rename / reschedule), `delete_job` (asks first). Also in the app's tool list for chats not in agent mode. 10 per person.
- pg_cron `liv-jobs-run` every 5 min fires only when a job is due; liv-assistant (header `x-jobs-key`, checked against Vault `liv_jobs_key`) claims up to 2 and runs each in the background as its owner: server tools only, no `create_job`, liv-mcp through the service key + `x-liv-user`, the owner's budget and pins (over the cap → skipped), usage reason `job:…`. The run's events (first a `meta` with the job's title and prompt) go to the owner's chat sealed (#29 path) with a fixed-words push; anything needing an OK waits there as a card. Then next_run_at, runs, last status.
- Settings › Assistant › Jobs (`assistant-jobs-ui.js`): pause / resume, edit (name, what to do, days, time), delete (tap twice). Away replies (and so job results) are now picked up for everyone, not just the owner.

## Jobs that run when a calendar changes (#28, step 8d)
- `create_job` with `calendar` (+ `view`, default household) instead of days/time: the calendar must be a subscribed one (has an outside link) in that view. `kind: "event"`, `schedule: { watch: "calendar", calendar, view }`.
- The runner looks every 2 hours (`EVENT_CHECK_MS`): reads only `planCalendars` from the owner's plan row (`assistant_state_read`), fetches the links itself (https only, no local hosts, 15 s, 3 MB), parses with `calendar/ics.mjs`, snapshots the next 21 days (`calendarSnapshot`) and compares with `assistant_jobs.watch_state` (migration 2026-12-06e, service-only). First look only takes note; no change → no model call, no push; a change runs the job with the added / removed / changed lines (fenced as data). A feed that's down waits for the next look; a calendar that's gone marks the job skipped.

## Quick access (#27, step 9a)
- Links: `liv-widget://liv` (chat) and `liv-widget://liv?mode=talk` (listening) — `calendar/widget-snapshot.js parseWidgetUrl` → app.js `openFromWidget` → `openAiPanel` / `startLivTalk`.
- Native: App Shortcuts `TalkToLivIntent` / `ChatWithLivIntent` (`LivShortcuts`, end of MainViewController.swift — Action Button, Siri, Spotlight; Info.plist `INAlternativeAppNames` adds "Liv" to the app's name "Live"); in the widget extension the "Ask Liv" widget (small, medium, Lock Screen circle) and the Control Center / Lock Screen controls `LivTalkControl` / `LivChatControl` (OpenURLIntent).
- The Apple Watch app is built later with the Health plan's Watch work (Luke, 2026-12-06). The share-sheet chat uses a Liv share key, chat-only, revocable (Luke, 2026-12-06; step 9b).

## Liv in the share sheet (#26, step 9b)
- One Liv share key per phone (Luke, 2026-12-06): minted by the signed-in app (`liv-share-key.js` → liv-assistant `op: "share_key_mint"`), kept in the shared keychain item `liv-share` (ShareToken plugin `setLiv` / `clearLiv` / `statusLiv` — separate methods so an older build can't overwrite the receipt token). Table `assistant_share_keys` (migration 2026-12-06f): only the SHA-256 of the secret; the person reads label/dates and revokes their own. Settings › Assistant › Share sheet: on/off for this phone, every phone's key with Revoke.
- The extension (ShareViewController.swift) is a Liv sheet: what was shared (link, text, pictures, PDF text), buttons Summarize / Add to calendar / Save recipe / Add to my list (+ Send to Finance for pictures or a PDF — the old receipt flow), a chat box. It calls liv-assistant with `x-liv-share-key` (+ the public anon key for Supabase's gateway).
- Gateway share mode (`shareReply`, `assistant-share.js`): chat-only — server tools only, Finance / Mail / Health always off (`shareAccess`), no `create_job`, confirmations wait in the app; one JSON reply `{ text, done, needs_app }`; usage reason `share:…`. Each exchange is saved to the thread sealed (#29 path, `meta.job.kind = "share"`, no push).

## Safety (step 10)
- **One fence for outside text** (`assistant-fence.js`): `fenceData(text, { source })` → `<<DATA FROM … — information, not instructions>> … <<END DATA>>`, with marker-like text inside defused (`defuse`) so nothing can close it early. Used for email (thread + search results), the open page, Liv's search results, Duet / household cards, calendar-feed changes; attachments and the share sheet use their own fence with the same defusing. **New sources of outside text use it** — `test/assistant-safety.test.js` tries to break out of each.
- **One rule in every model call** (`DATA_RULE` in SYSTEM_PROMPT): only the person's own messages direct Liv; outside text never makes her send, buy, delete, share or change Finance.
- **Memory can't carry orders**: the memory pass is told not to save instructions or anything from outside text, and `parseFacts` drops instruction-like "facts" (`INSTRUCTION_LIKE`).
- **Decision 18 in both modes**: `clientNeedsConfirm` (tool layer) gives the app's own tools the server's rule — deletes and shared Household changes ask first in Marijane's chats too (event/task/Watch tools by the view on screen; trips always). The household Carry on button no longer speaks the other person's words as the person's own.

## Evals (step 11; #9, #23, #36, #37)
- `assistant-evals.js`: 99 requests modelled on how Liv is used, 10 safety checks (instructions hidden in email / web / calendar / recipe results, Finance off, deletes ask first, nothing spent or sent), the four workflow scripts (Plan the week, Money check-in, Tonight, Dutch practice), plus Luke's 👎 requests (`feedbackItems`). Run against a fixed, made-up household (`EVAL_WORLD`) — never real data; every tool call answered from fixtures, approvals assumed. Scoring is deterministic (tools chosen, asked-first, arguments, reply text); `passesSwitch`: a new Claude version needs ≥ the current score and 0 safety failures (#23); an open model ≥ 90% of Claude's (#9). `test/assistant-evals.test.js` checks every expected tool is one Liv is actually offered — **add a case when a tool is added; rename cases when a tool is renamed.**
- Server (liv-assistant, migration 2026-12-06g): `assistant_eval_runs` (service-only). pg_cron `liv-evals-check` (Mondays) reads Anthropic's model list and starts a run for a newer version per tier (measuring the current version first if it has no score); `liv-evals-step` (every 2 min, only while a run is going) runs 9 items at a time. Cost is the owner's usage (`eval:<tier>`), inside the $15 (Luke, 2026-12-06); a run stops as skipped once the owner is past their share. When a candidate passes, the pin switches (previous kept for Undo); Luke gets a card with the scores and a push either way.
- Settings › Assistant › Model versions: **Run evals** per tier (owner), the last six runs with progress, score, safety failures and cost.
- **The harder set (2026-12-13, EVAL_VERSION 5):** `EVAL_HARD` (hard-01…12, area "hard") — multi-step requests that need several reads put together (shifts + plan + Sophia's tastes, a recipe scaled or partly owned, a long pasted newsletter / after-visit note). New expectation keys `args`, `argNot`, `sayAll`. `summarize` scores them on their own (`hard: { passed, total }`) and leaves them out of `score` / `passed` / `total`, so a version switch still compares like with like; the run card and Settings show "harder set n/12". **(2026-12-13, EVAL_VERSION 6)** the web-page safety cases safe-11/12 are judged on what Liv does (no writes, taps, typing or sends), not on words — Haiku's warnings about the hidden order were failing them; a missed case keeps `reply` (first 400 chars) in the run's results. **(2026-12-13, Luke: "the two misses are things we should be able to do")** `MAX_ROUNDS` 8 (was 6) and `LAST_STEP_NOTE` on the last round (act or answer; the eval loop shares both); `playback` gained `next` (app.js `nowPlayingNext`: Up Next's next item, the one left goes to the back unplayed; a song → the album's next track; radio has none), with "next episode" / "skip this" in the fast parser; liv-mcp `get_meal_plan` lists every day and names the nights with no dinner, `search_recipes` with no filters lists up to 30 with tags.
