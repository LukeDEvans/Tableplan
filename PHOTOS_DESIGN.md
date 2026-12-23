# Photos — outline

Status: **OUTLINE, ALL OPEN QUESTIONS ANSWERED** (decisions from the owner, 2026-11-15). **Step 1 (count) built and run on the owner's phone (§14); step 2 (tables, thumbnails, first sync into Personal) built (§15, §16); background sync built (§17); step 3, the page, built (§18); step 4, Household, built (§19).** Items marked *check* need confirming before their step is designed in detail.

Goal: a **Photos** page that gathers the family's photos from iCloud Photos and Google Photos into one library inside Liv, shared in Household and private in Personal, searchable by an assistant later. It should also **encourage cleaning up**: finding and removing duplicates, old screenshots and other clutter. It starts as a layer over Apple and Google and takes over the originals when the home server arrives.

---

## 0. Decisions (owner, 2026-11-15)

| # | Question | Decision |
|---|---|---|
| 1 | Where originals live | **Staged.** Stage 1: Liv holds thumbnails, details and search; originals stay in iCloud / Google. Stage 2: originals move to the home server. |
| 2 | Where photos are today | **iCloud Photos and Google Photos.** Google Photos is an **old library**: nothing new is backed up there, so one import covers it. |
| 3 | Sharing | **A shared Household library plus a private Personal library**, like Document. |
| 4 | Privacy | **Everyday protection** (sign-in and row security) for the library, plus a **Face ID encrypted private album**. |
| 5 | Where a camera roll lands | **Personal, then share.** The owner's roll goes to Personal and he moves or auto-shares into Household. The partner picks albums or a start date to share, so her whole roll isn't shared. |
| 6 | Full size on the laptop (stage 1) | **Thumbnails only.** The laptop is for browsing and organizing; full size is on the phone until the home server. |
| 7 | Videos | **In the first version**: listed with a thumbnail and length, played from the phone that has them. Nothing extra stored. |
| 8 | Screenshots and clutter | **Shown with everything**, not hidden. The page should help clean them up (§8). |
| 9 | Editing | **Hand off to Apple's editor**; the edited photo syncs back. |
| 10 | Sharing outside the household | **Share sheet only** for now. |
| 11 | Deleting | **Delete everywhere.** Deleting in Liv also deletes from the iPhone and iCloud (iOS confirms; Apple keeps it 30 days in Recently Deleted). |

---

## 1. The two stages

**Stage 1 (now, no new cost)**
- Liv keeps a **record of every photo and video** (date, place, size, labels, people, which source has the original) and a **small thumbnail**.
- The timeline, albums, people, places, search and clean-up all work from those.
- Opening a photo full size, playing a video and editing happen on the **phone**, from its own library. The **laptop** shows thumbnails only (decision 6).
- iCloud keeps doing the storing and backing up.

**Stage 2 (home server)**
- Phones upload **originals** to the home server through the same storage adapter Document uses (DOCUMENTS_DESIGN §5.3).
- Once everything is verified there (count, sizes, hashes) and backed up off-site, iCloud Photos and Google Photos can be turned off.
- The laptop gains full size and video. Nothing else in the page changes; a photo's record just gains a second place its original can be read from.

---

## 2. Sources

| Source | How | Notes |
|---|---|---|
| **iPhone library** (the owner's and the partner's phones) | A new native plugin on Apple's PhotoKit: lists the library, reads details, makes thumbnails, watches for new photos, deletes (with iOS's confirmation), opens Apple's editor. | With iCloud Photos on, this *is* the iCloud library. Full-size originals may need a download from iCloud when "Optimize iPhone Storage" is on. Needs full library permission. |
| **Google Photos** | **One-time import**, on the laptop, from a Google Takeout export. | An old library (decision 2), so no live sync is needed. Google's API no longer lets an app read a whole library (*check* the current rules before building). Photos that also exist in iCloud are matched and not doubled (§3). In stage 1 the import stores records and thumbnails only; the originals stay in Google until stage 2. |
| **Upload** | Web / laptop drag-and-drop; the phone's share sheet. | For camera cards, old drives, photos people send. *Check:* where an uploaded original is kept in stage 1 (it has no iCloud copy); simplest is to save it into the phone's library. |
| **Photos already in Liv** | Recipe photos, cook-log photos, Explore trip pictures, profile photos. | Shown as albums that read from where those already live; not copied. Document scans and receipts stay out. |

---

## 3. Data model

`migrations/2026-11-16-photos.sql`, applied 2026-11-16 (§15). **Nothing in `tableplan_states`, no `STATE_SCHEMA_VERSION` bump** (same rule as Document). Row security by scope, through Document's existing `doc_can_access()`: Household group id or `u-<uid>`.

