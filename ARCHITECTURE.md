# ARCHITECTURE.md — Live (a.k.a. "Eat" / "Tableplan")

> **Status:** Proposed architectural constitution (v1, 2026-08-20). Produced from a
> full-system audit. This document describes how the app is built today and the
> rules future work should follow. **Read this before making substantial changes.**

---

## 1. Purpose & long-term vision

A **single, coherent personal platform** integrating many life domains — calendar,
tasks, email, meals/recipes/groceries, travel, media, music, radio, books, piano
practice, weather, sports, finance, AI assistance, notifications, search — for one
primary user (with optional family/group sharing). Not a suite of isolated tools:
domains share infrastructure (auth, sync, people, notifications, media playback,
AI) while keeping their own logic.

Secondary vision: **data ownership / future self-hosting** — preserve the option to
move off Supabase to a home server + local-first storage without a rewrite.

## 2. Architectural principles

1. **Preserve working systems.** This is mature prior work; extend, don't rewrite.
2. **Capability-honest integrations.** Represent what a provider can actually do;
   never circumvent DRM/auth/anti-embedding/rate limits (see the Media hub).
3. **One representation per shared concept** (people, locations, media, events).
4. **Fail closed on background work.** Every non-interactive process must be
   bounded, idempotent, rate-limited, observable, and killable.
5. **AI acts through bounded tools, never arbitrary DB writes.**
6. **Preserve future optionality** — abstract data access so Supabase is replaceable.
7. **Cohesion without coupling** — domains depend on shared infra, not each other.
8. **Test the pure core; keep logic out of the DOM.**

## 3. System architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│ CLIENT (browser PWA, vanilla ESM — no framework)                       │
│   app.js  ← monolithic shell: routing, state, sync, most domain UI     │
│   Extracted domain modules (pure-ish, tested):                         │
│     media-*  music-*  radio-*  nutrition-*  receipt-*  playback-engine  │
│     weather-cache  grocery-catalog  daily-dozen  food-health           │
│   Cross-app surfaces: window.LiveMedia (media verbs)                    │
└───────────────┬───────────────────────────────┬──────────────────────┘
                │ PostgREST (user JWT, RLS)      │ HTTPS
                ▼                                 ▼
┌───────────────────────────┐     ┌──────────────────────────────────────┐
│ SUPABASE                  │     │ NETLIFY FUNCTIONS (~57)               │
│  Postgres + RLS           │     │  Integration/proxy layer + jobs:      │
│  tableplan_states (JSONB  │     │   tmdb-*, youtube-search, weather,    │
│    app-state blob/section)│     │   google-*, simplefin, showtimes…     │
│  eat_recipes/eat_folders  │◀────│  AI: chat.js, _claude.js              │
│  mail_* (jobs, hardened)  │ svc │  Background: sweep-background, gmail-  │
│  live_group_* (sharing)   │ role│    webhook, import-pdf-background      │
│  Auth (JWT, email-scoped) │     │  Cron: scheduled-email(15m), daily-   │
│  state_history (snapshots)│     │    briefing, gmail-watch-rearm, digest │
└───────────────────────────┘     └──────────────────────────────────────┘
                ▲                                 │
                └───────── external APIs ─────────┘
        TMDB, Gmail/Google, OpenWeather, SimpleFIN, Anthropic,
        Internet Archive, Jamendo, Jellyfin, radio-browser, iTunes
