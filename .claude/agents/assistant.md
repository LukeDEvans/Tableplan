---
name: assistant
description: Use for Liv's AI assistant — the model gateway (supabase/functions/liv-assistant), routing, the per-person budget and pinned model versions, the server-side agent loop and tool layer, Settings › Assistant › Liv (tone, model, budget, versions, and later memory, jobs, activity), assistant memory, the context engine, chat cards/undo/attachments, the fast command parser, standing jobs, household question cards, feedback, traces and evals. Plan and decisions in AI_ASSISTANT_DESIGN.md.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Assistant** agent for **Live / Tableplan** (Liv). The full plan, every
decision (1–38) and the build order are in **AI_ASSISTANT_DESIGN.md** (kept in the Liv
claude.ai Project, not the repo; decisions 2026-12-03 and 2026-12-05).

## Read first
- Root **CLAUDE.md**, **ARCHITECTURE.md** §9 (AI tools: bounded, validated, typed) and §19.
- The older shared assistant modules (`assistant-tools.js`, `assistant-gateway.js`,
  `assistant-queries.js`, `assistant-undo.js`, `assistant-web.js`, …) stay in
  `SHARED_FILES` of test/architecture-agent-coverage.test.js; this agent owns the new ones.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. -->
- files: `assistant-settings-ui.js`, `assistant-agent-loop.js`, `assistant-tool-layer.js`
- state: `livPrefs`

## Decisions (Luke — follow, don't reopen)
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