- `photo_items`: id (made on the phone), scope, kind (photo / video), screenshot / Live / burst flags, taken_at, width, height, duration, bytes of the original, lat, lng, place_name, content_hash (later), favourite, labels and body_text (later, §6), has_thumb, thumb_bytes, added_by, created / updated / deleted.
- `photo_sources`: where an original is: `iphone` (a per-install device key + Apple's local id), `google`, `upload`, `home` (stage 2). Unique per (kind, device key, local id), so a re-sync can't double a photo. `missing_at` when the source no longer has it.
- Albums and people come with their steps (6 and 11), as their own tables.

Rules:
- **Every photo belongs to one scope** (VIEWS_DESIGN §2.2), and **can move** (decision 5): the update policy needs access to the old scope and the new one, so a person can only move a photo between scopes they use. Sources follow their photo.
- **Duplicates** are matched by content hash first, then by date + size + camera for copies Google re-compressed. Exact matches across sources become one photo with two sources; near matches are offered in Clean up (§8), never merged silently.
- **Thumbnails** go in R2 at `ph/<photo id>/thumb` (about 400 px, ~30 KB). No scope in the path, so moving a photo copies nothing. The storage function signs a link only when `photo_blob_allowed()` says the caller can see the photo; with no row, nobody can upload.
- Nothing is hard-deleted by a client: Recently deleted for 30 days, then `photo_purge()` (sources go with it, and the thumbnail may then be deleted).
- `photo_usage(scope)` gives the thumbnail bytes, added to Document's figure for the 7 GB warning.
- Clients fetch **changes since** their last sync, never the whole table.

---

## 4. Views and sharing (decisions 3, 5)

- **Household Photos:** the shared library.
- **Personal Photos:** The owner's alone, with Household available as a layer.
- Photos is added to `VIEW_PAGES` for Household and Personal, in the Media group beside Watch and Listen.
- **The owner's camera roll lands in Personal.** He moves photos into Household by hand, or by an **auto-share rule** (for example: photos with chosen people, or taken on a trip in Explore). Rules to be designed with step 4.
- **The partner** has only the Household view. At setup her phone asks what to share: chosen albums, or everything from a start date. Photos she doesn't share never leave her phone: no record, no thumbnail.
- If she gets a Personal view later, her unshared roll can sync there without changing anything in Household.

---

## 5. Private album (decision 4)

- Built on the **Safe** (DOCUMENTS_DESIGN §3, §8): vault key, Face ID on every open, encrypted on the device, thumbnails included.
- Private photos are **left out** of the timeline, search, people, places, clean-up and anything an assistant can reach.
- One in each view, like the Safe. Moving a photo in removes its everyday record and thumbnail.
- In stage 1 the original still sits in iCloud unencrypted; the page says so plainly. Real protection for the original comes with stage 2.

---

## 6. Search and intelligence, on the phone

- Apple's Vision framework reads each photo on the device: **labels** (beach, dog, birthday cake), **text** in the picture, and **faces**.
- Results are stored on the photo's record, so every device can search without re-reading the picture and **no photo is sent to an AI service**.
- **People:** Apple doesn't share its own People albums with apps (*check*), so grouping faces into named people is Liv's own work: the largest unknown in this outline. It can come after the first version.
- **Places:** from the photo's location, grouped the way Explore groups trips.

---

## 7. The page

Watch's shell, as with Document.

- **Sidebar:** Timeline · Albums · People · Places · Favourites · **Clean up** · Private · Recently deleted.
- **Head:** search (with the standard clear "x") and **Add** on the right.
- **Timeline:** a dense grid by day / month / year, pinch or a control to change density, a date scrubber on the right edge. Screenshots, screen recordings and videos appear with everything else (decision 8); videos show their length.
- **Photo view (phone):** swipe between photos; details (date, place, people, albums, which source); Share (share sheet, decision 10), Favourite, Add to album, Move to Household / Personal, Move to Private, **Edit** (Apple's editor, decision 9), Delete.
- **Laptop:** the same page with thumbnails; organizing, albums, search and clean-up choices all work. Opening full size, video and editing say "on your phone" until stage 2.

**Deleting (decision 11)**
- Delete removes the photo from Liv **and** from the iPhone and iCloud. iOS shows its own confirmation, and Apple keeps it in its Recently Deleted for 30 days; Liv's Recently deleted mirrors that so "Put back" works.
- A delete chosen on the **laptop** is queued and carried out the next time the owning phone opens Liv, with one iOS confirmation for the batch.
- A photo that came only from Google (no iCloud copy) is removed from Liv; its original is skipped when stage 2 copies Google's files across.
- *Check:* a photo on the partner's phone that the owner deletes from Household. Suggested: it leaves Household, and her phone asks before deleting her original.

---

## 8. Clean up

A goal of the page, not an extra (decision 8): make it easy and satisfying to shrink the library.

- **Groups offered:** exact duplicates · near duplicates and bursts (keep the best) · screenshots, oldest first · screen recordings · blurry or dark shots · large videos · receipts and paperwork (offer "Send to Document" first).
- **Review flow:** one group at a time, swipe or tap Keep / Delete, with the suggested keeper marked. Nothing is ever deleted without the person choosing it.
- **Progress:** a running count of photos and space cleared, and what's left to review, so a session of a few minutes feels worthwhile.
- **Assistant later:** "you have 400 screenshots older than a year; review them?" is a natural prompt once the assistant exists.
- Finding the groups uses the content hash, the phone's own "screenshot" flag, and on-device reading (§6). Near-duplicate and blur detection are *check*: how good Apple's built-in measures are.

---

## 9. Ties to the rest of Liv

- **Explore:** a trip gets an automatic album from its dates and places.
- **Calendar:** an event can show the photos taken during it.
- **Recipes:** "Choose from Photos" for a recipe's photo; cook-log photos appear as an album.
- **Profile and view logos:** picked from the library.
- **Messages:** send a photo or an album as a card.
- **Document:** a photo of paperwork can be sent to the scanner flow instead of living in Photos.
- **Themes:** an optional landing-page picture from a chosen album (later).

---

## 10. Assistant hooks

Photos exposes the same small set of calls every page should offer the future assistant (see the note on the assistant layer below):

- `photos.search({ text, people, place, from, to, album, kind })`
- `photos.get(id)`, `photos.albums()`, `photos.addToAlbum(ids, album)`
- `photos.cleanupGroups()`: suggestions only
- `photos.share(ids, to)` and any delete: always confirmed by the person
- Never reaches the Private album.

---

## 11. Cost and egress

| Item | Size | Volume (guess) | Where |
|---|---|---|---|
| Thumbnail | ~30 KB | 17,768 now ≈ 521 MB (the owner's library, counted 2026-11-16) | R2 (free tier is 10 GB, shared with Document) |
| Record | ~1 KB | 17,768 ≈ 17 MB | Supabase rows |
| Originals, video, screen-size copies | — | — | **Not stored in stage 1** (decisions 1, 6, 7) |

- **Counted (2026-11-16, §14):** The owner's library is 17,768 items, 102 GB of originals; thumbnails ≈ 521 MB, 5% of the free tier.
- Thumbnails download free from R2 and are cached on each device; nothing passes through a Netlify function or `tableplan_states`.
- The first sync of a large library is the one heavy moment: do it in batches, on Wi-Fi and power, with a progress line.
- Storage shows in the same "storage used" figure as Document, with the 7 GB warning.
- Clean-up lowers all of these, and the size of the stage 2 move.

---

## 12. Build order

1. **Count and probe (phone only):** the native plugin reads the library and reports how many photos, videos and screenshots, total size, and how many originals are on the phone vs only in iCloud. Settles the cost table. TestFlight. **Built, §14.**
2. **Tables + thumbnails:** migration (the owner's OK), storage paths, the first sync from the owner's phone into Personal.
3. **The page:** Timeline (photos, videos, screenshots), photo view, Favourites, delete everywhere with Recently deleted, Apple's editor, share sheet. TestFlight, then a batched deploy for the laptop's thumbnail view.
4. **Household:** moving photos across, auto-share rules, the Household layer in Personal.
5. **Clean up, first pass:** exact duplicates, screenshots, screen recordings, large videos.
6. **Albums and ties:** manual albums, Explore trip albums, recipe photo picker.
7. **On-device reading:** labels, text, places, search; then near duplicates and blurry shots in Clean up.
8. **Google Takeout import** with duplicate matching.
9. **Private album** on the Safe.
10. **The partner's phone** joins (chooses albums or a start date).
11. **People.**
12. **Stage 2:** originals to the home server; full size and video on the laptop; turn off iCloud / Google.

---

## 13. Still to check or decide (smaller)

- Google's current API rules, and the Takeout format (*check*, step 8).
- Whether apps can read Apple's People groupings (*check*, step 11).
- Where an uploaded photo's original is kept in stage 1 (§2).
- Deleting a Household photo whose original is on the other person's phone (§7).
- What the auto-share rules can be (§4).
- Quality of Apple's built-in near-duplicate and blur measures (§8).

---

## 14. As built: step 1, count and probe (branch `claude/photos-probe`, 2026-11-15)

No Photos page yet. The count lives in **Settings › Beta › Photos Check** (admin), so it can run before any table or page exists.

- **`ios/App/App/PhotoLibraryPlugin.swift`** ("PhotoLibrary", registered in `MainViewController`, in the Xcode project; `NSPhotoLibraryUsageDescription` added): `status()`, `probe()`, `cancel()`, and a `photoProbeProgress` event every 500 items.
  - It **only reads and counts**. No photo is opened, no thumbnail is made, nothing is written or deleted, nothing leaves the phone.
  - Per item it reads: kind, screenshot / Live / burst flags, favourite, whether it has a place, date, video length, and from its files the size and whether the original is on the phone.
  - Size and "on this phone" come from two fields Apple doesn't document (`fileSize`, `locallyAvailable` on `PHAssetResource`). They are read only when present; otherwise the item is counted as unknown and the report says how many.
  - Hidden photos aren't counted. Screen recordings have no public flag, so they count as videos (step 5 will need another way to find them).
- **`nativePhotoLibrary()`** in `native-bridge.js`.
- **`photos/probe.js`** (pure): the report's rows, the storage estimate (30 KB thumbnail and 1 KB record per item, against R2's free 10 GB and the 7 GB warning line), notes (limited access, missing sizes), and the text for "Copy results".
- **app.js:** `renderPhotosCheckPanel` / `runPhotosProbe`. The last result is kept on the device only (`live-photos-probe-v1`). In a browser the panel says it's a check for the iPhone app.
- **`.claude/agents/photos.md`**: the new domain agent.

**Verified:** `test/photos-probe.test.js` (report rows, estimates, broken input, notes); the full unit suite; the build; the boot check.

**Not verified:** the Swift (no compiler in the session; the iOS compile check runs on the pull request) and everything on an iPhone: the permission prompt, whether `fileSize` and `locallyAvailable` answer on the current iOS, how long a full library takes, memory use. That needs the TestFlight build.

**What the result decides:** if thumbnails fit the free tier (§11), step 2 goes ahead as written. If most originals are only in iCloud, the first sync (step 2) must ask iOS for thumbnails only, never originals.

---

**Result (the owner's phone, 2026-11-16):** 17,277 photos and 491 videos (3 h 1 min), May 2012 to Nov 2026; originals 88.0 GB of photos and 13.7 GB of video (102 GB); 254 screenshots (637 MB), 8,987 Live Photos, 5 bursts, 97 favourites, 87% with a place. 2022 (6,727) and 2023 (5,075) hold two-thirds of it. Counted in 144 seconds.
- **"On this phone" didn't work:** every item came back unknown (`locallyAvailable` doesn't answer on this iOS). Sizes did. Not needed for step 2 (iOS supplies thumbnails either way); stage 2 needs another way to tell.
- **Screenshots are a small part** (254), so near-duplicates are the bigger clean-up; consider moving them ahead of screenshots in Clean up.
- **Panel bug:** the Settings sheet's top row scrolls under the status bar on the phone. Fix with step 2's build.

---

## 15. Step 2: the tables (applied 2026-11-16)

`migrations/2026-11-16-photos.sql` (§3). Additive only: two tables, their row security, a guard trigger and four functions (`photo_can_access`, `photo_purge`, `photo_blob_allowed`, `photo_usage`). **`photo-sync` deployed to Supabase 2026-11-16** (version 1, sign-in checked inside the function). The security advisor lists no `photo_sync_*` function. **Applied 2026-11-16 with the owner's OK** (schema_migrations 20261116120500). Checked live afterwards: row security on both tables, three policies each, the guard triggers, no anon access, no DELETE or TRUNCATE for signed-in users, the author column not updatable, the guard function not callable; the security advisor lists the four functions as callable by signed-in users, which is intended (each answers only for photos the caller can see).

**Verified:** `test/photos-migration.test.js` (11) against PGlite with the real Document and messaging migrations, as the owner, his partner, a coworker, a stranger and anon: Personal private, Household shared, moves only between scopes the person uses, sources follow their photo and can't be doubled or re-pointed, no hard deletes, purge only after 30 days, thumbnails only for photos the caller can see. **Planted bugs:** six, each caught; three of them only once a second safeguard was also removed (the read policy re-checks a move; column grants and the guard both stop author and source changes).

**Rest of step 2:** §16.

---

## 16. Step 2: the first sync (built 2026-11-16)

Settings › Beta › Photos Check gains **Sync to Personal** (admin; only into the person's own `u-<uid>` library, decision 5).

- **Phone** (`PhotoLibraryPlugin.swift`): `deviceKey()` (a hash of the vendor id: stable for this install, says nothing about the phone), `list({ offset, limit, since })` (details in pages, oldest first so new photos never shift a page; `since` keeps only photos added or changed after it), `thumbs({ ids })` (JPEG, longest side 400 px, quality 0.72, made on the phone; iCloud-only photos are fetched at that size, never the original), and `status()` now says whether the network is expensive.
- **`photos/sync.js`** (tested with a fake phone, database and store): a photo's record id is derived from (device key, the phone's id for it), so a re-run or a crash never doubles a photo; inserts ignore rows that exist; each batch of 50 first asks which already have a thumbnail and skips them; the "listed up to" time is saved only after a run with no failed thumbnails, so anything missed is retried. Newest photos go first.
- Per batch of 50: one read, one insert of records, one of sources, two signing calls, 50 uploads straight to R2, one update. No photo bytes touch Supabase.
- **Storage function** (`doc-storage`): a `photos` tier signs `ph/<photo id>/thumb` only when `photo_blob_allowed` says the caller can see the photo (and, to delete, that it's 30 days in Recently deleted); 2 MB cap per thumbnail; no scope in the request. Document's paths are unchanged.
- **Panel:** progress, Stop, a cellular warning before uploading, what's in Personal (count, thumbnail storage) and the 12 newest thumbnails (links last 10 minutes; the panel refreshes after 5). Going to the background stops the sync; Sync again carries on.
- **Settings sheet:** sized and centred within the safe area, so a long panel no longer scrolls under the status bar (§14's bug).

**Verified:** `test/photos-sync.test.js` (9: ids, rows, a full sync newest first, a re-run that uploads nothing, a stop part way that finishes cleanly, failed thumbnails retried, Personal only, the summary); photos tests in `test/documents-edge-function.test.js` (signing, refusals, deletes, mixed batches); planted bugs in both caught; full suite, build, boot check; the Settings sheet at 360 px (centred, a long panel scrolls inside it).

**Not verified:** the Swift (compiled by the PR's iOS check) and anything on the iPhone: thumbnail quality and speed, iCloud-only photos, memory over 17,768 photos, the safe-area fix under the real status bar.

**Not yet:** photos deleted or changed on the phone after syncing (step 3 with the page); Household; the page itself.

**First run on the owner's phone (2026-11-16):** 100 records and sources went in, their thumbnails were made on the phone and the storage function signed every link, but **no upload landed**, and the sync stopped after the second batch with "a connection problem". Cause: Capacitor's native HTTP (CapacitorHttp, on for the app) reads a byte body as text before sending it, so each JPEG arrived changed and at a different length from the signed one. Fix: byte uploads go through the web view's own fetch (`CapacitorWebFetch`; `bytesUploadFetch` in documents/storage.js), which Document's uploads now use too. The panel now names the step a sync stopped at and why an upload failed. The second run's stop (before saving the first batch again) wasn't explained by the logs; the new message will say which step.

---

## 17. Sync with the screen closed (decided 2026-11-16; server live, iPhone side built)

**Decisions (owner, 2026-11-16):** syncing must keep going with the screen closed. Same-day photos should reach Liv the same day. A first big sync, then automatic. Build it so moving away from Apple later is as easy as possible.

**Design:**
- **A photo-only device key.** A phone registers once while Liv is open and signed in, and gets a random secret that only it keeps (the iPhone's Keychain). The database keeps its SHA-256. The key can only add photos to its owner's Personal library and upload their thumbnails; the owner can revoke it (final). It never holds the person's sign-in, so background work can't sign them out or do anything else as them.
- **The sync protocol** (`supabase/functions/photo-sync`, one POST endpoint): `register` (with the person's sign-in) → `{ deviceId, secret }`; then with `x-photo-device: <deviceId>.<secret>`: `mine` (which of these ids already have thumbnails), `add` (records + this device as their source), `sign` (upload links for `ph/<id>/thumb`), `done` (mark uploaded, with sizes). Plain HTTP + JSON: **nothing Apple-specific**; an Android phone, a computer, or the Google Takeout import can speak it.
- **The rules live in the database** (`migrations/2026-11-16b-photo-sync-devices.sql`): `photo_sync_register / _device / _mine / _add / _done`, callable only by the server. Records always go into the owner's Personal library; a device can only see, sign for and mark its own photos (those with its source row); an id that belongs to someone else is never touched. `photo_rows_guard` keeps the author a server sets only when there is no signed-in user.
- **On the phone (next):** the sync moves into native code (`PhotoLibraryPlugin`), keeping the same ids as the first sync (device key + the phone's photo id), so the 1,550 already synced count as done. Three ways it runs:
  1. **Sync you start** (the big first one): an iOS 26 *continued processing task*, so locking the phone doesn't stop it; iOS shows its progress.
  2. **When Liv opens or comes back:** a quick sync of anything new or changed.
  3. **On its own:** a background refresh iOS runs a few times a day (usually while charging on Wi-Fi), for photos taken without opening Liv. iOS decides when.
  The Apple-specific part stays small: reading the library, making JPEGs, iOS's task scheduling, and the Keychain.

**Applied 2026-11-16 with the owner's OK** (schema_migrations 20261116213000; each function locked to the server in the same step that made it). Checked live: row security and both policies, no anon access, signed-in users can't read secrets, add or delete devices, only the server runs the `photo_sync_*` functions, the 1,550 photos untouched.

**Verified so far:** `test/photos-sync-devices-migration.test.js` (11, PGlite, as the owner, his partner, a stranger, anon and the server); `test/photos-sync-function.test.js` (7: the function run against the real migration, end to end); planted bugs caught in both.

**iPhone side (built 2026-11-16, branch `claude/photos-background-native`):**
- `ios/App/App/PhotoSyncEngine.swift` does the whole sync natively, in batches of 50, newest first: `mine` → JPEGs on the phone → `add` → `sign` (25 at a time) → uploads straight to R2 (native `URLSession`, so no CapacitorHttp problem) → `done`. Same ids and device key as the web view sync, so the 1,550 already synced are skipped. The "listed up to" time is kept on the phone and saved only after a run with no failures.
- **Sync now** (the panel): sets up the device key the first time (the sign-in is handed over once and not kept), then starts. On iOS 26 it's a continued processing task: lock the phone and it carries on, with iOS's own progress. Older iOS: as long as iOS lets a backgrounded app run.
- **Sync automatically** (on by default, a switch in the panel): on opening Liv (at most every 10 minutes) and in iOS's background refresh and overnight processing. Automatic syncs use cellular too (**Use cellular** is on by default, the owner 2026-11-16: unlimited data; turn it off and they wait for Wi-Fi), and skip Low Power Mode. A sync you start uses cellular without asking.
- **Turn off syncing on this iPhone** revokes the key on the server and forgets it on the phone. Signing out of Liv forgets it too (like Messages' keys). A key the server rejects (revoked) is forgotten by the phone.
- A build without the engine still gets the web view sync.

**Verified:** `test/photos-native-parity.test.js` (6: the Swift's ids, device key, ops, batch limits, Keychain setting and task names match the JS, the server and Info.plist); the full suite; the build; the boot check. **Not verified:** the Swift compiles only in the PR's iOS check; everything on the phone (the continued task's progress, background runs, the Keychain after a restart, memory over 17,768 photos) needs TestFlight.

---

## 18. Step 3: the page (built 2026-11-16)

**Decisions (owner, 2026-11-16):**
- **Editing is Apple's Markup inside Liv.** iOS gives apps no way to open one photo in the Photos app's editor, so Edit opens Markup over the photo; saving stores the result as an edit of the photo in the library, which the Photos app can revert.
- **Photos is Personal only until step 4**, when photos can be shared into Household.

**What's built:**
- **Page** (`photos/page.js`, Personal › Media › Photos, `#photos`): All · Favourites · Recently deleted; the timeline newest first under month headings, drawing only the rows on screen (`photos/grid.js`), so 17,000 photos scroll like 50.
- **Data** (`photos/library.js`, `photos/cache.js`): the records are kept on the device and only what changed is asked for (cursor on updated_at + id), so a visit costs a few hundred bytes after the first (~3 MB for 17,000). Thumbnails are signed 25 at a time when they come on screen, fetched straight from storage once, and kept on the device. Everything is cleared on sign-out.
- **Photo view:** swipe between photos, down to close, arrow keys on the laptop. On the iPhone that has the photo: full size (a 2,048 px copy made on the phone; iCloud-only photos are fetched at that size), video playback, Share (share sheet), Favourite (also in the Photos app), Markup, Delete. On the laptop: the thumbnail, Favourite and Delete in Liv.
- **Deleting everywhere (decision 11):** on the phone, iOS asks and the photo goes to its Recently Deleted, and to Liv's. On the laptop, Liv marks it deleted, and the phone carries it out the next time Photos opens there (one iOS confirmation for all of them; if the person says no there, they come back in Liv). Recently deleted shows days left and Put back; a photo whose original is already in the Photos app's Recently Deleted says to put it back there too (apps can't).
- **Phone actions:** `PhotoLibraryActions.swift` (`image`, `playVideo`, `share`, `favorite`, `deletePhotos`, `markup`). After Markup the page makes and uploads a new thumbnail itself.

**Changes made in the Photos app (applied 2026-12-13, the owner "go ahead"; schema_migrations 20261214000500):** `migrations/2026-11-16c-photo-sync-changes.sql` adds `photo_sync_update` (favourites, edits, date or place changes; an edit also gets a new thumbnail) and `photo_sync_gone` (deleted on the phone → Liv's Recently deleted, unless another source still has the photo). The phone finds them with iOS's change history (iOS 16+). **Favourites:** a person's change in Liv stamps `photo_items.favorite_at`; the phone's favourite replaces Liv's only when the phone changed the photo later (`modified_at`), and the phone takes Liv's newer favourites when Photos opens there (`takeLivFavourites`), so a laptop favourite isn't undone. Live checks: only the server runs the functions, people can read but not set `favorite_at`, the trigger is in place, 17,989 photos untouched.

**Verified:** `test/photos-library.test.js` (14: paging a big library without skipping rows written together, device copy first then changes only, libraries kept apart, saving a change, thumbnails from the device or signed 25 at a time, the three tabs, the layout and what's on screen); `test/photos-sync-changes-migration.test.js` (11, with two planted bugs caught); `test/photos-sync-function.test.js` (now with update / gone); the parity test; full suite; build; boot check; the page in a 360 px browser with 5,000 fake photos (63 cells drawn at a time, thumbnails loading as it scrolls, the photo view, favourite, delete, Recently deleted, no console errors, no sideways scroll). **Not verified:** the Swift beyond the compile check, and everything on the phone (full size, video, share, Markup's save, iOS's delete prompt, scrolling 17,000 real thumbnails). That needs TestFlight.

**Not yet:** search, albums, people, places, Clean up (steps 5–7); Household (step 4); the laptop needs a Netlify deploy to see the page.

---

## Related: gaps noted alongside this outline (2026-11-15)

Raised when asking what is left before "replacing Google and Apple"; none decided:

- **Assistant layer:** a common way for an assistant to read and act on every page's items. §10 is the pattern for Photos.
- **Universal search** across pages.
- **Notes / quick capture**, possibly a light surface over Document.
- **Passwords**, possibly in the Safe; matters for the browser.
- **Browser:** deferred (BROWSER_DESIGN.md).
- **Maps:** keep linking out.

---

## 19. Step 4: Household (built 2026-12-13)

**Decisions (owner, 2026-12-13, taking Claude's recommendations):** auto-share rules are "photos taken during an Explore trip" and "photos in chosen iPhone albums" (rules by person wait for step 11); removing someone else's photo from Household removes it from Household only, never from their phone.

- **Views:** Photos is in Household too (`views.js`). Each view opens its own library: Personal `u-<uid>`, Household the group id (`showPhotosApp`).
- **Moving:** the photo view has **To Household** (Personal) and **To Personal** (Household, your own photos). The existing "change mine" policy already allowed it (access to both libraries). Thumbnails have no scope in their path, so nothing is copied.
- **Other devices learn about moves** through `photo_moves` (photo, library it left, when), written by a trigger and readable by people who can open the library it left; kept 90 days. `photos/library.js` reads the moves since its last pull and drops those photos; a copy more than 80 days behind is pulled afresh.
- **Household in Personal:** a **Household** chip in Personal shows the shared library alongside your own (remembered on the device).
- **Removing:** a Household photo someone else added shows **Remove** instead of Delete. `photo_items.deleted_by` (set by a trigger) records who removed it, and a phone carries out only removals its owner chose (`pendingPhoneDeletes`), so the original stays on the owner's phone. After 30 days in Recently deleted the record is purged; the owner's phone then syncs it back into their Personal library.
- **Auto-share** (Personal, set per device, `liv-photos-share-rules-v1:<uid>`): **Auto-share** → "Photos taken during a trip in Explore" and, on the iPhone, a list of its albums (`PhotoLibraryPlugin` `albums` / `albumAssets`). Checked when Photos opens; only your own photos, 500 at a time. `photos/share-rules.js` decides (trip days in the device's time zone).
- Migration `2026-12-14-photos-household.sql`, applied 2026-12-13 (schema_migrations 20261214060000).
- **Tests:** `test/photos-household-migration.test.js` (moves, the trail, who removed), `test/photos-library.test.js` (moves reach another device, stale copy, phone deletes), `test/photos-share-rules.test.js`.
- **Not verified:** the iPhone album list (Swift; compiled by the PR's iOS check) and the page in a real browser (local dev has no photos).
- **Not yet:** The partner's phone sharing into Household (step 10), so for now Household holds what the owner moves or auto-shares.

## Decision history (moved from .claude/agents/photos.md 2026-12-15)

The Photos agent's decisions, rules and build log as they stood before the agent became a code map (verbatim).

- **PHOTOS_DESIGN.md** — every decision (owner, 2026-11-15), the two stages, sources,
  data model sketch, clean-up, cost table and build order. Don't reopen a decision
  there; ask the owner.

## Decisions (owner, 2026-11-15 — see PHOTOS_DESIGN.md §0)
- **Staged:** stage 1 keeps a record and a small thumbnail of every photo; originals
  stay in iCloud / Google. Stage 2 moves originals to the home server.
- **Sources:** iCloud Photos (through the iPhone's library) and Google Photos, which
  is an old library: one import, no live sync.
- **Sharing:** a shared Household library plus a private Personal one. A camera roll
  lands in **Personal**, then is shared into Household. The partner picks albums or a
  start date; what she doesn't share never leaves her phone.
- **Privacy:** everyday protection (sign-in + row security) plus a Face ID encrypted
  private album built on the Safe, kept out of search, clean-up and the assistant.
- **Laptop:** thumbnails only until the home server.
- **Videos:** in the first version, listed and played from the phone.
- **Screenshots:** shown with everything. The page should **encourage cleaning up**
  duplicates and old screenshots; nothing is deleted without the person choosing it.
- **Editing:** hand off to Apple's editor. **Outside sharing:** share sheet only.
- **Deleting:** deletes everywhere (the iPhone and iCloud too).

## Rules
- **No photo bytes in `tableplan_states`**, no `STATE_SCHEMA_VERSION` bump. Planned
  data: `photo_` tables and R2 thumbnails under `ph/` (not built).
- **No photo goes to an AI service.** Labels, text and faces are read on the phone.
- **No new cost in stage 1:** thumbnails must stay inside R2's free tier shared with
  Document (warning at 7 GB).

## What's built
- **Step 1, count and probe (2026-11-15):** `ios/App/App/PhotoLibraryPlugin.swift`
  ("PhotoLibrary": `status`, `probe`, `cancel`, the `photoProbeProgress` event) reads
  and counts only. `nativePhotoLibrary()` in native-bridge.js. `photos/probe.js`
  (pure) builds the report and the storage estimate; the panel is
  `renderPhotosCheckPanel` / `runPhotosProbe` in app.js (Settings › Beta › Photos
  Check, admin). The result stays on the device (`live-photos-probe-v1`).
- Sizes and "on this phone" use `PHAssetResource`'s undocumented `fileSize` and
  `locallyAvailable`, read only when present; otherwise counted as unknown.
  On the owner's phone (2026-11-16) sizes worked; `locallyAvailable` didn't answer.
- **Step 2 (2026-11-16):** tables `photo_items` / `photo_sources`
  (`migrations/2026-11-16-photos.sql`, live). The first sync: the plugin's
  `deviceKey` / `list` / `thumbs`, `photos/sync.js` (deterministic ids from device key
  + the phone's id; safe to stop and re-run), the `photos` tier in
  `supabase/functions/doc-storage` (`ph/<photo id>/thumb`, checked with
  `photo_blob_allowed`), and "Sync to Personal" in the Photos Check panel
  (`runPhotosSync`, `loadPhotosSyncSummary` in app.js).
- A thumbnail is uploaded only after its record exists (the storage function signs
  nothing for a photo with no row). Thumbnail links last 10 minutes.
- **Sync with the screen closed (2026-11-16, decided; in progress):** a photo-only
  device key (`photo_sync_devices`, `migrations/2026-11-16b-photo-sync-devices.sql`)
  and the sync protocol in `supabase/functions/photo-sync` (register / mine / add /
  sign / done). All rules are in the database functions (`photo_sync_*`, server
  only). The owner wants it built so moving away from Apple later is easy: keep the
  protocol plain HTTP and the iPhone-only code small. See PHOTOS_DESIGN.md §17.
  Live and deployed 2026-11-16. The iPhone side is `ios/App/App/PhotoSyncEngine.swift`
  (same ids and device key as `photos/sync.js`; Keychain secret; a sync you start
  runs as an iOS 26 continued processing task; automatic syncs on open, at most
  every 10 minutes, plus `BGAppRefreshTask` / `BGProcessingTask`, ids in Info.plist),
  cellular is on by default (owner, 2026-11-16: unlimited data; the switch stays for
  other phones),
  driven through the plugin's `sync*` calls from the Photos Check panel
  (`runPhotosNativeSync`, `turnOffPhotosSyncHere`; older builds fall back to
  `runPhotosSync`). Signing out forgets the key on the phone (`forgetPhotoSyncDevice`).
  `test/photos-native-parity.test.js` holds the Swift to the JS ids, the protocol's
  ops and the task names.
- **Step 3, the page (2026-11-16):** `photos/page.js` (`mountPhotosPage`; All /
  Favourites / Recently deleted; a timeline that draws only the rows on screen;
  the photo view), `photos/library.js` (records pulled by changes-since with an
  (updated_at, id) cursor, thumbnails signed 25 at a time and cached),
  `photos/grid.js`, `photos/cache.js` (IndexedDB `live-photos`, cleared on
  sign-out by `purgeLocalPhotos`); app.js `showPhotosApp`. **Personal only until
  step 4** (owner). Phone actions are `PhotoLibraryActions.swift`: `image`,
  `playVideo`, `share`, `favorite`, `deletePhotos`, `markup`. **Editing is Apple's
  Markup inside Liv, saved as an edit of the photo** (owner, 2026-11-16: iOS can't
  open one photo in the Photos app's editor). Deleting: on the phone that has it,
  iOS asks and the photo goes to its Recently Deleted; on the laptop, Liv marks it
  and the phone carries it out the next time Photos opens there (one iOS
  confirmation; saying no there puts it back in Liv).
- **Send to Receipts** (owner, 2026-11-20): the photo view's "Receipt" button (iPhone,
  photos only) reads the full-size image (`image`, 2048) and hands it to app.js's
  `sendToReceipts` dep → `scanReceiptFromHeader` (receipt scanner + Document › Receipts).
  It replaced the corner Scan menu's photo-library step.
- **Ask Liv** (2026-12-13, decision #25 of AI_ASSISTANT_DESIGN): the photo view's "Ask Liv"
  button (photos only, any device) hands the photo to app.js's `askLiv` dep, which opens
  Chat with Liv with it attached — full size (2048) from this iPhone when it has the photo,
  otherwise the thumbnail.
- **Failed thumbnails go on a retry list** (2026-12-13): `live.photos.sync.retry.<deviceKey>`
  (iPhone, UserDefaults) / `liv-photos-sync-retry-v1` (web view, localStorage) — localId → tries,
  retried first each run, dropped after 5, capped at 500. A finished run always moves
  "listed up to" on.
- **Changes from the Photos app (§18):** `migrations/2026-11-16c-photo-sync-changes.sql`
  (`photo_sync_update` / `photo_sync_gone`) and the `update` / `gone` ops are written
  applied 2026-12-13 (the owner: "go ahead"). Liv's newer favourite wins: a person's change
  stamps `favorite_at`; the phone's wins only if changed later (`modified_at`); the phone
  takes Liv's favourites when Photos opens there (`takeLivFavourites`).

- **Household (step 4, 2026-12-13, PHOTOS_DESIGN §19):** Photos is in Household too; To Household / To Personal; `photo_moves` tells other devices what left a library; a Household chip in Personal; others' photos are *removed* from Household, never deleted from their phone (`deleted_by`, the owner 2026-12-13); auto-share by Explore trip or iPhone album (`photos/share-rules.js`, `PhotoLibraryPlugin` `albums` / `albumAssets`), rules kept on the device.