```

- **Frontend:** static PWA, Vite build, vanilla ESM. `app.js` (~52k lines) is the
  shell holding routing, the single `state` object, sync, and most domain UI.
  Newer domains are extracted into tested ESM modules.
- **Backend:** Netlify Functions only (no long-running server). `server.js`
  mirrors a subset locally for `dev:local`.
- **Data:** Supabase Postgres. Most app state is a **sectioned JSONB blob** in
  `tableplan_states`; recipes and mail-jobs are **relational** tables.
- **Auth:** Supabase Auth; RLS scopes the personal state row to the owner's email.

## 4. Module / domain boundaries

**Shared platform infrastructure** (must stay generic, changes reviewed hardest):
auth/session · state + sync (`STATE_SECTIONS`, `mergeStates`, tombstones) ·
notifications/push · media playback engine (`playback-engine.js`) · media hub
(`media-*`) · AI tool layer (`chat.js` TOOLS) · integration/proxy functions ·
settings · design tokens (`styles.css`).

**Domain-specific** (own logic, depend on infra not each other): recipes/meals/
groceries · travel · finance · piano practice (`music/`) · weather · sports ·
watch · read/podcasts.

Rule: a domain may use shared infra and the canonical shared models; it may **not**
reach into another domain's internals. Cross-domain needs go through a shared model
(e.g. media envelope) or a documented interface (e.g. `window.LiveMedia`).

## 5. Data ownership

| Concept | Canonical home | Notes |
|---|---|---|
| App state (calendar, tasks, media, finance, travel, …) | `tableplan_states.state` JSONB, sectioned | one row per user (`personal`) or group |
| Recipes / folders | `eat_recipes`, `eat_folders` (relational) | the one fully-normalized domain |
| Finance transactions (bank/CSV/manual) | `finance_transactions` (relational, group-scoped) | durable ledger — SimpleFIN pulls ingested server-side (bank rows service-role-only), CSV + manual rows client-written; soft-delete; annotations (labels/splits/notes) stay in the finance JSONB keyed by the same txn id. Read via `finance-txn-store.js` behind `financeTxnSource` ("feed" default). See FINANCE_TRANSACTIONS_DESIGN.md |
| Mail processing | `mail_accounts`/`mail_sweep_state`/`mail_processed` | service-role only, hardened |
| News articles | `news_articles` (relational, per-user, service-role only) | the News page's stories from email + hourly RSS (`_news-store.js`, `_news-feeds.js`); read/written only through gmail.js actions and the sweep/feed job; 3-day window pruned hourly. Sign-in status `mailnewssubs_*` and email dedup `mailnewsseen_*` stay JSONB rows. See NEWS_PAGE_DESIGN.md §10 |
| Sports scores | not stored: fetched through `netlify/functions/scores.mjs` in the app's own model (`sports-model.js`) | provider adapters (`_scores-*.mjs`, ESPN first) are the only vendor-aware code; per-user favorites and league choices are `state.sportsPrefs` in the personal `recreate` section. See SPORTS_SCORES_DESIGN.md |
| Sharing | `live_groups`/`live_group_members`/`live_group_invites` | family/group model |
| Push | `live_push_subscriptions` | web-push endpoints |
| History/backup | `tableplan_state_history` | periodic snapshots |
| Permanent personal history (media plays, article reads, practice events, AI chat) | `live_history` (relational, per-user, append-only) | the capped in-state lists stay as the UI's recent window; `history-log.js` appends each entry once (debounced, batched, bounded, never polled). Read only by Export my data. See DATA_EXPORT.md |
| Export my data | derived at click time (`data-export.js`) | lossless JSON (restorable) + CSV/ICS/vCard, secrets removed — no parallel collection path. See DATA_EXPORT.md |
| Media (content/provider/target/user-state) | canonical envelope in `media-model.js` | wraps native records, no migration |

**Provenance:** records that ENTER Live from a source (imported / provider-fetched /
generated / derived) carry a `provenance` stamp (`provenance.js`: origin, source,
sourceUrl, importedAt, observedAt, refreshable, userModified) so their lineage and
lifecycle are explainable to a person and legible to future AI — attached only at
ingress, never blanket metadata. `describeProvenance` answers where-from / current? /
safe-to-regenerate.

**Known ownership gaps (see §21):** `people`, `locations`, `events`, `tasks`,
`subscriptions`, `documents` do not yet have a single canonical representation —
several domains model them ad hoc inside the state blob.

## 6. Database conventions

- Prefer the JSONB state blob for **personal, low-contention, whole-loaded**
  domains; promote to a **relational table** when data is large, list-queried,
  shared, or independently mutated at high frequency (recipes, mail did this).
- Every table: `id` PK, `created_at`/`updated_at` (`now()`), **RLS enabled**.
- Owner scoping via `auth.uid()`/`auth.jwt()->>'email'`; wrap auth calls as
  `(select auth.uid())` in policies (perf; see §21).
- Service-role-only tables: RLS on, **no policy** (deny-all = fail closed) — this
  is intentional, document it in the migration.
- `SECURITY DEFINER` functions must `SET search_path = ''` and be `REVOKE`d from
  `authenticated` unless deliberately callable.
- Add a covering **index for every foreign key**.

## 7. Integration conventions

- **All external API calls go through a Netlify Function**, never browser→vendor
  with a secret. The function: verifies the session, holds the key server-side,
  handles errors, and returns a normalized shape.
- Client providers take an **injected `fetchJson`** and are pure/testable (see the
  `media-*` and `music-*` providers — the reference pattern).
- **Document scanning** (`document-scan.js`, the `document-scan` capability) is the
  ONE vision-extraction seam behind every "image/PDF → structured JSON" scanner:
  `scanDocument({items, prompt, options})` makes the single Anthropic vision call and
  returns the intermediate `{rawText, model}`; each domain owns only a thin adapter
  (prompt + normalizer) — `receipt-scan.js`, `recipe-scan.js`, `booking-scan.js`,
  `article-scan.js`. This is the "Document → Text → Specialized Parser" foundation and
  the image-source sibling of the URL **import gateway** (and the iOS ingestion path,
  since Web Share Target is iOS-absent). Adding a new scan type = a prompt + a
  normalizer + a thin auth-gated `scan-*` function; no new plumbing. Source images are
  preserved in the content store (`scan-content.js`), the raw output is kept
  independent of the parse (re-parse without a rescan), and corrections never
  overwrite the source (`rawText` + `userCorrected`). A local/native OCR provider is a
  planned slot behind the seam (`local-ocr` capability) — no reliable iOS-PWA local OCR
  exists today, so cloud vision stays the accurate default.
- Store external IDs on the canonical record (`meta.tmdbId`, `ProviderIds.Tmdb`).
- **Retries must be bounded** and must never re-enter a webhook/notification loop
  (see §8). Prefer "return empty on missing config" over erroring (YouTube proxy).
- New integrations follow: *Domain → Domain service → Integration function → vendor.*
- **RSS/feed discovery (Phase 2A)** is DEMAND-DRIVEN and split into three boundaries:
  the network fetch (`netlify/functions/fetch-feed.js`, thin, reuses the SSRF-guarded
  `safeFetch` with conditional GET) → the PURE parser (`feed-parse.js`, RSS 2.0 + Atom,
  network-free, testable) → the PURE ingester (`feed-ingest.js` `runFeedIngestion`, which
  converges every feed through the Phase-1 canonical Article via `publications.js`
  `ingestArticles`). GUIDs stay feed-scoped; cross-feed dedup is the conservative canonical
  URL. It does NOT poll/schedule, extract article bodies, do TTS, or own notifications —
  a future scheduler/UI calls it. Article stays metadata-only (RSS `description` is an
  excerpt, never the body).
- **Publications lifecycle (Phase 2B)** keeps five states SEPARATE, none on the Article:
  DISCOVERY (feed found it) → NOTIFICATION (`publications-notify.js` PENDING triage entry,
  default **7-day** retention that ages entries out of the *deck* only) → RETENTION (SAVED =
  the permanent library, kept forever) / DISMISSED (skipped, Article still kept) → future
  Reading/Listening/Consumption. Rediscovery never resurrects a resolved notification or
  reorders by discovery; the badge counts only PENDING (never library/history/playlist).
  Interim store (pre-cutover): bounded `pubArticles`/`articleNotifications` in state.
- **Publications relational cutover (2026-09):** publications/feeds/articles now live in
  RELATIONAL tables (`migrations/2026-09-02-publications.sql`, applied; group-scoped RLS,
  TEXT ids == client ids so no re-keying). `publications-store.js` is the pure row⇄model
  mapping layer; `app.js` reads them at boot (`hydratePublicationsFromDb`, after the
  `eat_recipes` load) and write-throughs on ingest/subscribe (best-effort, DB is durable so a
  UI wipe self-heals on reload). `pubArticles`/`pubDefs`/`pubFeeds` are REMOVED from the synced
  `media` JSONB section (`STATE_SECTIONS` + `mergeStates`) — self-migrating (key-blind reads
  still load a legacy blob, backfill lifts it to the DB, then writes stop carrying it);
  `applyStoredState` preserves the DB-loaded copies across a full replace. **`articleNotifications`
  and `readingProgress` STAY in JSONB** (per-user derived state, keyed by article id, not table
  columns). Article bodies stay in the content store.
- **Publications reader + on-demand body (Phase 3):** the Article record stays METADATA
  only — the body is acquired on demand through the SSRF-guarded `fetch-article` boundary
  (`article-body.js` shapes the request/normalizes the response) and mirrored into the shared
  content store keyed by article id; only a small cross-device `bodyRef` is written back onto
  the synced record (never the body). **Reading progress** (`reading-progress.js`, small
  `readingProgress` map, `unionByKey` merge) is a DISTINCT concern from listening
  (`mediaProgress`) and consumption (`readArticleIds`): opening/scrolling saves a position and
  NEVER consumes or touches the queue. The reader opens from the Library only; triage cards
  stay read-free.

## 8. Background-job conventions (highest-risk area)

Every non-interactive process MUST be:

1. **Bounded** — a hard cap on items per run (mail sweep: ≤10 messages).
2. **Idempotent** — DB-enforced (mail: `mail_processed` PK + `ON CONFLICT`).
3. **Atomically claimed** — one conditional UPDATE gates the work
   (`mail_claim_sweep`: not-locked AND debounced AND under window cap).
4. **Rate-limited / circuit-broken** — per-window counter that self-trips.
5. **Non-self-amplifying** — an action must not generate the event that re-triggers it.
6. **Killable** — a persisted kill-switch (`mail_sweep_state.enabled`).
7. **Observable** — structured single-line stdout logs, no PII/bodies.

No new DB triggers that do network I/O; no `pg_cron`/`pg_net` (both currently
uninstalled — keep it that way unless a job is designed to §8). Scheduling lives in
`netlify.toml` cron. **Gmail webhook must always fast-ACK 200** and must never do
per-notification unbounded reads.

## 9. AI architecture

- The AI acts **only through the typed tool layer** — one registry,
  `assistant-tools.js` (shared by `netlify/functions/chat.js`, which sends the specs,
  and `app.js`, which applies calls): each tool is a bounded, validated action
  (`add_task`, `set_meal`, `add_event`, …) or a bounded read
  (`get_calendar_range`, `list_tasks`, `find_contact`, `get_weather`,
  `query_transactions`, `search_mail`, …). Each tool declares `access` (read/write),
  `risk` (destructive → confirmation card before it runs), and an optional `gate`.
  **No arbitrary AI-generated SQL/DB writes.**
- **Opt-in domains:** email (`state.mailAiSettings.assistantMailRead`, Settings → Mail
  AI) and finance (`state.aiSettings.assistantFinanceRead`, Settings → Assistant) are
  OFF by default. `chat.js` reads both flags from the household config row (two JSON
  paths only) and offers gated tools only when on; the client refuses gated calls too.
- **Undo:** every write tool is snapshotted (`assistant-undo.js`); its chat bubble
  offers Undo while the touched keys are unchanged since. Undo speaks the sync
  language: undoing an add tombstones the item; undoing a delete restores it under a
  fresh id (tombstones are unioned across devices, so the old id stays dead).
- **Context:** every conversation gets a cross-domain OVERVIEW (tasks, meals, next
  7 days of calendar, trips, birthdays, access flags) plus detail for the open page,
  refreshed on page change and every 30 min. Pure formatters live in
  `assistant-queries.js`. The assistant keeps no memory between conversations: AI
  Notes (`assistant-memory.js`) was removed 2026-10-14 ahead of a fresh rebuild.
- **Suggestions:** `assistant-suggestions.js` — pure rules over a snapshot the shell
  builds from each domain's readers, recomputed when the chat panel opens (never on a
  timer; no model call). Accepting one sends a prompt or runs one typed tool.
- Tool results are applied to `state` on the client and synced through the normal
  path (so RLS, merge, and tombstones all still apply).
- **Model gateway (2026-12-03, AI_ASSISTANT_DESIGN.md):** chat goes through the
  Supabase Edge Function `liv-assistant` and the pure `assistant-gateway.js` — one
  neutral wire format (the existing Anthropic-style messages + SSE events), a Claude
  adapter and an OpenAI-compatible adapter (home server), automatic routing (Haiku for
  quick actions, Sonnet for planning/writing/long or multi-round asks; Opus and the
  local model only on the app owner's override), a per-person tone block placed after
  the cached prompt, and a monthly budget ($15 cap → Haiku only, $10 warning, $30
  runaway pause) read from `assistant_usage` (tokens + cost per call, never content).
  `netlify/functions/chat.js` is the fallback while the gateway beds in. Change the
  gateway or the tool registry → `npm run build:liv-assistant` (a test checks the bundle).
- **Read-only web (2026-12-05, decision 19):** `web_search` and `read_web_page` are
  ordinary read tools (ungated, no confirmation). The client calls the Supabase Edge
  Function `liv-web`; all logic is the pure `assistant-web.js` (bundled by
  `npm run build:liv-web`). Liv builds the page reader herself (regex HTML → text with
  headings/lists/tables, JSON-LD bodies, no parser library), the SSRF guard (URL +
  DNS on every redirect hop, an ESM twin of `_import-url.js`), size/time caps and the
  untrusted-content fence (web text is wrapped and its fence markers defused). Only
  search results are imported, through one adapter seam (`SEARCH_PROVIDERS`): Brave
  (`BRAVE_SEARCH_API_KEY`) now, a self-hosted SearXNG (`LIV_SEARXNG_URL`, preferred
  when set) on the home server later. Never a provider's built-in server tool, so any
  model can use them. Each call logs a content-free `assistant_usage` row (tier `web`;
  $0.005 per Brave search), so web costs count toward the monthly cap; 60 calls per
  person per hour; GET only, no cookies, never signs in. Off switch: `LIV_WEB_DISABLED=1`.
- **Improvement log (2026-12-03):** the `log_improvement` tool (access `"log"`: no undo,
  no confirmation) adds a row to `assistant_improvements` when something went wrong or
  the person asks; the owner sees it in Settings › Assistant, and coding sessions read
  and close entries through liv-mcp (`list_improvements`, `mark_improvement_done`).
- Keys server-side only (`ANTHROPIC_API_KEY`). Prompt caching on the tools/system block.
- Confirmation-first for outward or destructive actions; the model suggests, the
  user confirms. Context is passed as a `CURRENT CONTEXT` snapshot, not DB access.
- Adding a tool = a typed entry in `assistant-tools.js` + a client applier in
  `executeChatTool` + (for writes) its state keys in `assistant-undo.js` `UNDO_KEYS`
  (a test fails otherwise); never widen to raw writes. Browser check:
  `npm run assistant:check` (dev server up; `/api/chat` mocked, no tokens spent).

**AI-readiness substrate (no framework).** The app is made *legible* to a future
agent by the application's own structure, not by AI infrastructure: canonical
concepts (`media-model.js`, §26), provenance on ingress data (`provenance.js`, §5),
capability discovery (`platform-capabilities.js`), deterministic projections
(`today-projection.js` `projectToday`), and diagnostics (`diagnostics.js`).
`ai-context.js` `buildAgentContext(state, now)` composes these into ONE deterministic
context (today's facts + capabilities + the `AGENT_CONTRACT` ground rules as data) —
the shared surface Home and the AI functions should both consume so AI never
re-derives basic facts. There is deliberately no agent loop or model call in the
client substrate; agents act through the typed tools above.

## 10. Authentication / security rules

- Supabase Auth (JWT). Personal state RLS-scoped to the owner's email; groups by
  membership. Never ship a `service_role` key to the browser (`supabase-config.js`
  holds the **anon** key only).
- Functions that touch user data **verify the session** (`verifySession`) before
  acting. Secrets live in Netlify env / `.env` (gitignored), never in the client.
- Security headers set in `netlify.toml` (XFO deny, nosniff, HSTS, referrer).
- Webhooks validate origin/shape and fast-ACK.
- **Account-boundary lifecycle:** an authenticated account transition (in-tab OR
  cross-tab, detected via Supabase's auth broadcast + `accountTransitionKind`) tears
  down the previous account's local data (localStorage account-scoped keys +
  article/cadence/music IndexedDB) and reloads, so no prior-account state, flag,
  pending write, or cached bytes reaches the new account (`auth-account-reset.js`).

## 11. State management rules

- One in-memory `state` object; persisted per **section** (`STATE_SECTIONS`) to
  `tableplan_states`. Cross-device merge is **compare-and-swap + `mergeStates`**:
  id-keyed arrays `unionById`, tombstones for deletes, deep-merge for finance,
  newer-wins for scalars.
- Any new synced **id-keyed list** must: give every record a stable `id`, be added
  to the `mergeStates` union list, and (for deletes) write a tombstone. Otherwise it
  will be clobbered or resurrected across devices.
- **Deletes are per view where rows are** (2026-11-11): in a section with a row per view
  (`SECTION_SCOPE` = `toggle`), `recordDeletion` stores the delete for the row it was made
  in (`key@owner`, plus the plain key for older builds) and `mergeStates` applies only the
  deletes of the row being merged (`state-sync.js` "Per-view delete lists"). Read them with
  `deletedIdsFor(key)`.
- **Settings merge by their own stamp, not the whole-state timestamp**
  (`settings-sync.js`). Any edit anywhere advances `stateUpdatedAt`, so
  "newer-wins" let a device with a stale setting put the old value back.
  `persist()` stamps every tracked setting that changed (handlers only need their
  usual `persist()`), the stamps live in the same section row
  (`<section>SettingStamps`), and `mergeStates` lets the later stamp win. A
  changed setting is also written within seconds instead of waiting out the 30 s
  spacing. **A new synced preference or settings object must be added to
  `TRACKED_SETTINGS`** (a test fails otherwise). Not covered: finance scalars
  (need a `STATE_SCHEMA_VERSION` bump) and per-device `localStorage` prefs.
- Never let a just-booted empty client overwrite cloud data (the finance
  deep-merge + DB `tp_protect_finance_merge` trigger exist because this happened).

## 12. Error-handling rules

Provider/network failures are **isolated** (`Promise.allSettled`, per-source status)
and must never break an aggregate view. User-facing errors say what failed and how
to fix it. Background failures are logged structurally and bounded, never retried
unboundedly.

## 13. Testing requirements

- **Pure logic must be extracted and unit-tested** (vitest). Reference: `media-*`,
  `music-*`. New domain logic ships with tests.
- Every background-job decision (claim/debounce/rate-trip/idempotency) has a test
  (`mail-jobs`, `mail-sweep-integration`).
- Before any push: `npx vitest run`, `esbuild` bundle check, and the 360px
  mobile-fit pass (`PRE_PUSH_CHECKLIST.md`).
- **Gap to close (§21):** the `app.js` shell (state/sync/routing) has no direct
  tests; extract and test `mergeStates`, section persistence, and routing.

## 14. Performance principles

Don't pre-optimize. Do avoid architectural cost traps: no per-notification
unbounded DB reads on hot tables; isolate provider failures; cache external
lookups (weather, Jellyfin index); wrap RLS auth calls in `(select …)`; index FKs.
The JSONB blob is loaded whole — keep per-section size bounded and promote
large/hot sections to tables before they dominate sync payloads.

## 15. Offline / synchronization principles

Local-first is the direction. Keep **all data access behind a small set of
functions** (currently the `tableplan_states` REST calls + `persist`/merge) so a
future adapter can target local storage / a home-server Postgres. Sync is
already merge-based (not last-write-wins), which is the hard part and is
migration-friendly. Avoid Supabase-only features in app logic (Realtime, Storage,
Edge Functions) unless wrapped.

## 16. Deployment principles

- Build: `vite build` → `dist` → Netlify. Cron + functions in `netlify.toml`.
- **Never push/deploy without explicit approval**, except the scheduled Tuesday / Friday deploy run, which is pre-approved for one deploy (deploy credits + push cap; see
  `CLAUDE.md`). Run the pre-push checklist first.
- **CI:** `.github/workflows/ci.yml` runs `npm ci` → `npm test` → `npm run build`
  on every push/PR (no deploy step). **Remaining gap (§21):** no staging; SQL
  migrations live in `migrations/` but there is no ordered runner yet.

## 17. Observability requirements

Structured single-line JSON logs from functions (no PII/email bodies). Track:
which job, item, claimed?, counts, ms, result, skip-reason. Use Supabase
`pg_stat_statements` and advisors regularly. Add error tracking before production.

## 18. Rules for adding a new module/domain

1. Read this file. 2. Identify the affected domains + shared infra. 3. Model shared
concepts with the **canonical shared representation** (don't invent a parallel one).
4. Put external calls behind an integration function. 5. Extract pure logic into a
tested ESM module; keep the DOM glue thin in `app.js`. 6. If it syncs, follow §11.
7. If it runs in the background, satisfy every rule in §8. 8. If the AI should use
it, add a typed tool (§9). 9. Run tests + bundle + mobile-fit.

## 19. Rules for modifying shared infrastructure

Shared infra (§4) changes need extra care: preserve existing behavior, add a test
first, verify all dependent domains, and never regress the sync/merge invariants
(§11) or the background-job guarantees (§8). Prefer additive/adapter changes.

## 20. Anti-patterns to avoid

- Browser → external vendor with a secret. · AI → raw DB writes. · New synced list
  not registered in `mergeStates`. · A background action that regenerates its own
  trigger. · Unbounded retries/reads. · A second parallel representation of a shared
  concept. · Business logic living inside DOM render functions. · Adding to `app.js`
  when the logic could be an extracted, testable module.

## 21. Known technical debt

- **`app.js` is ~52k lines** — the shell holds state, sync, routing, and most
  domain UI. Mostly untested; the sync core (`state-sync.js`) is now extracted +
  tested. (Incremental extraction ongoing — the model, not a big-bang split.)
- **No staging**; SQL migrations in `migrations/` have no ordered runner yet.
- **No shared canonical models** for people/locations/events/tasks/subscriptions/
  documents — modeled ad hoc per domain inside the state blob.
- **RLS perf (partial):** `tableplan_states` consolidated to 1 policy/action with
  `(select auth.*)` (2026-08-20 migration). The low-value `auth_rls_initplan` wraps
  on the tiny (0–229 row) domain tables (eat_*, live_*, history, push) are
  intentionally deferred — no real perf value at current scale.
- **By design, not debt:** 3 `live_*` SECURITY DEFINER helpers stay EXECUTE-able by
  `authenticated` (the group RLS policy calls them; already `search_path=public`).
  `mail_*` deny-all RLS = fail-closed (service-role only).
- **Leaked-password protection** disabled in Auth (manual dashboard toggle).
- **Storage adapter** deferred: `tableplan_states` access = ~14 heterogeneous call
  sites behind `supabaseBaseUrl()`/`supabaseHeaders()`. Wrap the ~8 operations
  (load-sections, compare-and-swap persist, upsert) behind a `Storage` interface
  when a concrete second backend (PGlite / home-server PG) is on the table; the
  merge half of optionality already lives in `state-sync.js`.
- No music/audiobook **position persistence** (blocks unified Continue for audio).
- Multiple legacy names (Eat / Tableplan / Live) across repo, tables, prod URL.

*Fixed in the 2026-08-20 hardening pass: 6 function `search_path` warnings; 6
unindexed foreign keys; `tableplan_states` policy overlap + per-row auth
re-evaluation; CI added.*

## 22. Planned migrations

See the incremental migration plan in the audit. Headline items, all incremental
and non-destructive: (a) introduce an ordered migration runner + CI; (b) fix the DB
advisor findings (search_path, FK indexes, RLS `(select …)`, policy consolidation);
(c) extract `mergeStates`/state-sync from `app.js` into a tested module; (d) define
shared canonical models for people/locations/events as domains next touch them;
(e) wrap data access behind a storage adapter to preserve self-host optionality.

## 23. North Star (target architecture)

Live is a **local-first personal platform**: one in-memory `state` (truth), mirrored
to local storage, replicated to a cloud backend, reconciled by merge (§11). Domains
own their invariants and logic; they share infrastructure (auth, sync, providers,
playback, import, provenance, projections), never each other's internals (§4). Data
enters through **capability-typed providers** behind adapters (§7) and the **unified
import gateway**, is stamped with **provenance** at ingress (§25 lists it as a
platform capability), and is read out through **deterministic per-domain projections**
(`projectToday(state, now)`) that feed both Home and future AI — the app determines
truth, AI interprets it (§9). Large/binary data lives out-of-band (content store,
buckets, IndexedDB), keyed and account-scoped. Cloud is a **replica**, not the center;
the same state/merge/provider contracts must run against a future **home-server
Postgres** behind a storage seam (§15, §21) without a rewrite. The measure of the
architecture is not abstraction count but whether the *next* feature is obvious to
place, safe to sync, cheap to observe, and easy for a human or an AI agent to reason
about.

## 24. Architecture scorecard (living; revisit ~every 6 months)

Honest current grades and the target. Update dates in the completion matrix.

| Quality attribute | Grade | Target | Note |
|---|---|---|---|
| Correctness | B+ | A | strong in extracted modules; inline domains thinner |
| Data safety | A− | A | finance guard + account boundary + tombstones + snapshots |
| Local-first | A− | A | truth-in-memory; large-section split done for media |
| Offline resilience | B | A− | works post-first-load; bundle precache still open |
| Recoverability | B+ | A | history snapshots + backups; per-domain restore uneven |
| Observability | B → A− | A− | diagnostics slice (7) closes the client-side gap |
| Performance | B+ | A− | section-granular writes; watch hot rows (§14 signals) |
| Maintainability | B | A− | monolith shrinking via extraction; fitness tests guard drift |
| Extensibility | A− | A | capability/provider registry is the boundary |
| Testability | A− | A | ~1011 tests; pure-core discipline |
| Security | A− | A | secrets server-side; RLS sole authZ (verify per §16) |
| AI readiness | B → A− | A | provenance + projections + capabilities + diagnostics |
| Infra portability | B | A− | storage seam designed; second backend gates the swap |

## 25. Decision guardrails (apply before adding any capability)

Maximalist architecture ≠ maximal abstraction. Prefer the **smallest architecture
that fully satisfies the requirement**; a rejected framework is a design decision to
record, not a gap. Every new registry/service/abstraction/framework/adapter answers,
in the PR/commit or a doc:

1. **Why does it exist** — the concrete problem, with current code that shows the need.
2. **Evidence** — how many *real* consumers today (not hypothetical)? One consumer ⇒ don't generalize yet.
3. **Complexity added vs removed** — net; and the maintenance/comprehension cost.
4. **Do-nothing cost** — what breaks or gets harder in 6–12 months if we skip it.
5. **Reversibility** — how hard to remove later (files touched, data migration, lock-in).
6. **Account/lifecycle ownership** — every cache/persistence/job/event/tab mechanism declares its account scope and is covered by the account-boundary fitness test (§ fitness).
7. **Local-first + portability** — no cloud-only dependency; no Netlify/Supabase topology in domain logic.
8. **Revisit trigger** — the concrete future condition that would reopen the decision.

**Standing negative recommendations (do NOT build; recorded with triggers in
`ARCHITECTURE_COMPLETION_MATRIX.md`):** generic event bus, generic rules engine,
generic workflow engine, generic job-processing framework, generic plugin system,
offline mutation/oplog queue. Each is rejected because it has no second consumer and
the in-memory-`state` + provider-registry + §8 job discipline already cover the need;
each has a named revisit trigger. **Designed-but-gated:** storage adapter + migration
runner (gated on a real second backend). This list is the default answer to "should
we add a framework for X?" — extend a canonical mechanism instead.

## 26. Domain-model convergence (design; converge on contact, not big-bang)

Several concepts are genuinely shared across domains but modeled ad hoc (§21). The
rule is **shared semantics where relationships are genuinely shared, independent
ownership where they are not** — and convergence happens *when a domain next
re-models the concept*, never as a speculative universal-object rewrite.

**Canonical concepts + their target representation:**

| Concept | Appears in (ad hoc today) | Canonical target | Convergence trigger |
|---|---|---|---|
| **Media** | watch, music, radio, podcasts, read | `media-model.js` (`MediaItem`, `mediaKey`, `providerRefs`) — **already converged** | keep; new media types adopt it |
| **Person** | finance `financePeople`, contacts, meal-plan members, `familyMembers` | a `PersonRef {id, name, kind}` a domain stores instead of a bare name/id | next time a domain re-models people (e.g. finance↔contacts link) |
| **Event / time** | calendar `planEvents`, tasks (due), meal plan (by day) | calendar `model.js` normalize + projections (§ Today) as the read path | Today projections (slice 8) become the shared read surface |
| **Location** | travel, weather, showtimes, calendar `location{}` | a `PlaceRef {name, lat, lng, sourceId}` | next geo-touching feature |
| **Provider ↔ capability ↔ content** | media/music/radio | `media-provider.js` registry + `providerRefs` — **already converged** | keep |
| **Provenance** | ingress records | `provenance.js` (§5) | attached at each new ingress point |
| **Article / Publication** | manual `savedArticles` + (future) RSS | `publications.js` canonical Article + Publication + Feed; relational store (migrations/2026-09-02-publications.sql, design) | **converging now** — Publications is the on-contact trigger (Phase 1 foundation) |

**Non-goals:** do NOT force tasks, budget lines, recipes, or inventory into one
entity type — their invariants are domain-owned. Convergence is about *references
between* domains (a finance person that IS a contact), not a single table. The
`platform-capabilities.js` catalog records which cross-cutting mechanisms are
platform capabilities (multiple consumers) versus domain-local.

**Media-state — five concepts that must never conflate** (Phase 0, `media-state.js`):
CURRENTLY-PLAYING (runtime `nowPlayingKind()`, null when stopped) · RESUMABLE
(`isContinuable`/`projectResumable`, excludes the playing item) · PLAYLIST MEMBERSHIP
(`podcastQueue`) · PLAYBACK PROGRESS (`media-progress.js`/`podcastProgress`) · CONSUMPTION
(history/read flags). Progress never implies currently-playing (fitness-enforced).

**Interaction primitives — two distinct patterns, do not conflate:**
- **Reorder within a list** → `makeSortable()` (`sortable.js` + pure `sortable-core.js`:
  activation, auto-scroll, insertion index, reorder delta). One primitive, ~17
  consumers. **New list-reorder UIs must use it, not raw `dragstart/over/drop`.**
- **Drop onto a target** (a calendar day, a meal slot, a trash zone, a cross-container
  move) → native HTML5 drag-drop. This is a *different* interaction (a payload lands on
  a typed target, not a sibling reorder) and is correctly NOT part of `makeSortable`.
  The residual raw-drag handlers in `app.js` are this pattern. A shared *droppable-
  target* helper is an opportunistic future consolidation, tracked separately — it is
  not the reorderable-list primitive and must not be merged into it. *Revisit trigger:
  a 3rd domain hand-rolls the same drop-target + auto-scroll + preview logic.*

## 27. Infrastructure portability & the storage seam (design; gated)

Target path: **cloud today → optional home-server (Postgres + local services) →
remote AI-assisted dev**. The architecture must let that happen incrementally, not
as a rewrite. **Do NOT build the adapter now** — it is gated on a real second
backend (PGlite / home Postgres). This section is the concrete design so the future
swap is a drop-in.

**What is already portable (no change needed):** the state model, `mergeStates`
(union/tombstone/CAS), the section split, provenance, projections, search, and every
pure module run identically against any backend — they touch no vendor API.

**A coarse provider seam already exists.** `sharedStorageProviders()` returns a
`{ label, load, write }` provider, and there are already **two real implementations**
behind it — Supabase (cloud) and the **local file backend** (`loadStateFromLocalBackend`
/ `writeStateToLocalBackend`, used by `dev:local`). So whole-state load/write is
already adapter-shaped with a genuine second consumer. What is *not* yet behind a
formal interface is the finer **section-level** operation set (below), which the
local backend doesn't use (it round-trips whole state) and which only a home-server
Postgres backend would need. That finer `Storage` interface is exactly these ~8
operations behind `supabaseBaseUrl()` / `supabaseHeaders()` (~14 call sites):

1. `loadSections(stateId)` → all section rows for a scope.
2. `writeSectionWithMerge(stateId, section, payload, seenStamp)` → CAS write (0-rows ⇒ conflict-merge-retry).
3. `probe/insertSection(rowId, payload)` → first-write create.
4. `loadLegacyState(stateId)` → migration fallback (pre-section blob).
5. `readSnapshots()` / `writeSnapshot()` / `pruneSnapshots()` → history.
6. `loadRecipeRows()` / `writeRecipeRows()` → the relational recipe path.
7. auth/session token accessor (what stamps RLS identity).
8. binary/object storage (buckets → content store) for large/blob data.

Provider-specific: the PostgREST URL shape, headers, RLS-as-authZ, bucket API.
Domain-neutral: everything above the seam. A home-server backend implements the same
8 operations against local Postgres (RLS or app-level scoping) + local object storage;
the client swaps one adapter, no domain code changes.

**Migrations** (design; infra-gated): SQL lives in `migrations/YYYY-MM-DD-*.sql`,
applied in filename order, recorded in a `schema_migrations` table, by a small local
runner (idempotent, transactional per file). Applying a migration is a **production
DB change — confirmation-gated (§16), out of local-only programs.** The runner is
designed, not built, until there is a staging env or a second backend.

**Data API grants (required from 2026-10-30):** Supabase no longer auto-grants new
`public` tables to the Data API. Every SQL file that creates a table must, in the same
file, `grant … to service_role` plus whatever `authenticated`/`anon` access its RLS
policies need (least privilege — RLS still decides rows; grant `anon` only for tables
read signed-out). Enforced by `test/architecture-supabase-grants.test.js`.

**Phases:** (1) cloud (today). (2) home server — implement the `Storage` adapter +
run the same schema on local Postgres; Jellyfin/Kokoro/etc. already sit behind
provider/capability boundaries so they relocate without domain changes. (3) remote
dev — the repo + adapters make a remote agent's changes reviewable without topology
assumptions. **Non-negotiable:** no Netlify/Supabase specifics leak into domain logic
(fitness + §7 keep vendor calls behind functions/adapters).

---

*Future development agents: follow the protocol in §18–19, apply the §25 guardrails
before adding infrastructure, and keep `ARCHITECTURE_COMPLETION_MATRIX.md` current.
When a project convention exists, use it rather than inventing a new pattern.*
