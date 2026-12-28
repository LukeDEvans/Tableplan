# Liv App — Claude Instructions

## What this app is

**Liv** (owner, settled 2026-12-07; earlier names "Eat", "Tableplan" and "Live" are being retired — see **Naming** below) is a single-page, **vanilla-ESM web app —
no framework**. Its entire UI and most logic live in one very large file,
**`app.js`** (~55k lines), backed by domain-specific helper **modules** at the repo
root (`finance-*.js`, `travel-*.js`, `music-*.js`, `media-*.js`, the `calendar/`
dir, etc.). It spans many domains in one app: **calendar/tasks · recipes /
meal-plan / groceries · finance · travel · health / nutrition · contacts · music &
media · mail · publications · weather**, and more.

Built with **Vite → `dist`**; shipped as a PWA and wrapped as a native iOS app via
Capacitor (see [CAPACITOR.md](CAPACITOR.md)). Backend is **Netlify Functions +
Supabase**. State is a per-user JSONB blob, sectioned and merged (not a relational
model, except recipes). See the domain map and parallel-development rules at the
bottom of this file.

## Backend & infrastructure (Supabase + Netlify)

- **Supabase** is the backend — Postgres + Auth + Storage. **Project ID:
  `noyocjcltrenwdovqrql`** (prod). App state lives in **`tableplan_states.state`**
  (one JSONB row per user/group, sectioned — see [ARCHITECTURE.md](ARCHITECTURE.md)
  §5). Recipes are the one relational domain (`eat_recipes` / `eat_folders`).
- **Netlify** hosts the site (prod: `effervescent-malabi-e0af55.netlify.app`) and
  the serverless functions. **All external API calls and secrets go through a
  Netlify Function** — never browser→vendor with a key (ARCHITECTURE §7).

### Supabase — hard-won cautions (read before writing any data-access code)

- **DO NOT poll Supabase tables aggressively.** A prior **egress blowout** was
  traced to a client **polling `tableplan_states` every 5–15 seconds**. Never add a
  `setInterval`/recursive-`setTimeout` loop that re-reads a Supabase table on a
  short cadence. Instead **throttle/debounce**, **cache** in memory/state, or use
  **Supabase Realtime subscriptions** (push, not poll). Any read loop against a
  Supabase table must be bounded and justified (ARCHITECTURE §8: bounded,
  idempotent, rate-limited, non-self-amplifying).
- **Beware unguarded effect/retry loops around auth.** An **auth request storm**
  was previously caused by an unguarded retry / `useEffect`-style loop re-running
  session/auth checks. When touching auth/session code, guard re-entry, **bound
  retries**, and pin effect dependencies so a session check can't re-trigger itself.
- **Every user table needs the MFA policy** (2026-11-17): a new `public` table with RLS
  policies also gets `create policy require_mfa_when_enrolled on public.<t> as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select
  public.session_meets_mfa()))` — otherwise an aal1 token skips the authenticator code there.
- **Don't trust infra status alone when debugging Supabase.** The Supabase
  `get_project` API can report **`ACTIVE_HEALTHY`** even while the dashboard shows
  billing / quota / egress problems. Cross-check the dashboard (usage, billing,
  logs) — a green API status is **not** proof the project is healthy.
- **Applying DB changes** (updated 2026-11-23): **no OK needed** — the owner, 2026-11-23:
  database changes don't need his approval; only Netlify deploys do. Apply a migration
  through the Supabase MCP **`execute_sql`** (the owner chose this, 2026-10-20) and say in
  the report what was applied. `apply_migration`, and any `execute_sql` containing **`DROP`**, need an
  approval prompt that doesn't reach a phone session, so they come back `cancelled`:
  run the additive statements without the `DROP`s (`create … if not exists`, a fresh
  `create policy` on a new table), run any `revoke` separately, and if a `DROP` is
  truly needed, ask the owner to run that part in the SQL editor. Then add a row to
  `supabase_migrations.schema_migrations` (version, name, a one-line `statements`
  note, `created_by` = 'claude') so the history stays complete, and verify with
  read-only queries (policies, `has_table_privilege`, row counts).

## Security inventory (owner, 2026-12-11)

**[SECURITY_INVENTORY.md](SECURITY_INVENTORY.md)** lists every crypto primitive, security-relevant library, platform, service and secret location Liv depends on. A weekly scheduled **security watch** checks news and advisories against it. It posts a "needs you" card in Liv and logs an improvement when something applies, and it opens a fix PR by itself only for plain patch or minor library updates that fix a security advisory. **Any PR that adds or removes a primitive, a crypto or parsing library, a service, or a place secrets live updates the inventory in the same PR.**

## Architecture

**Before making substantial architectural or cross-domain changes, read [ARCHITECTURE.md](ARCHITECTURE.md) and follow its conventions.** It is the governing architectural reference: system layers, module/data ownership, and the rules for state/sync, integrations, background jobs, AI tools, and adding new modules. When a project convention exists there, use it rather than inventing a new pattern.

## Naming: the app is Liv — retire old names as you meet them (owner, 2026-12-07)

The app has been called **"Eat"**, **"Tableplan"** and **"Live"** (maybe others). The owner is settled on **Liv**. Whenever a session touches code, docs or an outside resource that still uses an old name **for the app**, migrate it to Liv in that same change. Don't run one big sweep across the repo — `app.js` is shared, and a mass rename would conflict with every open PR. Be careful with "live" and "eat", which are also ordinary words ("live status", "eat out"): rename only where the word means the app.

- **Rename freely** (same PR, no need to ask): what people see (UI text, page titles, notifications, emails, the PWA manifest name, the iOS display name), comments, docs, agent files under `.claude/agents/`, test names, and internal names that exist only in code (functions, variables, CSS classes like `live-toggle`, file names), as long as you change every reference and the tests and boot check pass.
- **Don't rename without a plan and the owner's OK**, because these are stored or used outside the code and a rename can lose data or break installs: Supabase tables and columns (`tableplan_states`, `eat_recipes` / `eat_folders`, `live_*`), state section keys (`eat`, …), localStorage / IndexedDB / UserDefaults / keychain keys (e.g. `live-photos`), URL routes (`#eat` etc. — if renamed, keep the old one working as an alias), the iOS bundle id `com.mrlukedevans.live`, the App Group `group.com.mrlukedevans.live`, the keychain group, the GitHub repo name, Netlify site / function URLs, and secret / env var names. When you meet one, add it to the **Old-name holdouts** list in `ISSUES.md` (name, where, what renaming it would take) and keep going.

## No personal details in the repo (owner, 2026-12-22)

The repo is public and the app is for anyone. **Never put a real person's name, email, employer, schedule code, account id or family fact in code, comments, docs, tests, commits, branch names or PR text.** In prose say "the owner", "the partner", "the child"; in tests and examples use the invented household Alex, Jamie and Robin with `example.com` addresses. Names on screen come from the account's own data, never a default. `test/architecture-no-personal-details.test.js` checks what it can.

## Working style

**Ask questions when you need further guidance.** If a request is ambiguous or a decision could go multiple ways that the owner would care about, ask rather than guessing.

## Development workflow & principles

The recommended flow for substantial work — and the conventions behind it — live in [DEVELOPMENT.md](DEVELOPMENT.md): `INTENT → SPEC → PLAN → IMPLEMENT → ADVERSARIAL REVIEW → FIX → VERIFY → SHIP`, plus the `/recap` loop for resuming long-running work. Core principles that govern every session:

- **Evidence beats assertion.** Distinguish observed fact, verified behavior, inferred behavior, assumption, and proposed change — and label which is which. **"Tests pass" is never proof the whole feature works**; say what you actually verified and how.
- **Decision boundaries.** Make ordinary implementation calls autonomously, but **stop and ask** when a choice materially affects architecture, data integrity, security, auth, secrets, production infra, Netlify deployment, destructive/irreversible operations, or major product behavior.
- **Audit ≠ implementation.** When asked for an audit or review, inspect → analyze → report → recommend. **Do not silently start fixing** unless implementation was explicitly authorized.
- **Verification is mandatory.** "Implementation complete" (code written) and "task verified" (evidence it behaves correctly) are different states — a finished task carries verification evidence.
- **Don't restart from zero.** When continuing work, run `/recap` first: inspect git state, artifacts, tests, and memory to establish what's actually done before assuming it isn't.

