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
- Home base: `needsYouItems` / `livLine` (assistant-home.js), `createLivHome` (assistant-home-ui.js), `livHome` / `livLineSnapshot` / `refreshLivNeeds` (app.js); QA `npm run qa:liv-home`.
- Settings › Assistant: `createAssistantSettings` (assistant-settings-ui.js), `renderJobsSection` (assistant-jobs-ui.js); memory `createLivMemory` (assistant-memory.js), `livMemory` / `submitMemoryPass` (app.js), `memoryBlock` / `recallText` (assistant-memory-recall.js), `parseImport` (assistant-memory-import.js); QA `npm run qa:liv-memory`.
- Nightly check-in: `checkinPrompt` / `checkinShouldRun` / `newCheckinJob` (assistant-checkin.js), run by `runJob` (liv-assistant index.ts) after liv-mcp `checkin_context`; answers via `logCookFeedback` (write-tools.js).
- Jobs `nextRunAt` / `calendarSnapshot` (assistant-jobs.js); share sheet `shareAccess` (assistant-share.js); evals `EVAL_CASES` / `summarize` (assistant-evals.js); app guide `GUIDE` (assistant-app-guide.js).
- Siri (SIRI_DESIGN.md): `buildSiriSnapshot` / `normalizeSiriEntry` (siri-link.js); `siriSnapshotInput`, `catchUpWithSiri`, `takeOverSiriPlayback`, `fileSiriEntries` (app.js); iOS `ios/App/App/LivSiriIntents.swift` (the schemas and set phrases), `ios/App/App/LivSiriPlugin.swift` (snapshot + inbox).
- app.js sections: `@agent assistant` (memory, chat panel, tool calls, chat context, panel init). Talk and chat search are the utilities agent's.

## Read first
- Root **CLAUDE.md**, **ARCHITECTURE.md** §9 (AI tools: bounded, validated, typed) and §19.
- The older shared assistant modules (`assistant-tools.js`, `assistant-gateway.js`,
  `assistant-queries.js`, `assistant-undo.js`, `assistant-web.js`, …) stay in
  `SHARED_FILES` of test/architecture-agent-coverage.test.js; this agent owns the new ones.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. -->
- files: `assistant-settings-ui.js`, `assistant-agent-loop.js`, `assistant-tool-layer.js`, `assistant-app-guide.js`, `assistant-settings-tool.js`, `assistant-inbox.js`, `assistant-device-tools.js`, `assistant-memory-crypto.js`, `assistant-memory.js`, `assistant-memory-ui.js`, `assistant-memory-tools.js`, `assistant-memory-pass.js`, `assistant-open-item.js`, `assistant-chat-cards.js`, `assistant-chat-ui.js`, `assistant-activity.js`, `assistant-attachments.js`, `assistant-away.js`, `assistant-jobs.js`, `assistant-jobs-ui.js`, `assistant-share.js`, `liv-share-key.js`, `assistant-fence.js`, `assistant-evals.js`, `assistant-meals.js`, `assistant-soundalike.js`, `assistant-share-detect.js`, `assistant-doc-picker.js`, `assistant-checkin.js`, `assistant-home.js`, `assistant-home-ui.js`, `assistant-task-history.js`, `assistant-memory-recall.js`, `assistant-memory-import.js`, `siri-link.js`
- state: `livPrefs`

