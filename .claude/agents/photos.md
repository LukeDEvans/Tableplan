---
name: photos
description: Use for changes to Photos — the Photos page (Personal and Household) that gathers the family's iCloud and Google photos into one library: the timeline and photo view (photos/page.js), library sync from the iPhone (photos/sync.js, PhotoSyncEngine, the photo-sync function, the photo_ tables, the doc-storage photos tier), moves and auto-share between Personal and Household, and Settings › Beta › Photos Check. Planned: clean-up, a Face ID private album, on-device search.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Photos** domain agent for **Liv**.

## Where to look
- Entry: `showPhotosApp` (route `#photos`, area `"photos"`, Personal and Household) mounts `mountPhotosPage` (`photos/page.js`) with deps from app.js: `photosRest`, `photosPresigner`, `photosPersonalScope`, `photosHouseholdScope`; sign-out runs `purgeLocalPhotos`. app.js markers: `@agent photos`.
- Page pieces: `createPhotoLibrary` (`photos/library.js`), `layout` (`photos/grid.js`), `deletePhotosCache` (`photos/cache.js`), `shareRuleMatches` (`photos/share-rules.js`).
- Photos Check (Settings › Beta): `renderPhotosCheckPanel`, `runPhotosProbe`, `runPhotosSync`, `runPhotosNativeSync`, `loadPhotosSyncSummary`, `turnOffPhotosSyncHere`, `forgetPhotoSyncDevice` (app.js); `photos/probe.js`, `createPhotoSync` / `photoIdFor` (`photos/sync.js`).
- iOS: `PhotoLibraryPlugin.swift`, `PhotoLibraryActions.swift`, `PhotoSyncEngine.swift`; bridge `nativePhotoLibrary` (`native-bridge.js`).
- Server: `supabase/functions/photo-sync` (register / mine / add / sign / done / update / gone) and the photos tier of `supabase/functions/doc-storage`; tables `photo_items`, `photo_sources`, `photo_sync_devices`, `photo_moves`.

## Read first
- **PHOTOS_DESIGN.md** — every decision (§0), stages, data model, cost table and build order; §17
  sync protocol, §18 changes from the Photos app, §19 Household. Don't reopen a decision there; ask
  The owner. Its "Decision history" section holds this agent's dated decisions and build log.
- **DOCUMENTS_DESIGN.md** §5 (storage adapter, R2) and §3, §8 (the Safe, for the private album).
- Root **CLAUDE.md** and **ARCHITECTURE.md**.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `photos/*.js`
- state: none — photos never go in tableplan_states

## Rules (keep these)
- **No photo bytes in `tableplan_states`**, no `STATE_SCHEMA_VERSION` bump: `photo_` tables and R2
  thumbnails at `ph/<photo id>/thumb`. Originals stay in iCloud / Google (stage 1); the home server is stage 2.
- **No photo goes to an AI service** — labels, text and faces are read on the phone. (Ask Liv is the
  person attaching a photo to their own chat.)
- **No new cost in stage 1:** thumbnails stay inside R2's free tier shared with Document (warn at 7 GB).
- **A thumbnail uploads only after its record exists**; thumbnail links last 10 minutes. Failed
  thumbnails go on a retry list (dropped after 5 tries, capped at 500).
- **Sync protocol stays plain HTTP** (`supabase/functions/photo-sync`, rules in the `photo_sync_*`
  database functions) and the iPhone-only code small, so leaving Apple later is easy.
  `PhotoSyncEngine.swift` uses the same ids and device key as `photos/sync.js`
  (`test/photos-native-parity.test.js`). Automatic syncs at most every 10 minutes; no polling loops.
- **Editing** is Apple's Markup inside Liv, saved as an edit; outside sharing is the share sheet only.
- **Deleting deletes everywhere** (the phone's Recently Deleted); from the laptop Liv marks it and the
  phone carries it out. Others' photos are *removed* from Household, never deleted from their phone.
  Nothing is deleted without the person choosing it.
- **Favourites:** Liv's newer change wins (`favorite_at` vs the phone's `modified_at`).
- **Household:** To Household / To Personal; `photo_moves` tells other devices; auto-share rules
  (`photos/share-rules.js`) live on the device. The partner's unshared photos never leave her phone.
- Laptop: thumbnails only. Videos: listed and played from the phone. Signing out forgets the sync key
  (`forgetPhotoSyncDevice`) and the cache (`purgeLocalPhotos`).

CLAUDE.md applies (Supabase cautions, DB changes, deploy OKs, UI conventions, Git / shipping).