**Skills:** `/recap` (re-establish reality, read-only) and `/adversarial-review` (fresh subagent attacks a change before it ships). Durable project knowledge lives in **committed repo docs** — `ARCHITECTURE.md` (the constitution), the top-level design/decision docs (e.g. `CALENDAR_AUTHORITY_FLIP.md`), `ISSUES.md` (open findings), and `PAPERCUTS.md` (dev-time-sink log). **These are the source of truth for any session, local or cloud.** (Claude Code's file-based memory at `~/.claude/projects/.../memory/` is **local to one machine** and is NOT visible to cloud sessions — anything durable there must be mirrored into a committed doc.)

**PAPERCUTS.md:** when you lose time to a tooling/gotcha issue, append one line — `date · symptom · fix · project`. Check it first when tooling fails mysteriously.

### Run-the-whole-list workflow (don't stop between items)

The owner often submits **a full list of items and expects the agent to run it end-to-end
without stopping between them.** Default to that: work each item through
`implement → test → boot-check → commit → push integration → next` at your own pace,
and **do not pause for approval between routine, verified, test-covered items.** Keep
moving; report at the end, not between steps. (This is the standing preference — see
memory `feedback_move_fast_hold_shape`.)

Two things still interrupt the run, regardless of pace:
- **A real decision for the owner** — anything with the same shape as a data-authority
  flip or a `STATE_SCHEMA_VERSION` bump, where *"tests pass" and "this is the right
  call" are different questions* (the Decision-boundaries list above). Flag it, keep
  going on everything else, and hold only that item.
- **A blocked item** — if one item can't be done cleanly, **don't halt the whole
  list**: log it to `ISSUES.md` (or hand it to the **reviewer** subagent), report it,
  and continue with the rest. Pull a check/feature that would pass vacuously rather
  than shipping it; record why.

For a second, skeptical pass on finished work without stopping the line, use the
**reviewer** subagent (`.claude/agents/reviewer.md`): it self-critiques and logs to
`ISSUES.md` instead of blocking. `git push` to non-`main` branches is auto-approved;
Netlify deploys stay gated (see Git / GitHub below); DB migrations don't (owner, 2026-11-23).

**`ISSUES.md` isn't only for the reviewer subagent's formal pass.** Log to it in the
moment, on *any* task, whenever you notice something real but not worth interrupting
current work for — a shortcut taken to keep moving, a known gap, an environment quirk
that isn't a `PAPERCUTS.md`-style tooling gotcha, dead code spotted in passing,
anything you'd otherwise just mention in passing and lose. Same entry shape and
severity tags as the reviewer's own entries (see the format note at the top of
`ISSUES.md`) — this is a standing habit for every session, not a step that only fires
when a dedicated review pass runs.

**Lightweight triage between tasks.** When you're between tasks with nothing else
queued, glance at `ISSUES.md` rather than letting it silently accumulate: skim for
entries that are now stale (already fixed elsewhere, no longer reproducible, or
overtaken by a later change — check them off or delete), and for anything that looks
cheap to close (a one-line fix, a `P3` nit) — mention it to the owner rather than leaving it
to rot. This is a glance, not a scheduled audit: don't derail onto fixing everything
found this way unless it's genuinely trivial.

## UI conventions

**Page menus** (owner, 2026-10-17; flat again 2026-10-20): the landing links and the page-title menu are **flat lists in every view — no group headings** (`views.js` `isFlatView` is always true). The markup still sits in `PAGE_GROUPS` order (`page-groups.js`, kept so headings could come back in one place); the buttons are static markup in index.html (ids kept), wired from `pageNavButtons()` in app.js. **No menu entry for Tasks** (inside the Calendar), **Weather** (the dock only) or **Scores** (a News section). A new page: add it to `PAGE_GROUPS`, both menus' markup and `pageNavButtons()`, and `test/architecture-page-groups.test.js` checks they agree. The page menu marks the current page. The landing box is only as wide as its links. QA: `npm run qa:page-groups`.

