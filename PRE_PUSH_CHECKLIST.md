# Pre-push checklist

Run through this every time before deploying. A production deploy happens only when a
commit on `main` has `[deploy]` in its message; plain merges to `main` don't deploy
(scripts/netlify-ignore.sh). Claude: do this pass whenever the owner says he's about to
deploy, and report anything that fails.

## 1. Mobile horizontal fit (the recurring one)
On a ~360px-wide viewport (iPhone), **no page may scroll sideways.** A global
guard (`body { overflow-x: hidden }`) hides accidental bleed, but that only
*masks* a too-wide element — check each page actually *lays out* within the
screen, nothing important clipped at the right edge:

- [ ] **Home**, **Meal Plan**, **Shop**, **To-Do**, **Exercise**, **Watch**,
      **Media**, **Mail**, **Finance**, **Stock/Inventory**, **Recreate**,
      **Calendar**, **Explore**, **Health** — open each, confirm no right-edge
      clipping and no horizontal scrollbar on the page body.
- [ ] Long titles/labels ellipsize or wrap — they don't push the panel wide.
      (Watch for grid blowouts: a `grid` track with no `minmax(0, …)`/`min-width:0`
      sizes to its widest child. Use `minmax(0, 1fr)` or `minmax(min(Npx,100%),1fr)`.)
- [ ] Toolbar / header rows (day tabs + notification bell + action buttons) fit;
      the flexible part has `min-width: 0`, fixed buttons are `flex: 0 0 auto`.
- [ ] Intended horizontal-scroll strips (meal-day carousel, day tabs) still
      swipe and snap.

## 2. Data safety
- [ ] No finance data written to localStorage (Supabase-only).
- [ ] New state keys: added to `STATE_SECTIONS`, `defaultState`, the normalizer,
      and (if id-keyed) `mergeStates`. Bump `STATE_SCHEMA_VERSION` if finance keys changed.

## 3. Sanity
- [ ] `node --input-type=module --check < app.js` passes; `<dialog>` tags balanced in index.html.
- [ ] Every new Mail AI feature has a Settings → Mail AI toggle and a server-side flag check.
- [ ] Service worker `CACHE` bumped if shipping client changes that must invalidate cache.

## 4. Deploy hygiene
- [ ] Confirm with the owner before deploying (deploy credit).
- [ ] Read every file in [`undeployed/`](undeployed/) (see [UNDEPLOYED.md](UNDEPLOYED.md)):
      everything listed ships with this deploy. After the deploy, move each entry's
      post-deploy steps into [POST_DEPLOY_CHECKS.md](POST_DEPLOY_CHECKS.md) (under a heading
      for this deploy), do the ones you can, then delete the `undeployed/` files.
- [ ] **Every migration is on the live database first** (owner, 2026-11-16: "ensure everything
      … is migrated before using the deploy"). Check what each file in `migrations/` and the
      root `supabase-*.sql` creates (tables, columns, functions, policies, indexes, triggers)
      against the live schema with read-only queries — the migration history alone isn't
      enough, since some files were run by hand under other names. Objects a later migration
      dropped or renamed on purpose are fine; anything else missing gets applied (additive
      parts through `execute_sql`, recorded in `schema_migrations`) before the deploy. Also
      check each `supabase/functions/*` matches what's deployed. Last full check: 2026-12-29 (news-articles-paper-dow-jones and liv-memory-layers live and recorded; every Supabase function run since 12-14 succeeded; every Netlify function bundled with Netlify's own tool and loaded). Before that, 2026-12-14 (the 12-13/12-14 files — news reads, Call Test removal, msg photos, photos household, calls — live and recorded; Supabase functions redeployed "all" from main after two runs failed at CLI setup). Before that, 2026-12-13 (the six 12-11/12-12 files — weather alerts, storage own-folder, msg-can-see, assistant Liv KEMs, doc usage versions, msg PQ prekeys — live and recorded; every Supabase function deploy since 12-11 succeeded). Before that, 2026-12-11 (documents-pq, browser-sync, browser-shared, weather-alerts: tables with RLS + MFA, functions, cron live and recorded; Supabase function deploys since 12-08 all succeeded). Before that, 2026-12-08 (the 13 assistant tables, 3 columns and 13 functions from the 12-05/12-06 migrations live; every function deploy since 12-06 succeeded and none changed after). Before that, 2026-12-06 (all 31 files since 11-16 recorded and their tables live with the MFA policy; every function redeployed from main). Previous: 2026-11-16
      (everything present after applying `photos` and the never-applied
      `supabase-nutrition-estimates.sql`).
- [ ] Deploy = a commit on `main` whose message contains `[deploy]` (e.g. merge a PR
      titled "… [deploy]").
- [ ] After deploy: any pending post-deploy reminders (finance version-stamp +
      category rebuild, Chase Gmail filter).