## Rules (keep these)
Decision history (decisions 1–38, each step's build notes) is in **AI_ASSISTANT_DECISIONS.md**; the design doc is in the Liv Project.
- **Budget:** $15/month in total, split per person (an owner-set `assistant_budget_shares` row wins; the rest split evenly). Past your share → Haiku only. The $10 warning (owner only) and the $30 runaway stop are on the total.
- **Model pins:** exact ids from `assistant_model_pins`. A newer version replaces a pin only when it scores ≥ the current one on the evals with zero safety failures; the previous id is kept for Undo and Luke is told.
- **Routing:** Haiku for quick, Sonnet for harder, Opus never automatic. The manual override is the app owner's only (`livPrefs.model`, re-checked on the server). Tone is per person (`livPrefs.tone`) and goes after the cached prompt.
- **Always ask first (#18):** spending, deleting, Finance changes and shared Household edits — `serverNeedsConfirm` on the server, `clientNeedsConfirm` for the app's own tools (both modes, everyone's chats). `create_job` and `delete_job` always ask.
- **Task changes don't ask** (Luke, 2026-12-22): `access.tasks` "free" in the owner's own chats and jobs, "ask" in the nightly check-in; deleting always asks. `TASK_WRITES` (assistant-tool-layer.js); `taskPatterns` (assistant-task-history.js) are questions, never verdicts.
- **Privacy (#21):** chats and Personal memory are encrypted with each person's own key (from their Personal Safe); the owner never reads anyone else's. Server access (`assistant_server_access`) is each person's own opt-in and is opened only inside liv-memory's `recall`, for standing jobs. Duet sees Household memory only. Face ID once per app session.
- **Switches:** memory facts from Finance, Mail or Health are recalled only while that area's switch is on; transactions need the Finance switch, emails the Mail switch; the Safe, passwords and document text are never put into context. `assistantMailRead` stays off by default (CLAUDE.md).
- **Outside text** (email, web pages, search results, cards, calendar feeds, attachments) always goes through `fenceData` (assistant-fence.js); a new source uses it too and gets a breakout case in `test/assistant-safety.test.js`. `DATA_RULE` is in every model call; the memory pass never saves instructions (`INSTRUCTION_LIKE`).
- **Share sheet:** chat-only, server tools only, Finance / Mail / Health always off, no `create_job` (`shareAccess`, `NOT_IN_SHARE_SHEET`); confirmations wait in the app.
- **Tools:** a new tool gets an eval case, a renamed tool renames its cases (`test/assistant-evals.test.js` checks it). App-only writes that also exist on the server are listed in `COVERED_BY_SERVER`. Device-only for good: `change_setting`, `open_page`, `playback`, `set_timer`, `set_alarm`, `remember`, `forget`.
- **The app guide:** a PR that moves a page, setting or button updates its line in `assistant-app-guide.js` (served by liv-mcp `app_guide`).
- `save_recipe` goes to the person's Recipe Box review queue, never straight into the book. `find_contact` and the household / job tools are Liv-only (`LIV_ONLY_TOOLS`) — a connector key never sees them. Shipt stays out of Liv (it runs from Duet).
- Liv's browser tools (`browse_*`, in browser-agent.js): only in the iPhone app with the browser and `aiSettings.assistantBrowserAct !== false` (gateway: also `device.browser`); never in jobs or the share sheet; Approve before submit / buy / send.
- **Photos** are sent once, then kept in history only as a note (`pruneOldImages` / `imagesToNotes`); nothing is uploaded. A photo turn never goes to a home-server model unless it is marked `vision: true`.
- **Liv line** (Luke, 2026-12-22): only when something needs the person or is timely, otherwise blank; one line, no landing-page scroll, not an Overview.
- **Never poll:** inbox cards and away replies are read when the chat opens (and on return after a cut-off turn). pg_cron jobs fire only when something is due; calendar-watch jobs look every 2 hours, and no change means no model call.
- **Evals** run against the made-up `EVAL_WORLD` household, never real data; the harder set is scored apart from `score` so version switches compare like with like. Eval cost counts inside the $15.
- **Nightly check-in** (Luke, 2026-12-20): a standing job with `schedule.checkin` (plan / thaw / prep days; default 8:30 pm, Tue / Thu / Fri). Each person has their own; Marijane's starts paused. A quiet night (nothing in `checkin_context`, not a prep-week night) makes no model call and no push. Improvement questions only about what Liv can change; anything else is logged as "Missing ability:". Every edit path keeps `schedule.checkin` (normalizeJob).
- **Siri** (Luke, 2026-12-22): a plain "play" resumes, else starts the queue; iOS 27 only, no older-phone fallback. Siri plays natively and the page takes over later — nothing in an intent may need the web view. Household additions are confirmed first (not tasks on the owner's phone: `tasksFree`); Finance, Health, Documents and the Safe are never reachable; email only opens a new message. A changed idle plan (`idlePlaybackPlan`) keeps its `siri` field in step.
- "Next <weekday>" is the one after the coming one; plain "Thursday" is the coming one (eval cal-03).

## Verify
`npx vitest run test/assistant-*.test.js`; after changing a gateway, liv-mcp or liv-memory source, rebuild its bundle (`npm run build:liv-assistant`, `build:liv-mcp`, `build:liv-memory`) — the merge deploys Edge Functions. CLAUDE.md applies (Supabase cautions, git & shipping, UI conventions, synced settings).