**Views** (owner, 2026-10-20): the app has three views — **Personal** (Calendar, News, Finance, Document, Watch, Listen, Photos, Mail, Health — was Exercise, Leisure), **Household** (Calendar, Meal Plan, Finance, Shop, Watch, Listen, Photos, Explore) and **Business** (Calendar, Document — the owner, 2026-12-05), all listed flat. Meal Plan and Shop are Household's only (owner, 2026-10-20), and so is Explore (owner, 2026-10-22), whose trips are the household's shared list in every view. The view band (the view's name in the script face) sits under the landing logo and takes the page title's place while the page menu is open. On the landing page a swipe anywhere on the page switches views (no chevrons there); in the page menu, swipes on the band, its ‹ › and the arrow keys switch only the menu, and the page changes when a page in the new view is picked (`menuViewKey` / `commitMenuView`). Cyclical. **No Overview entry** (removed the owner, 2026-12-06 — Liv the assistant handles the day's rundown). Only the admin has more than one; everyone else has Household. The list, pages and rules are in `views.js`; app.js wiring is under "Views: Personal, Household, Business". A new page goes in `VIEW_PAGES` for every view that should hold it. Display is per view (`state.viewDisplayPrefs` for the admin's Household and Business). **Each view picks the data row a page reads** (`views.js` `scopeForView` → `alignScopesToView` → the existing `setSectionScope` swap; three scopes for the Calendar: personal `u-<uid>`, household `<groupId>`, business `<spaceId>` from `live_spaces`). Shadows are keyed by scope (`shadowData(section, scope)`). The Personal calendar shows Household / Business as opt-in layers (`state.viewLayers`). Plan, decisions and what's built: [VIEWS_DESIGN.md](VIEWS_DESIGN.md). QA: `npm run qa:views` (delete data/tableplan-state.json first).

**Descriptions go behind an (i) button — app-wide standard (owner, 2026-11-29).** Don't put explanatory subtext under section titles, row labels or at the end of a section; put a small (i) next to the title/label and show the text in the little window it opens, so pages don't feel cluttered. Use the helpers in app.js: `infoHeading({ title, id, text })` for a section title, `infoRowText(id, label, text)` for a switch row's label, `settingsInfoButton(id, label)` + `settingsInfoPanel(id, text)` for anything else, and `setContextSettingsTitleInfo(text)` for a whole Settings window. One document-level handler (`bindInfoButtons`) opens/closes them, one at a time per window — inside a `<label>`, keep the panel outside the label so tapping it doesn't flip the switch. Live **status** (e.g. "Turned off for your household", "Showing Christmas today", errors) is not a description and stays visible. Styles: `.settings-info-btn`, `.settings-info-pop`, `.info-head`.

**Two layouts — Top-down and Bottom-up — both permanent (owner, 2026-11-30).** Settings › Display › Layout picks Top-down (page header at the top, dock at the bottom — the original) or Bottom-up (header along the bottom of a phone screen, dock and its colour at the top). The owner is improving Bottom-up but must always be able to switch back, so **every Bottom-up change is scoped**: CSS only inside styles.css's "Bottom-up layout" block with every selector on `[data-controls="bottom"]` (`test/theme-layouts.test.js` fails otherwise), JS behind `controls === "bottom"`. Never restyle the base to get a Bottom-up result. A new page or header row must work in both — run `npm run qa:layouts` (Top-down on every page, then Bottom-up).

**No buffer inside a page's window (owner, 2026-11-30):** `.planner-column` has no padding — the default for every page, new ones included. Bars, tab rows and lists run to the window's border; give the page's own content the gutter it needs (usually 10px), as Shop, Finance (`.fin-tab-body`), Meal Plan and Photos do.

**Settings windows:** the title, back arrow and ✕ stay pinned at the top (`.settings-window` on the dialog); no "Done" button at the bottom — ✕ closes.

**Toggle switches:** the house toggle is `<input type="checkbox" class="live-toggle">` — a 36×20 pill with sliding knob, defined in styles.css (search "House toggle switch"). Use it for every new on/off control instead of inventing a style. Beware the `.recipe-form label` grid rule: labels containing a toggle must be added to its `:not(...)` exclusion list or laid out with their own flex row.

**Text-box clear button** (owner, 2026-10-15 — the rule for every text box, existing and future): once the user has typed into a single-line text box, an "x" on a subtly shaded circle sits at its far right, and tapping it empties the box. This is automatic: `input-clear.js` (installed at boot) handles every `text`/`search`/`email`/`url`/`tel` input app-wide, including ones rendered later and inside dialogs, so **don't build a per-page clear button for a new box.** It clears by firing the normal `input` + `change` events, so the box's own handlers react as if the user had deleted the text. Not covered on purpose: textareas, passwords, numbers, dates and other pickers, read-only/disabled boxes, and boxes under 80px wide. A box that must not get it (because it already draws its own clear control) takes `data-no-clear` on itself or an ancestor — recipe, music and radio search do. Check with `node scripts/qa-input-clear.mjs` against the dev server.

**Colors and themes** (owner, 2026-10-14): new CSS uses the color tokens (`--ink`, `--surface`, `--accent`, `--on-accent`…), never literal colors, so every theme reaches it. Mode (Light/Dark/Auto) and theme are per person and resolved in `theme.js`; CSS only sees `data-theme="light|dark"` and `data-palette`. Visibility comes first: every theme passes `test/theme-contrast.test.js` (4.5:1). See [THEMES_DESIGN.md](THEMES_DESIGN.md).

**Notifications windows** (owner, 2026-10-06 — the standard for every bell): a notifications window is **never open with nothing in it**. (1) Tapping a bell with nothing to review does **not** open the window — show the "You're all caught up." toast instead (a bell whose count isn't loaded yet may load it first, then open only if there is something). (2) When the **last item is addressed** (added, dismissed, approved, reviewed), the window **closes by itself** — no "all caught up" screen with a button. (3) If a refresh empties an open window, it closes too. Current windows: Meal Plan recipes (`mealplan-ui.js`), Recipe Box review (`recipes-ui.js`), Mail suggestions and Explore proposals (`app.js`), Finance review deck (`finance-ui.js`). A new bell follows the same three rules.

## Settings must sync by their own stamp

**Every synced setting or preference goes in `TRACKED_SETTINGS` in `settings-sync.js`** (owner, 2026-10-06). Without that, a device holding an old copy can put the old value back, which is how the Mail AI toggles kept reverting. To add one: (1) add the key to its section in `STATE_SECTIONS`; (2) add it to `TRACKED_SETTINGS` under the same section — `"value"` for a scalar or a list saved as a unit, `"fields"` for an object of independent toggles; (3) list it in `MERGE_NEWER_WINS_KEYS` (test/architecture-state-merge-coverage.test.js) with a reason starting `scalar preference` or `settings object`, which is what makes the guard in test/settings-sync.test.js check it. The handler only needs its usual `persist()`. A new field inside an already-tracked `"fields"` object (a new Mail AI toggle, for example) is covered with no extra step. A section with no stamp map yet needs a new `SETTING_STAMP_KEYS` entry; a finance key needs a `STATE_SCHEMA_VERSION` bump, so ask first.

## Mail AI features

Every AI email-processing feature MUST have an on/off toggle in Mail → gear menu → **Automation** (Settings › Mail AI until 2026-10-15; the code keeps the `mail-ai` / `mailAiSettings` names). To add one: (1) add an entry to the `MAIL_AI_FEATURES` registry in app.js (key, label, description) — the toggle UI renders automatically; (2) the server-side function must check its flag in `state.mailAiSettings.<key>` (config section, row `personal:config`) and do nothing when off. **Features are on by default** (owner, 2026-09-29): set `defaultOn: true` and have the server treat only an explicit `false` as off (`mailAiSettings?.<key> !== false`). **Exception — `assistantMailRead` (the chat assistant reading email on request) stays OFF by default** (owner, 2026-09-29): server and client treat only an explicit `true` as on. Don't flip it to match the rule.

## Mail reading frame

An HTML email is read in a sandboxed frame built by **`mail-frame.js`** (sanitizing, image handling, fit/size); `app.js` only injects the mail app's wiring (`onReady`) and the embedded-image fetch. Four rules, each learned the hard way:

- **Set the frame up when its markup is parsed, never on `load`.** `load` waits for every image, which is what made image-heavy email slow to open (12.5s in the check's 30-image email; the fix made it ~40ms). Images then fill in and each one re-fits the height.
- **`loading="lazy"` does nothing in this frame** — the sandbox has scripting off, and browsers ignore lazy loading without scripting. Remote images are parked on `data-lz-src` and given their source from the parent as they near the screen. An image the email hides is never fetched.
- **Remote images always load, with trackers stripped** (owner, 2026-10-08; made permanent 2026-10-14 — there is no switch and no Settings → Mail Reading): 1×1 images and known open-tracking URLs are removed before the frame is built. `mail-frame.js` still supports `block`, but the app never uses it. Images never touch Supabase: remote ones go sender → device, embedded (`cid:`) ones go through the `attachment` action (Netlify → Gmail), capped per email and cached for the session.
- **Pinch to zoom is the frame's own** (owner, 2026-10-16): index.html's viewport is `user-scalable=no`, so the Mail page mounts frames with `pinchZoom: true` and `mail-frame.js` scales the fitted email itself (1–4×), inside a `.mail-msg-zoom` wrapper that scrolls sideways. A re-fit while zoomed measures at the fitted size and puts the zoom and scroll back; don't measure the frame at its zoomed height. **On the iPhone the frame's own touch listeners never run** (WebKit runs no listener in a sandboxed, script-off frame), so the pinch comes from a native recognizer: `LinkOutPlugin.swift` `MailPinchRelay` → "mailPinch" → `handleNativeMailPinch` (owner, 2026-12-11).

After changing the frame run **`npm run check:mail-frame`** (`scripts/check-mail-frame.mjs`): self-contained headless Chromium against the real module with deliberately slow images. It checks when the email becomes readable and exactly which images are requested. No iOS WebKit there, so a frame change still needs a look on the phone.

## Git / GitHub

**Local commits are welcome — commit freely as work completes.** The owner likes reviewing changes locally before they go out.

**Push to GitHub freely after any completed, verified commit — no need to ask first.** Netlify deploys still require explicit confirmation before proceeding, with one exception. **Exception: the scheduled deploy task (owner, 2026-12-27).** The Tuesday and Friday 3:41am Central run of "Liv scheduled deploy" is pre-approved for one production deploy per run, so that run doesn't stop to ask: once its own checks pass (credit check, green code checks, migrations, PRE_PUSH_CHECKLIST.md) it opens and merges its one `[deploy]` PR itself, since the auto-merge workflow never merges those. It covers only that scheduled run, never another session, a second deploy or a retry on another day. **For every other deploy, ask the owner before every single one** (owner, 2026-10-20): an OK covers that one deploy only — never a later one, even in the same session or for a fix to what was just deployed. Deploys cost credits; a TestFlight build doesn't, so offer that for the iPhone in between. **Merging to `main` no longer deploys by itself (2026-09-27):** a production build runs only when the commit on `main` has **`[deploy]`** in its message (`netlify.toml` `ignore` → `scripts/netlify-ignore.sh`; deploy previews always build). So a merge is safe once the owner has OK'd it; a `[deploy]` commit is the boundary that matters. Netlify Free plan: ~20 production deploys/month (300 credits ÷ 15 credits/deploy).

**GitHub merges Claude's PRs itself (owner, 2026-11-30 — "set up the GitHub workflow that auto-merges Claude's PRs when checks pass"):** `.github/workflows/claude-auto-merge.yml` merges any open, non-draft `claude/...` PR into `main` once every check on its head is green (Netlify's previews aside) and it has no conflict, then starts the TestFlight build unless only docs/tests/scripts/server/config changed. So **don't merge PRs yourself** — push a `claude/...` branch, open the PR, and let the workflow do it; this works from any chat or device, including Project chats where the repo's `.claude/settings.json` approvals never load. It never merges a PR with `[deploy]` in its title or commits. **Add the `hold` label** (and say so to the owner) to any PR that needs his OK first — the Decision-boundaries items below; add `no-testflight` to skip the build. If a PR was green before the workflow could see it, re-run its CI to trigger the merge.

**Auto-merge PRs to `main` (owner, 2026-10-01, "for now"):** don't wait for the owner's approval to merge. Once a PR's CI is green on its current head, it has no merge conflict, and the work is verified (tests and boot check where relevant), merge it yourself; its `undeployed/` entry rides in the PR. This changes only the merge step. **DB migrations no longer need his OK (owner, 2026-11-23); apply them and report what was applied.** Merging a PR and starting a TestFlight build are pre-approved in `.claude/settings.json` (owner, 2026-11-23; "merges like this should be made automatically", 2026-11-30) — but only in the exact form the rules match: run each as its own command (no `cd … &&`, no `;` chains), with the repo spelled lowercase: `gh api -X PUT repos/LukeDEvans/tableplan/pulls/<n>/merge -f merge_method=merge` and `gh api -X POST repos/LukeDEvans/tableplan/actions/workflows/ios-testflight.yml/dispatches -f ref=main`. Any other spelling falls to the auto-mode classifier, which blocks it: after merging work that reaches the iPhone, start the TestFlight build. **Still gated:** `[deploy]` commits and Netlify deploys (except the scheduled Tuesday / Friday run, above), and anything on the Decision-boundaries list (data-authority flips, `STATE_SCHEMA_VERSION` bumps, auth, secrets). Raise those with the owner before implementing, as before. A PR that carries one of them still waits for his OK to merge.

**Supabase Edge Functions deploy from the repo (owner, 2026-12-04):** `.github/workflows/supabase-functions.yml` deploys every `supabase/functions/<name>/` a merged PR changed (the auto-merge workflow dispatches it; a direct push to `main` triggers it too), using the `SUPABASE_ACCESS_TOKEN` repo secret (Edge Functions access only). So **don't deploy functions by pasting code through the Supabase tool** — commit the change (rebuild any bundle first) and let the merge deploy it, or run the workflow by hand (Actions › Supabase functions, names or "all"). JWT checking per function is set in the workflow's `VERIFY_JWT` list. Supabase function deploys aren't Netlify deploys and need no OK.

**Every merge to `main` that isn't deployed adds its own file, `undeployed/<branch without claude/>.md`, in the same PR** (what shipped, the PR, post-deploy steps), so undeployed work isn't forgotten. One file per PR (owner, 2026-12-15) so parallel sessions never conflict — **never add entries to [UNDEPLOYED.md](UNDEPLOYED.md) itself**, which only explains the folder (a test enforces it). After a deploy, those post-deploy steps move to [POST_DEPLOY_CHECKS.md](POST_DEPLOY_CHECKS.md) (checks for work that is live) and the `undeployed/` files are deleted — the folder only ever lists work that hasn't shipped. **Deploys are scheduled** (owner, 2026-12-15): a scheduled task deploys Tuesday and Friday at 3:41am Central when something is waiting and a credit check passes; that slot is the owner's OK for that one deploy. Any other deploy still needs his explicit OK. **Sort them by who does them** (owner, 2026-11-17): Claude does every server/log check itself and the web checks in the owner's Chrome (Claude in Chrome); iPhone-only checks are **not** listed for the owner (owner, 2026-12-13: he always checks on the phone himself), so don't put them on his to-do lists. Claude does its share without being asked.

**Before any deploy (a `[deploy]` commit on `main`), run through [PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md)** — especially the mobile horizontal-fit pass (every page must lay out within a ~360px phone; no sideways scroll, nothing clipped at the right edge) — and include everything in `undeployed/`. Report anything that fails before proceeding.

## Domains & parallel-agent development

This repo is set up for **parallel, multi-agent work** (Claude Code subagents and
cloud/web sessions) — one agent per domain. Per-domain subagents live in
[.claude/agents/](.claude/agents/). [ARCHITECTURE.md](ARCHITECTURE.md) §4 is the
source of truth for boundaries; this table maps the parallel-work domains to their
code. Read **Architecture Decisions** (below the table) before working calendar,
the recipes cluster (recipes / meal-plan / groceries / cook), or health.

**Keeping agents current (owner, 2026-10-13) — update them as you go, not in audits.**
Every PR that changes a domain also updates its agent in `.claude/agents/` in the
**same PR**:
- **Mechanical changes are enforced by CI.** Each domain agent has an
  `## Ownership (checked by CI)` section (`- files:` and `- state:` lines).
  `test/architecture-agent-coverage.test.js` fails when a module, `calendar/`, `music/` or `messaging/` file,
  Netlify function or `STATE_SECTIONS` key is claimed by no agent, when an ownership
  entry matches nothing (renamed or removed), or when agent text names a file that
  doesn't exist. Fix it in the owning agent; genuinely cross-domain files and keys go in
  the test's `SHARED_FILES` / `SHARED_STATE` with a reason. Never loosen the checks.
- **Each agent opens with a code map (owner, 2026-12-15).** Its `## Where to look` section
  (right after the opening paragraph, ≤ ~15 lines) names the entry points (`show*App`,
  `create*Module`, routes), the main functions a change touches with the file each lives
  in, the server functions, and the domain's app.js markers — one comment line
  `// @agent <domain>: <what>` at the start of each of its app.js sections (`grep -n
  "@agent news" app.js`). **Every PR that renames, moves or adds a domain's entry points
  or main functions updates that agent's Where to look in the same PR**;
  `test/architecture-agent-map.test.js` fails when a named identifier no longer exists, a
  marker names no agent, or a cited marker is missing. **A page task starts by reading
  only that page agent's Where to look and Ownership sections**, then goes straight to the
  code. Agents keep current rules, one or two lines each; dated decision history lives in
  the domain's design doc under "Decision history".
- **Decisions are on you.** When the owner makes a decision about a domain (behavior, a rule,
  something removed or moved), add it to that agent's text in the same PR (a short rule; the
  dated detail goes in the design doc's Decision history), and fix its
  `description:` line if it no longer describes the domain. A new page or domain gets a
  new agent and a row in the table below.
- The **reviewer** checks both.

| Domain | Dedicated modules | `app.js` area (`activeAppArea`) | Data home |
|---|---|---|---|
| **finance** | `finance-ui.js` (`createFinanceModule(deps)` — the whole finance UI: services, transactions + review deck, txn-receipts, budget/accounts/income, insights) + pure logic in `finance-actuals.js` / `finance-csv.js` / `finance-sync.js` / `finance-review-gesture.js`; `receipt-*.js` shared with Shop — `app.js` keeps only `showFinanceApp`. ⚠️ **sync/hydration gate stays in app.js** (see below) | `"finance"` | `tableplan_states` JSONB (`state.finance*`) — **Supabase-only, never localStorage** — **plus the relational `finance_transactions` ledger** (durable bank/CSV/manual rows; `finance-transactions.js` pure core, `finance-txn-store.js` client data module, `netlify/functions/_finance-ingest.js` server ingest; read path gated by `state.financeTxnSource` — see FINANCE_TRANSACTIONS_DESIGN.md). **Cross-domain:** Calendar reads `financePaydaysInRange` + `formatFinMoney` (payday dots / bill display); state-sync calls `invalidateFinanceLabeled`; receipts come from Shop's `state.receipts` via injected interface (RECEIPTS.md) — `finreceipts_` is only the email/extension inbox |
| **calendar** | `calendar/` (`recurrence.js`, `model.js`, `projection.js`, `tasks-project.js`, `sources.js`, `reconcile.js`, `normalize.js`, `ics.mjs`, `meal-plan-share.js`, the Google Calendar API sync: `google.js` + `google-client.js` with `netlify/functions/_gcal.js` / `gcal-*` — see GOOGLE_CALENDAR_SYNC_DESIGN.md — and per-person event reminders: `reminders.js`, `reminder-prefs.js`, `reminders-native.js` — see IOS_NOTIFICATIONS_DESIGN.md) | `"plan"` (calendar) + `"do"` (Tasks) | `state.planEvents`; Google-backed calendars are Google-authoritative (device cache, never synced state; mapping in the `gcal_links` table); **`state.calendars` + `state.planCalendars` will be unified into one canonical list (`source: "linked" \| "ics"`) — see Architecture Decision #1** |
| **recipes** *(includes cook — Decision #2a)* | `recipes-ui.js` (`createRecipesModule(deps)` — recipe library/folders/tags, recipe view + editor, import/scan/parse, **cook** (active-cooking + cook log), recipe timer, AI cleanup, trash, recipe nutrition editor + AI estimate, and the **relational `eat_recipes`/`eat_folders` data layer**; ~227 fns) with 17 pure normalizers exported top-level (boot). `app.js` keeps meal-plan (see meal-plan row) + `showEatApp` nav + the restore/backup machinery. See **RECIPES_EXTRACTION.md**. | `"eat"` (recipes + cook — one shared `eat` shell via `activateEatShell`, kept as glue in `app.js`) | **relational** `eat_recipes`/`eat_folders` (direct PostgREST, not the JSONB-section pattern) **plus** JSONB `eat` section (`recipes, trashedRecipes, folders, recipeTags, activeCooking`, …). ⚠️ Shared/injected, NOT recipe-owned: `prepareScanImage` + scan seam (app-wide, also finance/groceries/article), ingredient-options (`prepOptions`/`openIngredientOptionsDialog`, shared with groceries), `supabaseBaseUrl`/`supabaseHeaders`/`deleteSupabaseRow`. **Cross-domain:** exposes `activeRecipes`/`openRecipeView`/`saveRecipeRow`/normalizers to meal-plan; `onRecipeViewDialogClose` wired by bindEvents. **Known latent bug (pre-existing, preserved): `readableDuration` is undefined in the client** — `parseJsonLd` throws only if an ISO-8601 duration path runs |
| **meal-plan** | `mealplan-ui.js` (`createMealplanModule(deps)` — the planner (render + meal-entry drag/drop + editing), auto-rules (UI + logic), meal-context, meal-plan settings, meal-plan recipe cards, restaurant seam, recipe/ingredient pickers, auto-generate, serving writeback; 236 fns) with 6 pure normalizers exported top-level (boot); + `meal-plan-servings.js`. **Instantiated LAST** (it's the hub — groceries/recipes get its bridge via thunks; it consumes their interfaces). `app.js` keeps `showEatApp` nav + the shared week/slot/plan-record infra (`weekState`/`weekKey`/`mealSlotsForWeek`/`slotEntries`/`recipeForSlot`/`groceryRecipeForSlot`/`createBlankWeek`/`currentWeek`/`startOfPrepWindow`, injected) + calendar readers + eat shell. See **MEALPLAN_EXTRACTION.md**. | `"eat"` (meal plan — same shared `eat` shell via `activateEatShell`) | JSONB `eat` section: `plans` (per-week records), `publishedWeeks`, `mealPlanConfig`, `autoGenerateRules`. ⚠️ each week record still carries a legacy `manualGroceries` field — **not** migrated (Decision #2b; the live grocery list is `state.persistentManualGroceries`). **Cross-domain:** creates Tasks via `addMakeAheadTaskForMealEntry`/`addPrepAheadTaskForMealEntry` (`"do"`); reads `state.planEvents` + synced calendars via injected readers (**dual list preserved — Decision #1 not applied**); owns the restaurant seam (consumes groceries' `groceryPlacesApiUrl`); ~17 shared mutable lets (`currentWeek`, `activePlannerDayId`, pending picker selections, drag state) stay in app.js via injected get/set accessors |
| **groceries** | `groceries-ui.js` (`createGroceriesModule(deps)` — shopping list, stores, pricing, receipts + receipt-scan, checklist, next-stop, pantry; 290 fns) with 24 pure normalizers exported top-level (boot-called by `defaultState`/`normalizeState`/`mergeStates`); + `grocery-catalog.js`, `grocery-sources.js`. `app.js` keeps `showShopApp`/`showInventoryApp` nav + the restaurant seam. See **GROCERIES_EXTRACTION.md**. | `"shop"` (a Shop space alongside `"checklist"`/`"inventory"`) | JSONB `grocery` section (`groceryStores, groceryBaseItems, persistentManualGroceries, receipts, groceryChecklist, pantry, priceHistory`, …). **`receipts` is the one receipts list for Shop AND Finance** (per-line budget category, source, linked txn) — Finance reads it only via the injected `receiptsForFinance`/`importFinanceInboxReceipts`/`linkReceiptToFinanceTxn`/`openReceiptDetail` (see RECEIPTS.md). The live manual-grocery list is `state.persistentManualGroceries` (grocery-owned). ⚠️ legacy `week.manualGroceries` in meal-plan's `eat` record is **not** migrated (Decision #2b) — only a boot normalizer in app.js folds it in. **Cross-domain (all injected):** `inventoryItemList()` + `seedGroceryChecklistFromInventory` (inventory — see inventory row); exposes `groceryPlacesApiUrl`/`groceryPlacesRequestOptions` to **meal-plan's** restaurant seam (`selectRestaurantForMeal`); reads the shared week cursor (`weekKey`/`weekState`) + `buildGroceryItems` reads meal-plan slots + recipe ingredients; seam accessors for `shopSpace`, store-search location, and the receipt-scan draft |
| **cook** | *(folded into **recipes** / `recipes-ui.js` — not a separate module; Decision #2a)* | `"eat"` (part of the recipes view) | `state.activeCooking` + per-recipe `cookLog` (JSONB `eat` section) |
| **travel** | `travel-*.js` (geo, ingest, interpret, itinerary, mode, model, optimize, refs, transitions) | `"explore"` | `state.travel*` (canonical in `travel-model.js`). **Explore** is a **Household** page (owner, 2026-10-22): the trips are the household's shared list, read in every view (`scopeForView` → `travel` is always `household`); opens on Local / Regional / National / Global rows of trips sorted by distance from home (`explore-scope.js`; a user's move is `trip.scope`; lookups cached on the device only). The rows are the only way between trips — no "All trips" list (2026-10-22) |
| **health** *(no health module yet)* | none — nutrition & Daily Dozen (`daily-dozen.js`, `nutrition-domain.js`, `nutrition-provider.js`) are **owned by the recipes cluster** (Decision #3); `food-health*.js` + the `"sweat"` exercise UI stay in `app.js` for now. **Apple Health** (2026-11-24, HEALTH_DESIGN.md): `health-workouts.js` (pure: filing a Watch workout, inbox, rings), iOS `LivHealthPlugin.swift` + `HealthSyncEngine.swift` (read-only HealthKit, background delivery, health-only device key), `supabase/functions/health-sync` | `"sweat"` (exercise) | state sections. **Health** (was Exercise, 2026-12-11) in the **Recreate** menu group (`#health` / `#sweat` / `#exercise`; `#nutrition` for its tab): an **Exercise** tab — rows of workout cards per kind (Strength, Cardio, Games), each ending in a **+** — and a **Nutrition** tab (Daily Dozen / food log, moved from the Meal Plan; data still the household `health` section). Health copies live in `live_health_workouts` / `live_health_days` (owner only, **never Household**); filed logs carry `healthId` + the Watch numbers. The owner only for now |
| **contacts** | `contacts.js` (rendering, editing, groups, photo, vCard import/export, all contacts state) — `app.js` keeps only the `showContactsApp` nav entry + the injected module wiring. **Lives inside the Mail page** (no home-grid / page-menu entry): a "Contacts" item under the mail folders (and "Open contacts" on the not-connected screen) puts Mail into contacts mode (`.mail-page.is-contacts-mode`, `#contactsMainPage` replaces the message list); `#contacts`, calendar birthdays and the assistant still route through `showContactsApp` | `"contacts"` | `state.contacts`, `state.contactGroups` (no canonical `people` model yet — §21) |
| **music** *(the music tab of Listen)* | `music-streaming.js`, `music-provider-*.js` (applemusic/internetarchive), `music-canonical.js`, `music-library*.js`, `music-source-resolver.js`, `music-tags.js`, `media-provider-music.js` | `"media"` (music tab) | `state.musicLibrary`, `state.appleMusic`, media state. Listen is in the **Media** menu group and opens from the bottom dock's mini-player (route `#media` still works) |
| **language** *(Dutch practice, on Leisure)* | Pure: `language-match.js` (matching board), `language-curriculum.js`, `language-words.js` (the owner's pasted Rosetta Stone words + `buildCourse`), `language-srs.js` (FSRS flashcard scheduler), `language-drills.js`, `language-sentences.js`, `language-progress.js`; data: `language-nl-starter.js`, `language-nl-sentences.js` (**provisional**); `language-speech.js` (voice / recognition / recording; `LivLanguage` iOS plugin, `LivLanguagePlugin.swift`); `language-verbs.js` (conjugation; never a guessed form), `language-cloze.js`, `language-nl-wordorder.js`; UI: `language-ui.js` (`createLanguageModule(deps)`: hub, lessons, settings, the board) + `language-ui-cards.js` / `-drills.js` / `-words.js` / `-more.js` (verbs, word order, fill in, the news reader); server `netlify/functions/dutch-reader.js` (NOS feeds, article text, Claude word lookups — nothing stored). **No hearts/XP/streaks, no daily reminder** (owner). See LANGUAGE_PRACTICE.md | `"recreate"` (the `dutch` hobby's detail view) | personal `recreate` section: `languageWords` (per-device counters, max-merge), `languageSessions` (union, newest 50), `languageCards` (later review wins), `languageUserLessons` / `languageUserWords` (later edit wins, tombstones), `languagePrefs` (TRACKED_SETTINGS), `languageNotes` (later edit wins) |
| **weather** | `weather-ui.js` (service + page render/handlers + radar map) `createWeatherModule(deps)`; pure logic in `weather-cache.js` / `weather-condition.js` / `weather-art.js` — `app.js` keeps only `showWeatherApp` + the shared `ensureLeaflet` loader | `"weather"` | `state.weatherLocations`, `state.weatherActiveLocationId`. **Weather opens only from the bottom dock's weather ticker** (no menu entry since 2026-10-20) (`renderWeatherTicker`, a slide of the app-wide dock in app.js — `DOCK_SLIDES`; route `#weather` still works). **Cross-domain:** `getCurrentConditions()` is consumed by Travel Mode; `ensureLeaflet` (Leaflet CDN loader) is shared with Travel Mode's map |
| **scores** *(News → Scores — a News section of its own since 2026-11-20, a tab of Sports from 10-20; owned by the news agent)* | `scores-ui.js` (`createScoresModule(deps)` — the Scores view, mounted by News through its injected `scores` interface; `showScoresApp` / `#scores` open it there; teams and leagues in News's gear menu › Scores) + `sports-model.js` (pure: league catalog, canonical Game/Team, favorites, arrangement — shared with the function) + `netlify/functions/scores.mjs` with provider adapters `_scores-espn.mjs` / `_scores-thesportsdb.mjs` behind `_scores-providers.mjs`. **Only an adapter may know a vendor's URLs or JSON.** See SPORTS_SCORES_DESIGN.md | `"news"` (route `#scores` opens News → Scores; shares News's page switch) | `state.sportsPrefs` (favorite teams, leagues, order) in the personal `recreate` section — per user. Scores themselves are never stored |
| **news** | `news-ui.js` (`createNewsModule(deps)` — stories, sections, papers, Sync Settings (newsletter briefings live only in Listen); mounts the Saved view and the reader, whose data/logic stay in `app.js`) + `news-ticker.js` (the dock's headlines-and-scores strip, `#dockTicker` above the dock's slides — reads only through News's `tickerLeads` and Scores' `getBoard`) + `news-device-signin.js`, `reader-return.js`, `article-native-reader.js`; server `gmail.js` (`newsFeed`/`updateNews`/`verifyNewsSignIns`), `_news-*.js`, `news-feeds.js`, article intake functions. See NEWS_PAGE_DESIGN.md, NEWS_INTAKE_DESIGN.md, MEDIA_SPLIT_DESIGN.md | `"news"` | relational `news_articles` (server); `savedArticles` + article keys in the `media` section (storage didn't move) |
| **listen** | podcasts / radio / Books / the queue / read-aloud (in the **Media** menu group with Watch): `media-queue-*.js`, `media-tier.js`, `media-progress.js`, `media-history.js`, `media-state.js`, `media-provider-podcast.js`, `media-provider-radio.js`, `radio*.js`, `podcast-retention.js`, the TTS/voice stack (`voice-*.js`, `tts-*`, `kokoro-*`). Stewards the shared playback engine + media hub | `"media"` (labels say **Listen**; keys `read`/`media` unchanged) | `media` section. Opens from the bottom dock's mini-player |
| **watch** | `media-provider-tmdb.js` / `-youtube.js` / `-jellyfin.js`, `media-availability.js`, `media-deeplink.js`, `media-watch-adapter.js`, `media-search-scope.js`; server `tmdb-*`, `youtube-search`, `showtimes` | `"watch"` (`#watchMainPage`; on the landing page + page menu) | `watch` section (`watchItems`, `watchPlans`, `watchSettings`, `watchShowtimesData`) |
| **mail** | `mail-frame.js`, `html-sanitize.js`; the Mail page lives in `app.js`; server `gmail*.js`, `_gmail-shared.js` (`runInboxSweep`), `sweep-background.js`, `_mail-jobs.js`, scheduled/weekly email. See "Mail AI features" + "Mail reading frame" above | `"mail"` (Contacts mode lives inside it) | `mail_accounts` / `mail_sweep_state` tables; `config` section (`mailAiSettings`, `mailReadingPrefs`, …) |
| **messaging** *(end-to-end encrypted messages — security-critical)* | `messaging/crypto/` (libsodium-based Signal protocol: keys, device certificates, X3DH, Double Ratchet, sessions; the app imports only `messaging/crypto/index.js`, **lazily**) + `messaging/envelope.js` (what's inside the encryption). All 7 build steps are done (the Messages tab of the Message page: 1:1, groups, cards, push); photos in messages and the crypto-chunk integrity check are the "later" list. See MESSAGING_DESIGN.md | (planned: the Messages tab of the Message page, renamed from Mail) | **never `tableplan_states`** — planned `msg_` tables hold only public keys and ciphertext deleted on delivery; plaintext lives on each device |
| **documents** *(the **Document** page — everyday documents + the Safe; the Safe is security-critical)* | Everyday (owner, 2026-11-04): `documents/page.js` (the page), `documents/everyday.js` (data: `doc_pfolders` / `doc_pfiles`, sign-in + row security, no Face ID), `documents/common.js` (shared helpers, no encryption code). The **Safe** inside it: `documents/ui.js` + `documents/crypto/` (end-to-end encrypted; vault keys, file keys, secretstream blobs, grants to devices, printed recovery code, rotation; reuses `messaging/crypto/` libsodium; loaded only when the Safe opens), Face ID / passkey lock, scanning. Room for a word processor, spreadsheets and slides (`doc_pfiles.kind`). See DOCUMENTS_DESIGN.md §25 | `"documents"` (Household + Personal; `#documents`; menus say **Document**) | **never `tableplan_states`** — `doc_pfiles` / `doc_pfolders` (everyday) and the `doc_` vault tables (wrapped keys, encrypted names); files in R2 (`p/` for everyday, ciphertext for the Safe) |
| **sheets** *(the spreadsheet inside the Document page — Google Sheets replacement)* | `documents/sheet/` — the in-house formula engine (`engine/`: parser, values, identity binding, dependency graph, ~300 functions checked against Google Sheets' own answers), the shared data on Yjs (`model.js`, rows/columns by identity), the engine bridge, the canvas grid (`grid.js`) and the screen (`ui.js`); reuses the word processor's session / live channel / stores. See SPREADSHEET_DESIGN.md and `.claude/agents/sheets.md` | `"documents"` (opens over the Document page) | `doc_pfiles` with `kind = 'sheet'`; content (Yjs state) and version slots in R2; **never `tableplan_states`** |
| **photos** *(the Photos page, Personal and Household since step 4, 2026-12-13)* | The page: `photos/page.js` (`mountPhotosPage`: All / Favourites / Recently deleted, the timeline, the photo view), `photos/library.js` (records pulled by changes-since, thumbnails), `photos/grid.js` (layout, pure), `photos/cache.js` (IndexedDB `live-photos`); app.js `showPhotosApp`. Sync: `photos/sync.js` (web view sync, older builds), the iPhone's `PhotoSyncEngine.swift` (background sync on the `supabase/functions/photo-sync` protocol), `PhotoLibraryPlugin.swift` + `PhotoLibraryActions.swift` (count, list, thumbnails, full size, video, share, favourite, delete, Markup), `photos/probe.js` (the count). Settings › Beta › Photos Check (admin). Decisions and build order: PHOTOS_DESIGN.md | `"photos"` (`#photos`; Personal and Household, Media group; moves via `photo_moves`, auto-share in `photos/share-rules.js` — PHOTOS_DESIGN §19) | **never `tableplan_states`** — `photo_items` / `photo_sources` (row security via `doc_can_access`) + R2 thumbnails at `ph/<photo id>/thumb`; originals stay in iCloud / Google until the home server |
| **browser** *(Liv's own web browser — iPhone app only; security-sensitive)* | `browser.js` (pure: account key, address rules, tracking parameters, which links route here, Liv-button actions) + iOS `LivBrowserPlugin.swift` (the native screen: address bar, toolbar, one `WKWebsiteDataStore` per Liv account for every view, tracker blocking, HTTPS first, no message handlers; catches every web link tapped in Liv). Inside Liv, **not** the default browser (owner, 2026-12-09), so Photos and Health stay. See BROWSER_DESIGN.md | none (a native screen over the current page; the tools panel's **Browse** tile) | **never `tableplan_states`** — website data per account on the phone; bookmarks/history/tabs later, encrypted |
| **inventory** | `inventory-ui.js` (rooms/containers/items, dialogs) `createInventoryModule(deps)` — `app.js` keeps only `showInventoryApp`. The old inventory "weekly checklist" dialog was removed 2026-10-13 (the Shop **Checklist** tab replaced it) | `"inventory"` (a Shop "space") | `state.inventoryBoxes`, `state.inventoryItems`, `state.inventoryRoomVisibility`. **Cross-domain (two-way, NOT isolated):** exposes `inventoryItemList()` (read by Groceries + Travel packing) and `renderInventoryPage()` (called by Shop's `setShopSpace`); injects `renderShopSpaceNav`/`renderGroceries`. Items' stored `trackWeekly` flag is legacy, read only by the Checklist's "Import from Inventory" |
| **views** *(global nav + per-view data rows — shared infra, flag changes)* | `views.js` (pure: views, pages per view, `scopeForView`, `VIEW_TOGGLE_SECTIONS`, the mirror scope stamp), `page-groups.js` (menu markup); app.js "Views: Personal, Household, Business" sections + `pageNavButtons()`. Leak guards: `test/architecture-view-scopes.test.js`. See VIEWS_DESIGN.md | all (the band, menus) | `state.viewLayers` (per person); the rows themselves belong to each page's domain |
| **settings** *(the Settings shell + Display — the framework is shared infra, flag changes)* | `theme.js`; app.js gear menu + Settings dialog (`openContextSettingsDialog` / `renderContextSettingsDialog`). Each page's own settings content stays with its agent; this agent owns structure, placement and conventions. The planned `SETTINGS_REGISTRY` + CI check (SETTINGS_AUDIT §6) isn't built yet. See SETTINGS_AUDIT.md, THEMES_DESIGN.md | the Settings dialog | `state.displayPrefs`, `state.viewDisplayPrefs`, legacy `themeMode` |
| **utilities** *(the nine-dot tools panel — tool tiles, Profile, Settings and the page's settings — and the Liv button: tap to chat, hold to talk)* | `utilities-ui.js` (menu, hold to talk, sheets, Scan's destination sheet), `home-assistant.js` / `home-ui.js` (Home: Home Assistant over its WebSocket API from the device, the demo home, Liv's `home_status` / `home_control`; see HOME_DESIGN.md), `scan-route.js`, `liv-search.js` (Chat with Liv's instant results), `calculator.js` / `calculator-ui.js`, `clock-model.js` / `clock-ui.js`, `wallet-model.js` / `wallet-ui.js`, `barcode.js`, `song-recognizer.js` / `shazam-ui.js`; iOS `LivClockPlugin.swift` (AlarmKit), `LivCameraPlugin.swift`, `SongRecognizerPlugin.swift` (ShazamKit); app.js "Utilities menu" + the chat panel's talk/search. Items the device can't do are left off (no Camera, Shazam or alarms on a laptop). See UTILITIES_MENU_DESIGN.md | none (sheets over the current page; ⌘K opens Chat) | `walletCards` (config, household), `walletCardsPersonal` + `songMatches` (recreate, personal); chat history, calculator history, timers, stopwatch, world clocks and alarm records on the device only; the Home Assistant address and token per account in the encrypted `liv-home` store, never synced; alarm details on the phone (UserDefaults) |
| **leisure** | app.js "Recreate page" sections (hobby rows, Sailing log, piano list, the Cadence viewer) + the **`music/` directory** (Cadence: score model, MusicXML, score following, practice). Dutch has a row here but belongs to **language** | `"recreate"` (labels say **Leisure**; `#leisure` / `#recreate`) | personal `recreate` section: `sailing*`, `piano*`, `recreateHobbies`; `cadence` section (`cadence*`); score files in IndexedDB + the `cadence-blobs` bucket |

**⚠️ The central constraint: `app.js` is ONE shared file.** Every domain's
rendering, event handlers, and state wiring live as *sections inside* `app.js` —
only the helper modules above are physically separate. So two agents on two domains
both edit `app.js` → **merge conflicts are the default failure mode.** Mitigations:
keep each domain's edits inside that domain's own `render*`/handler sections and its
dedicated modules; prefer moving logic *into* a domain module over growing `app.js`;
land small, frequent commits; and treat any `app.js` edit outside your domain's
sections as a shared-infra change (below).

**Shrink app.js a page at a time (owner, 2026-12-15 — chosen over a big rewrite).** When a
session works on a page whose UI still lives in `app.js`, moving that page's section into
its own module is part of the job: a `create*Module(deps)` factory with injected deps, the
same pattern finance / recipes / meal-plan / groceries followed (their `*_EXTRACTION.md`
maps). Keep `test/architecture-boot-safety.test.js` and
`test/architecture-injected-names.test.js` green, run the browser boot check, and update the
agent's Ownership, Where to look and `// @agent` markers in the same PR.

### Architecture Decisions (recorded — do not re-litigate)

Decisions the owner has already made about upcoming extractions. Agents working these
domains **follow them and do not reopen the debate.** None are implemented yet —
they are direction for when the work starts.

**1. Calendar — unify the two calendar lists.**
`state.calendars` (linked / eat-side calendars) and `state.planCalendars`
(ICS-imported calendars) will be merged into a **single canonical list**, with a
field (e.g. `source: "linked" | "ics"`) distinguishing origin. **Prerequisite before
any calendar extraction or refactor begins:** map **every** read and write of both
`state.calendars` and `state.planCalendars` across `app.js` (and record them here or
in a linked doc) — the blast radius is large (`renderPlanPage()` alone has ~42 call
sites), so it must be visible up front, **not discovered mid-refactor.** Do **not**
start the unification opportunistically inside another change, and do not begin it
until that map exists.

**STATUS (2026-09-19):** Phases 0–3 done (`state.calendarSources` is a forward-only
derived mirror; readers repointed; fetch/cache unified). **Phase 4 (authority flip)
is NOT PLANNED — revisit only if needed (owner, 2026-12-13); it was held because** the read-compat shim has a delete-resurrection gap that needs a scoped
`mergeStates` tombstone-routing fix first, and there is **no** `STATE_SCHEMA_VERSION`
bump (it's finance-only). Full record + the prerequisite fix: **[CALENDAR_AUTHORITY_FLIP.md](CALENDAR_AUTHORITY_FLIP.md)**.

**Google Calendar two-way sync (approved direction, 2026-10-12; Phase 1 merged in #90, deployed 2026-10-13):** Google is the
authority for Google-backed calendars through the transition, fetched per device and never written
into synced state (so it does **not** touch the held authority flip). The app becomes the master copy
later via a planned severance. Plan, decisions, and readiness criteria:
**[GOOGLE_CALENDAR_SYNC_DESIGN.md](GOOGLE_CALENDAR_SYNC_DESIGN.md)**.

**Notifications & per-person reminders (approved direction, 2026-10-13; Phase 1 merged in #95 and deployed 2026-10-13, TestFlight pending):**
reminders go only to each user who asked for them (stored in that user's `live_notification_prefs` row, never on
the shared event); the app — not Google — sends them; iPhone delivery is local notifications (Phase 1), then APNs
push (Phase 2, which also retires the daily briefing) and server-side reminders (Phase 3), all inside a hard
Supabase egress budget. Plan, decisions and egress table: **[IOS_NOTIFICATIONS_DESIGN.md](IOS_NOTIFICATIONS_DESIGN.md)**.

**2. Recipes cluster — separate modules, not one domain.**
Recipes, meal-plan, and groceries are **separate modules** — not one "recipes"
domain with internal files — because they evolve independently in practice. Shared
behavior between them (meal-plan generating a grocery list; servings scaling) must be
**explicit injected interfaces between modules** — the same pattern as contacts'
`refreshPlanIfActive` hook — **never** direct cross-module reaches into another
module's internals. The single `recipes` subagent should be **split to match** (one
agent per module: recipes / meal-plan / groceries).

**✅ STATUS: this split is now COMPLETE (2026-09-14).** All four are extracted:
`recipes-ui.js` (+ cook), `mealplan-ui.js`, `groceries-ui.js` (+ `inventory-ui.js`). The
shared week/slot/plan-record infra + calendar readers + the `eat` shell stay in `app.js`
and are injected. The factories are instantiated in dependency order —
inventory → groceries → recipes → **meal-plan last** (it's the hub) — and forward
cross-module references are deferred via `(...a) => name(...a)` thunks to avoid TDZ at
module load. Extraction maps: RECIPES_EXTRACTION.md, MEALPLAN_EXTRACTION.md,
GROCERIES_EXTRACTION.md.

**⚠️ Boot-safety guard — do not bypass.** `test/architecture-boot-safety.test.js` runs on every
`npm test`/CI pass and fails (with the exact file:line) on the two module-load crashes this
extraction repeatedly shipped — neither of which the build or the rest of the suite can catch,
since nothing else executes `app.js`'s module body: **(a)** a top-level module `export` that
references an **injected-only** dep (it runs outside the factory, so the name is undefined) —
this is how `recomputeMealPlanLayout`'s `meals.length = 0` hung the app on "Checking sign-in"; and
**(b)** any code reachable from module-top-level statements or `loadState`/`normalizeState` that
calls a **factory-destructured const before its factory has run** (TDZ) — this is how a stray
top-level `migrateLegacyRecipeOrganization()` threw "Cannot access … before initialization"; and
**(c)** a **factory-body `let`/`const` whose initializer references a name that stayed in `app.js`**
(reachable only via an injected getter) — `let activeAutoRuleDayId = activePlannerDayId;` moved
verbatim into the meal-plan factory threw "activePlannerDayId is not defined" at instantiation
(init such vars from the injected getter/dep, not the bare name); and **(d)** a **factory-
instantiation dep passed immediately (shorthand `X,` or non-thunk `key: EXPR`) that names a
top-level `app.js` const/let declared further down the file** — the deps object is evaluated at
module-load, so `createMealplanModule({ …, PLAN_COLORS, … })` with `const PLAN_COLORS` declared
~22k lines later threw "Cannot access 'PLAN_COLORS' before initialization" at boot (fix: declare
the const **above** the factory instantiations, or inject it via a deferred getter thunk — guards
(b) and (d) treat `name: (...a) => name(...a)` / `getX: () => x` as safe *because* they defer). When
you extract or move a domain: keep boot-called normalizers/config as top-level exports **only if
they close over module scope** (else leave them in `app.js`), run any one-time migration/
cleanup **after** the factory instantiations, and declare any module const you inject into a
factory **above** the instantiations. Keep this test green; don't weaken or delete it. (An esbuild
bundle can't verify this — it hoists top-level `const`→`var`, hiding module-const TDZ; the faithful
check is a native-ESM import of the *unbundled* source, which these static guards stand in for.)
**(e)** A companion guard, `test/architecture-injected-names.test.js`, parses every `create*Module`
factory and fails (file:line) on any name it uses that is neither injected, declared in the module,
nor a browser/JS global — the class that made Recipe Box "+" silently do nothing. Fix a failure by
injecting the name, never by adding it to the test's browser-global allowlist.

**▶ Browser boot check — run after any boot-order-sensitive change.** `scripts/check-boot.mjs`
(Playwright + headless system Chrome) launches the app against the **running dev server**
(`http://localhost:4174/`), watches the sign-in gate actually lift, enters local-dev mode, and
smoke-navigates **Weather + Contacts**, failing with the exact console/page-error output if boot
throws or hangs. It runs against the **un-bundled** dev-server source (Vite), which is the only
thing that reproduces module-const TDZ in a browser — a production bundle hoists `const`→`var`
and would *hide* it — so it catches exactly the class the static guards above defend, from the
runtime side. It would have caught tonight's **PLAN_COLORS** and **migrateLegacyRecipeOrganization**
crashes directly (both surface as an uncaught `Cannot access 'X' before initialization`). Commands:
- `npm run check:boot` — **one-command**: `vite build` (compile check) **+** the browser boot check.
- `npm run boot:check` — just the browser check (dev server must already be up: `npm run dev:local`).
Requires Playwright, pinned to **1.54.x** (last line supporting this machine's Node 18); it uses the
system Chrome via `channel:"chrome"`, so no Chromium download is needed. Run it after touching
factory instantiations / boot-order code, before proposing a commit.

*Amended after RECIPES_SPLIT_MAP.md mapped the actual code (2026-09-13):*

- **(a) Cook is NOT a peer module — it folds into recipes as a feature.** Cook has no
  standalone nav area or surface: it renders inside the recipe-view template
  (`activeRecipeViewTemplate(recipe, cookingItem)`, `cookLogTemplate`) and shares the
  `pendingCookLogId` module var with the recipe form. Extracting it as a peer would
  force circular access into the recipe view. So it moves **with** recipes. There is no
  `cook.js`; the four-way agent split becomes **three** (recipes / meal-plan / groceries).
- **(b) Groceries ⇄ meal-plan share stored data, not just behavior — do NOT migrate it.**
  The `eat`-section per-week record carries a legacy `manualGroceries` field
  (`createBlankWeek()` puts it next to `slots`). **Decision: leave the storage exactly where
  it is** (finance-sync-gate principle — preserve structure, don't fix it mid-extraction).
  *Refined during the extraction (2026-09-13):* the closer read showed the **live**
  manual-grocery list Groceries reads/writes at runtime is `state.persistentManualGroceries`
  (in the **grocery** section, grocery-owned — reached through the injected `state`, no
  special accessor). The `eat`-record `week.manualGroceries` is a **legacy** field touched
  only by a boot normalizer (`normalizePersistentManualGroceries`, called from
  `normalizeState`) that folds it into `persistentManualGroceries`. So **no live getter/setter
  into meal-plan's record is needed**, and that boot normalizer **stays in app.js** as
  hydration glue (Decision #2c). `groceries-ui.js` never references `week.manualGroceries`.
  A future data-migration task can revisit relocating the legacy field; **out of scope** here.
- **(c) One shared `eat` shell + section stays as glue — it is not being split apart.**
  Recipes, meal-plan, and cook(-as-recipes-feature) all render within one shared shell
  (`activateEatShell()`) and store in one shared `eat` Supabase section. That shell/section
  stays as glue in `app.js` (or a shared injected utility); **each module owns its own
  render + logic, but the shell and the section themselves are not split** — mirroring how
  finance's UI moved into `finance-ui.js` while its sync/boot machinery stayed in `app.js`.
- **(d) Additional touchpoints found beyond the original assessment** (preserve as injected
  interfaces, per the no-direct-reach rule above): **Tasks/"do" seam** —
  `addMakeAheadTaskForMealEntry` / `addPrepAheadTaskForMealEntry` create `do` tasks from
  meal entries; **inventory seam** — `seedGroceryChecklistFromInventory` + the shared
  `shopSpace` value (already documented on the **inventory** row — cross-reference it, don't
  re-document); **restaurant seam** — `selectRestaurantForMeal` couples groceries'
  store-search to a meal slot.

**3. Nutrition / Daily Dozen — owned by recipes for now, behind a narrow interface.**
There is **no health/wellness domain today, and none planned soon.** Nutrition and
Daily Dozen tracking (`daily-dozen.js`, `nutrition-domain.js`,
`nutrition-provider.js`) **stay owned by the recipes cluster.** Keep them behind a
**small, narrow public interface** (a limited set of functions / data shapes), not
tangled into recipe internals — so a future health/wellness domain, if one is ever
built, can consume nutrition data through that interface **without re-extracting it.**
**Do not build any health-side abstraction now** — just keep the recipes-side
interface clean.

### Shared infrastructure — flag, don't silently change

Used by every domain; a change here can break another agent's page, so **surface
the intended change (with rationale) rather than editing silently** (ARCHITECTURE
§19): auth/session · state + sync (`STATE_SECTIONS`, `mergeStates`, tombstones,
`state-sync.js`, `finance-sync.js` deep-merge) · global nav / `activeAppArea`
routing · the shared boot/render scaffolding in `app.js` · notifications/push ·
media playback (`playback-engine.js`, `playback-coordinator.js`) · the media hub
(`media-*.js`) · the settings-dialog framework · design tokens (`styles.css`).

**Naming trap:** the root `music-*.js` files + the `"media"` music tab are the
**streaming-music** domain. The `music/` **directory** is a *different* subsystem —
piano-practice / score-following (Cadence). Don't conflate them.
