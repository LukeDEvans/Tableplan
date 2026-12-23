# Documents — design & plan

Status: **DESIGN AGREED** (decisions from the owner, 2026-11-03). **Pages built (§20), Face ID lock (§21), scanning (§22) and the receipts hook (§23) built**, not deployed. **Step 1 (crypto core) built and independently reviewed** (§16, §17). **Step 2 built and checked live** (§18, §19): the `doc_` tables are **LIVE** (applied 2026-11-03 with the owner's OK), vault keys across devices, storage adapter, and the `doc-storage` function deployed with R2 working end to end. Branch `claude/documents-crypto`. No UI, nothing on Netlify.

Goal: a **Documents** page in **Household** (shared with the partner) and another in **Personal** (the owner only) for important and sensitive papers. Scan or upload on any device, open and share from any device, encrypted so that the storage provider and our own server never see a readable file. Storage starts in the cloud and moves to a home server later without a rebuild.

---

## 0. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Who sees what | **Two pages.** Household Documents (shared) and Personal Documents (the owner only). Same design for both. |
| 2 | Recovery | **Printed recovery code** for Personal. Household is also backed up by the partner's devices (§3.5). |
| 3 | Receipts | **Keep every receipt image**, encrypted, in a Receipts folder in Household. |
| 4 | Outside sharing | **iPhone share sheet** (Mail, Messages, AirDrop, Save to Files). No share links in v1. |
| 5 | Storage | **Cloudflare R2** for the encrypted files, behind a storage adapter. Folder and file records in Supabase. |
| 6 | Lock | **Face ID on every open** of either Documents page (no grace period). |
| 7 | Starting folders | Household: **Receipts, IDs & Records, Home, Vehicles, Insurance, Medical.** Personal: **Work, Personal.** All renamable or removable except Receipts. |
| 8 | Layout | **Watch's shell** (sidebar tabs, search head, card style); files shown as a list with thumbnail, date and page count. |
| 9 | Adding on web/laptop | **Upload + drag-and-drop**, photos auto-cropped and straightened. Scanning is the phone's job. |
| 10 | Household trust | **Verification required** (2026-11-03): Household keys go only to people verified with the QR scan whose identity hasn't changed since. |

---

## 1. Checks against the code

1. ✅ **The scanner already exists.** `ios/App/App/DocumentScannerPlugin.swift` is Apple's VisionKit document camera (edge finding, straightening, multi-page) with **on-device text recognition** (`ocr: true`). Bridge: `nativeDocumentScanner()` in `native-bridge.js`. Documents reuses it; only `maxPages` needs raising (receipts use 4–8; documents want ~30).
2. ✅ **Viewing and sharing on the iPhone already exist.** `AttachmentPreviewPlugin.swift` → `openData({ data, filename, mimeType })` shows Quick Look (PDF, images, Office files) with its own Share button. Its temp copy is deleted when the viewer closes. `save-file.js` covers the share sheet / browser download.
3. ✅ **Device keys and linking exist** (MESSAGING_DESIGN §3, §17): per-device Ed25519 keys, device certificates signed by the person's identity key, QR linking from the phone, `msg_devices`, the IndexedDB key store (`messaging/keystore.js`) and the Keychain wrapping key (`MessagingKeysPlugin.swift`). Documents **builds on these devices** rather than inventing a second device system.
4. ⚠️ **No biometric lock exists.** The messaging Keychain key uses `AfterFirstUnlockThisDeviceOnly` with no access control. Face ID needs a **new Keychain item** protected by `.userPresence` (§8).
5. ✅ **Scopes:** Household = the `live_groups` id; Personal = `u-<uid>` (views migration 2026-10-20; same pattern as the receipts ledger, F10).
6. ⚠️ **The receipts ledger is a spec, not code** (RECEIPTS_LEDGER_DESIGN.md: "Nothing is implemented"). Receipt images today live in three stores. Documents does **not** wait for the ledger (§7).
7. ✅ **Watch layout:** `#watchMainPage` = left sidebar of tabs (`data-watch-side`), a `discover-head` with search + filter, and a content grid. Documents copies this structure.
8. ✅ **Home server is already the plan** (ARCHITECTURE.md "Phases": a Storage adapter in phase 2). Kokoro shows the tunnel pattern (Tailscale / Cloudflare Tunnel).
9. ✅ **Supabase grants rule** (ARCHITECTURE.md, 2026-10-30): every new table needs explicit grants in the same file.

---

## 2. Architecture overview

- **All encryption happens on the device.** R2 stores only ciphertext; Supabase stores only encrypted names, encrypted metadata and wrapped keys. Neither can read a document, a file name or a folder name.
- **Reuses messaging's crypto stack:** `libsodium-wrappers-sumo` 0.7.15 (pinned), loaded lazily, shared helpers from `messaging/crypto/` (bytes, HKDF). New code lives in `documents/crypto/` and `documents/`.
- **Different key rule from messaging, on purpose.** Messaging gives a new device *no history*. Documents must be readable on every device, including ones linked later, so it uses a **vault key** that is handed to each trusted device (§3).
- **Files are opaque blobs behind a storage adapter** (`documents/storage.js`). R2 today; a home server tomorrow is a different endpoint, and moving is a ciphertext copy with no re-encryption (§5).
- **No AI on documents.** Search uses text read on the device (VisionKit), stored encrypted. The one exception is receipts, which already go to the AI reader when scanned (§7).

---

## 3. Keys

### 3.1 Key layers

```
Vault key (one per scope: Household, Personal)        32 bytes, random
  └─ wraps → File key (one per document, random)       stored in doc_files.wrapped_key
                └─ encrypts → file pages, thumbnail, metadata (name, OCR text, tags)
  └─ encrypts → folder names
```

- **Why two layers:** rotating a vault key (§3.4) re-wraps small file keys in the database; no file is re-uploaded.
- **Vault keys have versions** (`key_version`). Old versions are kept (wrapped under the new one) so older files still open.

### 3.2 Getting the vault key onto a device

- Each device gets a **box key** (X25519) separate from its messaging keys, so one key never serves two protocols. Its public half is **signed by the device's existing Ed25519 key** and stored in `doc_device_boxes`.
- A **grant** = the vault key sealed to that box key (`crypto_box_seal`), plus a signature by the granting device over `{vault_id, key_version, recipient_device_id, sealed}`.
- A device accepts a grant only if the granting device has a valid certificate from a **pinned identity** of a member of that scope (the same checks messaging uses). A server that invents a grant is rejected.

### 3.3 When grants happen

| Event | Who grants |
|---|---|
| First setup (the owner's phone) | The phone creates the Personal and Household vault keys and grants itself. |
| Linking a browser or the laptop app (existing QR flow) | The approving phone also grants every vault the new device should hold. |
| The partner's phone set up | Any of the owner's devices that sees her new certified device grants it the **Household** vault (needs her identity pinned, as messaging already requires). |
| The partner's browser linked | Her phone grants Household during the link. |

The partner already has the TestFlight app on her phone (owner, 2026-11-03), so she can hold Household Documents and link her browser from it.

### 3.4 Removing a device

Removal happens **on a phone** (the person's identity key lives there; messaging already has "only the phone removes devices"):

1. **Rotate** each vault the device could open: new key version, every file key and folder name re-wrapped, the old key wrapped under the new one, new grants for the remaining devices (never the removed one).
2. **Sign a "vault settled" statement** with the identity key: vault, scope, new version, and the **cumulative list of removed devices** (`statements.js`). Every device verifies it against the pinned identity, remembers the highest settled version per vault and the removed list, and from then on:
   - refuses file and folder rows below the settled version (a removed device still holds the old key and could otherwise add documents under it — `rowVersionAllowed`);
   - refuses grants to or from a removed device (`createGrant` / `openGrant` require the list).
   Removal is **never** taken from the server's `revoked_at`, which the server controls.
3. **Print a new recovery code** (required — removal doesn't finish until it's printed, §3.5). The removed device knew the old anchor's key.

Honest limits: a removed device may already hold copies of files it opened, and file keys don't change on rotation, so it could read later *renames* of files that existed before (contents of new files are safe). Re-keying a file's metadata on rotation is in §17 as later work.

### 3.5 Recovery (decision 2)

- At setup, the owner's phone creates a **recovery code**: 32 characters (140 random bits + a 20-bit check, so a typo is reported as a typo), shown as 8 groups of 4 (no 0/O, 1/I), plus a printable sheet with a QR.
- **Argon2id** (64 MiB, 3 passes — the most a restoring phone will accept from the server) stretches it into an **anchor key** and a **recovery key pair**.
- Stored per person and vault: the **anchor** (the vault key at that moment, sealed with the anchor key — only the code can make it) and, after each rotation, the new vault key **sealed to the recovery public key** (any of the person's devices can add one without the code).
- The recovery public key is **signed by the person's identity with a generation number**. Devices remember the highest generation and only seal to it, so after a re-print the old sheet's key stops receiving new vault keys.
- **Restore:** new phone → "Restore Documents" → type or scan the code → the newest sealed key is accepted only if its old-key chain leads back to the anchor's key; two different chains that both do are refused. The result says if it came back **short** (rows missing): the app compares it with the vault's version, warns, and does **not** re-print on top of a short restore. After a full restore the phone signs a new code (old sheet stops working).
- **Removing a device requires a new code** (§3.4), because the removed device knew the old anchor's key and, with the server's help, could build a believable chain.
- Household survives without the code as long as either person has a working device. Personal does not: **lose all of the owner's devices and the code, and Personal Documents are gone.** The setup screen says this plainly and won't finish until the code is confirmed (re-typing two groups).
- The partner can print her own code for Household (optional, offered at her setup).

---

## 4. File format

- **Content:** libsodium **secretstream** (XChaCha20-Poly1305) in 64 KB chunks under the file key. Detects tampering, truncation and reordering, and large PDFs never sit fully in memory twice.
- **Pages:** a scan is stored as **one PDF** built on the device (pages as JPEG, ~1600 px, q0.82). An upload keeps its original format (PDF, image, Office file).
- **Thumbnail:** first page, 240 px JPEG, encrypted separately (~15 KB), so lists don't download whole files.
- **Metadata** (encrypted JSON under the file key, in the database row, ≤ 16 KB): `{ rev, folderId, name, originalName, mime, pages, size, tags, documentDate }`. `mime` is from a fixed list (PDF, images, plain text/CSV, Office) — never HTML/SVG/XML. Names lose direction overrides and invisible characters. `rev` and `folderId` let the app refuse an older copy of the metadata (keep the highest `rev` seen) and a row whose `folder_id` disagrees.
- **Search text** (what was read from the pages): its own encrypted part in R2, padded to 1 KB steps, ≤ 256 KB.
- **Header** (unencrypted, tiny): format version, chunk size, key version. Bound in as associated data so it can't be altered.
- **Size limit:** 50 MB per file (open point §15); the decryptor refuses anything over 64 MB before allocating.

---

## 5. Storage

### 5.1 Adapter

`documents/storage.js` exposes only:
- `presignUploads(items)` / `presignDownloads(items)` — batches of short-lived URLs (10 min).
- `remove(paths)`.

The app uploads and downloads **straight to the store** with those URLs; bytes never pass through a function.

### 5.2 R2 today

- One private bucket `liv-documents`, paths `<scope>/<file_id>/{content,thumb}`. CORS limited to the app's origins and the Capacitor scheme.
- Presigning runs in a **Supabase Edge Function** `doc-storage` (deployed through the Supabase connection, so **no Netlify deploy** is needed to test on TestFlight). It verifies the session, checks the caller is a member of the scope, and signs with the R2 key held as an Edge Function secret.
- Costs: R2's free tier is 10 GB-month, 1M writes and 10M reads a month, with no download charges. Estimate in §12.

### 5.3 Home server later

- Run an **S3-compatible store** at home (Garage or MinIO), reached through Cloudflare Tunnel or Tailscale like Kokoro. The adapter keeps the same presign code; only endpoint and credentials change.
- **Moving:** a one-time job copies the ciphertext objects across (no decryption, no re-encryption), checks sizes and hashes, then flips the backend setting.
- **Recommendation for then:** keep R2 as an **off-site encrypted backup** of the home server (it's free at this size). A house fire or a dead drive shouldn't take the passports with it.

---

## 6. Supabase data model

New tables, `doc_` prefix. **Nothing touches `tableplan_states`; no `STATE_SCHEMA_VERSION` bump.** RLS on all, no `anon`, explicit grants. Access: `scope = 'u-' || auth.uid()` or `scope in (select live_get_my_group_ids())`. (Migration gated on the owner's OK.)

```sql
create table public.doc_vaults (
  id          uuid primary key default gen_random_uuid(),
  scope       text not null unique,            -- group id or 'u-<uid>'
  key_version int  not null default 1,
  created_at  timestamptz not null default now()
);

create table public.doc_device_boxes (          -- per device, for grants (§3.2)
  device_id uuid primary key references public.msg_devices on delete cascade,
  box_pub   bytea not null,
  box_sig   bytea not null                       -- by the device's Ed25519 key
);

create table public.doc_vault_grants (
  vault_id    uuid not null references public.doc_vaults on delete cascade,
  key_version int  not null,
  device_id   uuid not null references public.msg_devices on delete cascade,
  sealed      bytea not null,
  granter_user_id   uuid not null,
  granter_device_id uuid not null,
  granter_sig bytea not null,
  primary key (vault_id, key_version, device_id)
);

create table public.doc_vault_keys_old (        -- version v, wrapped under v+1 (a chain)
  vault_id uuid not null references public.doc_vaults on delete cascade,
  key_version int not null,
  wrapped     bytea not null,
  primary key (vault_id, key_version)
);

create table public.doc_vault_settled (         -- identity-signed (§3.4)
  vault_id    uuid not null references public.doc_vaults on delete cascade,
  key_version int  not null,
  signer_user_id uuid not null,
  removed_device_ids uuid[] not null default '{}',
  sig         bytea not null,
  primary key (vault_id, key_version)
);

create table public.doc_recovery_keys (         -- per person: identity-signed recovery key (§3.5)
  user_id      uuid primary key references auth.users on delete cascade,
  generation   int  not null,
  recovery_pub bytea not null,
  params       bytea not null,                   -- Argon2id settings + salt
  sig          bytea not null
);

create table public.doc_recovery_wraps (        -- per person and vault
  user_id     uuid not null references auth.users on delete cascade,
  vault_id    uuid not null references public.doc_vaults on delete cascade,
  key_version int  not null,
  kind        text not null check (kind in ('anchor','sealed')),
  wrapped     bytea not null,
  primary key (user_id, vault_id, key_version, kind)
);

create table public.doc_folders (
  id          uuid primary key,
  scope       text not null,
  enc_name    bytea not null,                    -- under the vault key
  key_version int not null,
  kind        text not null default 'user' check (kind in ('user','receipts')),
  sort        int  not null default 0,
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

create table public.doc_files (
  id          uuid primary key,                  -- client id (offline capture)
  scope       text not null,
  folder_id   uuid references public.doc_folders on delete set null,
  wrapped_key bytea not null,                    -- file key under the vault key
  key_version int not null,
  enc_meta    bytea not null,                    -- §4 metadata
  size        bigint not null,                   -- ciphertext bytes (quota, egress)
  has_thumb   boolean not null default false,
  backend     text not null default 'r2',        -- 'r2' | 'home' (§5.3)
  added_by    uuid references auth.users on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz                        -- Recently deleted (30 days)
);
create index doc_files_scope_updated on public.doc_files (scope, updated_at);
```

- Only one `receipts` folder per scope (partial unique index); it can't be deleted.
- Clients fetch **changes since** their last `updated_at`, so a refresh is a few hundred bytes.
- Daily maintenance purges files deleted more than 30 days ago (rows + R2 objects through the function).

---

## 7. Receipts (decision 3)

- The existing header scanner gets one more step: after a receipt is captured, its pages are **also saved as an encrypted document** in Household › Receipts, named `<merchant> · <date>` once the reader returns them (until then "Receipt · <date>").
- **The AI reader still sees the receipt at scan time**, as it does today (images go to the extraction function over the network, then are discarded). What changes is that the **kept** copy is encrypted. Every other folder never goes to the AI.
- **When the receipts ledger is built**, it stores the document's id instead of `image_paths`, and "Mark reviewed" no longer deletes the image (decision 3 overrides the ledger's §5). Re-scan decrypts the document on the device and sends it to the reader again. Add this to RECEIPTS_LEDGER_DESIGN when that work starts.
- Past receipt images in the three legacy stores are not imported (the ledger's purge plan is unchanged).

---

## 8. Lock (decision 6)

- **iPhone:** a new Keychain item, the **documents wrapping key**, with access control `.userPresence` (Face ID, falling back to the phone passcode) and `ThisDeviceOnly`. It wraps the device's vault keys at rest. Opening either Documents page reads it, which **is** the Face ID prompt; the unwrapped vault keys live in memory only while the page is open and are wiped when you leave it or the app goes to the background. So the lock is real encryption, not just a screen in front of the page.
- **Web and laptop app:** see §15 (passkey with Touch ID where the browser supports it, account password otherwise). On the web, a password-only lock is a screen in front of the page, since the browser's own key store isn't biometric; the doc says this rather than overstating it.
- Leaving the page, locking the phone or switching apps re-locks immediately (decision 6: no grace period).

---

## 9. Adding, viewing, sharing

**Adding**
- **iPhone:** "Scan" (VisionKit, up to 30 pages, on-device text) or "Choose file" / "Photo". Rename and pick a folder on the review sheet; defaults to the open folder.
- **Web/laptop:** "Upload" and drag-and-drop onto the page or a folder. Photos go through the existing crop/straighten preview; PDFs and other files are stored as they are. Text for search is read on the device for images (the existing `local-text-detect.js` path) and pulled from PDFs that already contain text.
- **Offline:** encrypted items wait in an IndexedDB outbox (same pattern as the receipts outbox) and upload when online.

**Viewing**
- iPhone: decrypt → Quick Look via `AttachmentPreviewPlugin.openData`. Its temp copy is deleted when the viewer closes.
- Web: decrypt → a blob URL in the browser's own PDF/image viewer inside the page; revoked on close.
- Recently opened files are cached **encrypted** on the device (cap ~200 MB, oldest out), so reopening doesn't re-download.

**Sharing (decision 4)**
- **With the partner:** move or copy into Household. Nothing leaves the encryption.
- **Outside:** Share → decrypted file to the iPhone share sheet (`save-file.js`; Quick Look's own Share button works too). A one-line notice the first time: "This sends an unprotected copy."
- Also from Messages: a document can be sent as a card (MESSAGING §5); it opens only for people who can see the scope.

---

## 10. UI

**Placement:** Documents is added to `VIEW_PAGES` for **Household and Personal** (`views.js`), sits after Finance and Shop in `PAGE_GROUPS` order (Resource), and goes in both menus' markup and `pageNavButtons()` (checked by `test/architecture-page-groups.test.js`). The partner sees Household's. A new `documents` agent in `.claude/agents/` owns `documents/` (CI agent-coverage check).

**Page (Watch's shell, decision 8)**
- **Sidebar tabs:** All · one tab per folder (Receipts first) · divider · **+ New folder** · Recently deleted.
- **Head:** search box (with the standard clear "x") + **Add** on the right (Scan / Upload / Photo), easy to reach one-handed.
- **List:** thumbnail, name, folder (in All), document date or added date, page count. Sort: newest, name, document date.
- **Row actions:** open; long-press or ⋯ → Rename · Move · Share · Delete (undo toast, then Recently deleted).
- **Folders:** add, rename, reorder, delete (files inside move to Recently deleted with the folder).
- **Search:** names, tags and on-device text, across folders, done on the device over the decrypted index.

**Setup / locked states**
- Not set up on this device → "Set up Documents" (phone) or "Link this device from your phone" (browser), using the existing messaging setup and QR link.
- Locked → a Face ID prompt over a blurred list placeholder (no names shown).

**Settings** (in the page's ⋯, like Messages' Devices & security): recovery code (view status, print new code), devices with access, storage used.

---

## 11. Threats, briefly

| Threat | Covered by |
|---|---|
| R2 or Supabase breached | Only ciphertext, encrypted names, wrapped keys. |
| Our server lies (fake grant, fake device) | Grants and devices verified against pinned identities (§3.2). |
| Lost or stolen phone | Face ID-gated Keychain key; remove the device → vault rotation. |
| Lost everything | Recovery code (Personal); the partner's devices (Household). |
| Malicious web deploy | Same limit as messaging: the web app's code could be changed. The messaging integrity check (§2 there) covers the shared crypto chunk. The iPhone app runs bundled code. |
| Shared copies | Leave the app unprotected by design (decision 4). |

---

## 12. Cost & egress

| Item | Size | Volume | Notes |
|---|---|---|---|
| Receipt (1–2 pages) | ~250 KB + 15 KB thumb | ~5/week → ~70 MB/year | R2 |
| Document (avg) | ~1 MB | a few hundred → < 1 GB | R2 |
| Rows (Supabase) | ~1–2 KB each | thousands | negligible storage and egress |
| Downloads | — | any | **free on R2**; cached on device |
| Presign calls | — | a few per session | Edge Function free tier is ample |

The home server is expected within about two years (owner, 2026-11-03), and the goal is **no new cost until then**. Two years is roughly 150 MB of receipts plus about 1 GB of documents, around a tenth of R2's free 10 GB, even counting a big first round of scanning. The one new account is Cloudflare (free). Guard: Settings shows storage used, and a warning appears at 7 GB so nothing is ever billed by surprise.

---

## 13. Build order

Test without Netlify deploys: phone on TestFlight, laptop on `npm run dev:local`.

1. **Crypto core** (`documents/crypto/`): vault/file keys, secretstream file format, grants, recovery wrap, rotation. Tests + an independent review agent (as messaging §16). No UI.
2. **Cloud plumbing:** The owner creates the Cloudflare account, bucket and API token (step-by-step guide provided); migration (gated, the owner's OK); `doc-storage` Edge Function.
3. **Devices & lock:** box keys, grants on setup/link, recovery code + printable sheet, Face ID Keychain item (native plugin change). TestFlight build.
4. **Pages:** Household + Personal Documents, folders, upload, list, view, share, Recently deleted, search. TestFlight.
5. **Scanning:** VisionKit at 30 pages, on-device text, review sheet. TestFlight.
6. **Receipts hook:** receipt scans also saved to Household › Receipts.
7. **One batched Netlify deploy** (the owner's OK) so the web and the partner get it; the partner sets up on her TestFlight phone and is granted Household.

Later: home-server adapter and move (§5.3); share links; ledger linkage (§7).

---

## 14. Tests

- **Crypto:** round trips across sizes (0 B, 1 chunk, many chunks); tampering, truncation, chunk reordering and header edits all rejected; wrong key version; grant from an uncertified or non-member device rejected; recovery wrap/unwrap; rotation keeps old files readable and cuts off the removed device. Planted-bug checks for each rule.
- **Server:** RLS (no cross-scope reads, the partner can't see Personal, no anon); Edge Function refuses scopes the caller isn't in; presigned URLs expire; grants.
- **UI QA** (Chromium at 390 / 360 px, two profiles): set up, link, add, search, move, delete/undo, Recently deleted, share, locked state, the partner sees Household only.
- **Manual (TestFlight):** Face ID on every open, re-lock on background, scan 10 pages, Quick Look + Share, restore from recovery code on a wiped install.

---

## 15. Open points (defaults in bold)

1. **Web lock:** **passkey with Touch ID where the browser supports it (also unlocks the keys), account password otherwise.**
2. **File size limit: 50 MB.**
3. **Recently deleted: 30 days**, matching recipes.
4. **Who can delete in Household:** **either of you**, with Recently deleted as the safety net.
5. **Document dates & reminders** (e.g. passport expiry): **not in v1**; the metadata has room for it.
6. **Where presigning runs.** The house rule is that secrets live in Netlify Functions (ARCHITECTURE §7). A **Supabase Edge Function** keeps the R2 key just as server-side and lets the whole feature be tested on TestFlight **without spending a Netlify deploy**; the trade-off is a second place where server code lives. **Default: Edge Function**, noted in ARCHITECTURE §7 as an exception (messaging §12 step 6 weighed the same choice).

---

## 16. Step 1 — what's built (2026-11-03)

Branch `claude/documents-crypto`. Owned by `.claude/agents/documents.md`; CI's agent-coverage guard now scans `documents/`.

| File | What it does |
|---|---|
| `documents/crypto/wrap.js` | AEAD wraps (XChaCha20-Poly1305, random nonce) bound to a typed, length-prefixed context. |
| `documents/crypto/file.js` | Encrypted blobs: secretstream in fixed chunks, per-part subkeys, header + file id as associated data, one valid encoding per file, 64 MB ceiling. |
| `documents/crypto/meta.js` | Metadata shape (allowed types, `rev`, `folderId`, clean names) and the padded search-text part. |
| `documents/crypto/vault.js` | Vault and file keys, folder names, rotation, the old-key chain (`unlockKeyring`), `rowVersionAllowed`. |
| `documents/crypto/grants.js` | Box keys and vault grants to devices; refuses removed devices. |
| `documents/crypto/statements.js` | Identity-signed "vault settled" (with removed devices) and recovery-key (with generation) statements. |
| `documents/crypto/recovery.js`, `recovery-params.js` | The code, Argon2id, anchor and sealed wraps, restore with chain proof and short-restore reporting. |
| `documents/crypto/index.js`, `selftest.js` | The public API (import lazily); the self-test for any environment. |

Shares libsodium (`messaging/crypto/sodium.js`, pinned 0.7.15), byte helpers, device keys and padding with messaging.

**Verified:**
- `test/documents-crypto-*.test.js` — 104 tests: blob round trips (0 B to 1 MB, exact multiples), every byte of a blob flipped, truncation (including dropping the empty final chunk), reordered/repeated/extra/foreign chunks, PUSH/REKEY tags, a full-size final chunk, size ceilings; wraps refusing every other context; typed contexts; folder names; the keyring with planted, duplicated and missing rows; grants (every field, removed devices, low-order keys, a sealed box made for elsewhere); the recovery code (every single typo and neighbour swap caught), params bounds, restore (full, short, forged seals, a fake chain reaching the anchor's version, two conflicting chains, the known limit); statements (identity vs device key, every field, generation); metadata (allowed types, invisible characters, prototype keys, padding).
- **22 planted bugs**, one per rule, each re-introduced and caught by at least one test.
- `npm run qa:documents-crypto` — the self-test in headless Chromium through Vite (also run by vitest).
- **Not verified:** the iPhone's WebKit (step 3, from the page's ⋯ menu).

---

## 17. Independent review (2026-11-03)

A separate agent that hadn't seen the code being written attacked it against this design, confirming each finding with a script.

**Found correct:** the blob framing (header, file id and part bound in; reorder/drop/repeat/extend refused; chunk-size bounds before decrypting), the wrap format, the keyring walk (no cycles, a removed device can't learn a newer key from old-key rows), grant signatures and the sealed-context check, low-order key checks, the code's entropy and check value, anchor and sealed bindings, metadata rebuilding.

**Fixed (each has a test that fails when the fix is reverted):**
1. *(P0)* Removal relied on the server's `revoked_at`; a removed device's certificate still verifies, so it could sign its own recovery key or grants and receive future vault keys. → Identity-signed **vault settled** statements carry the removed devices; grants refuse them; the recovery key is identity-signed (§3.4).
2. *(P1)* A removed device that kept the anchor's key, with the server, could make restore return its key. → A new recovery code is required on removal; restore refuses two different chains that both reach the anchor. The remaining case (legitimate rows withheld) is tested as a known limit.
3. *(P1)* A server could silently shorten a restore (drop, duplicate or withhold rows). → Restore reports `newestOffered`, `complete` and `rejected`; duplicates no longer break the chain; no re-print after a short restore.
4. *(P1)* After rotation, a removed device could add documents under the old key. → Rows below the settled version are refused (`rowVersionAllowed`).
5. *(P1)* Any type string was accepted, so an HTML/SVG document could run script in a viewer. → Fixed list of types; the viewer must also set the type itself (step 4).
6. *(P1)* An old recovery key kept working after a re-print. → A signed generation; devices refuse lower ones.
7. *(P2)* One duplicate old-key row blocked the whole keyring. → Every row per version is tried.
8. *(P2)* Context fields weren't typed (`"1"` vs `1`). → Field types fixed by name, with a type byte.
9. *(P2)* Old metadata could be replayed. → `rev` and `folderId` inside the metadata; the app keeps the highest `rev` (step 4).
10. *(P2)* The server chose the Argon2 cost at restore. → Capped at the defaults; the error no longer blames the code.
11. *(P2)* Decryption could allocate up to 256 MB and spread thousands of chunks as arguments. → 64 MB ceiling checked first, one buffer, a 16 KB cap for metadata.
12. *(P3)* A full-size final chunk was accepted (two encodings). → Refused.
13. *(P3)* Names allowed direction overrides and invisible characters; the code parser didn't take pasted en dashes; small helper edges; search text unpadded. → All fixed.

**Accepted for now (later work):**
- File keys don't change on rotation or a move between scopes, so a removed device (or, after a move to Personal, the partner's devices) could read later renames of files that existed before. Planned: a move to Personal makes a new copy under a new key; rotation re-keys metadata and text (needs a separate metadata key per file).
- `folder_id` and `deleted_at` on a row aren't authenticated; the app checks `folder_id` against the metadata's `folderId`, and a server can always hide a file (availability is the server's).
- The same "removal comes from the server" weakness exists in **messaging** (sending to a device the server didn't mark revoked) — logged in ISSUES.md.

---

## 18. Step 2 — what's built (2026-11-03)

**Live in Supabase:** `migrations/2026-11-03-documents.sql` — `doc_vaults`, `doc_device_boxes`, `doc_vault_grants`, `doc_vault_keys_old`, `doc_vault_settled`, `doc_recovery_keys`, `doc_recovery_wraps`, `doc_folders`, `doc_files`, with row security, guards and column grants. Applied by the owner's OK (additive part, then revokes, then grants); recorded in `schema_migrations` (20261103120000). Checked afterwards: row security on all nine tables, no anon access, no TRUNCATE for signed-in users, updates limited to named columns, the trigger functions not callable, `doc_scope_allows` not callable by signed-in users. The security advisor lists the four `doc_` helper functions as callable by signed-in users; that's intended (row security uses them; each answers only for the caller's own scopes).

What the tables enforce (the devices still prove everything that matters):
- A scope's rows are visible only to who may hold it: Personal to its owner, Household to the group's members. Coworkers and strangers see nothing.
- Vault versions only move up by one; a row's id and scope never change; a file's folder must be in its scope; one Receipts folder per scope, which can't be deleted.
- Grants only from a member's own live device, to a live device whose owner may hold the scope. Recovery keys only replaced by a higher generation.

**Code** (`documents/`):
- `server.js` — the only door to Supabase.
- `vaults.js` — create (phone), open, grant new devices, rotate, remove a device (phone; requires a new code), recovery code, restore (re-keys under the new phone's identity and prints a new code; a short restore makes no new code).
- `storage.js`, `s3-presign.js` — the storage adapter and SigV4 presigning (matches AWS's worked example).
- `supabase/functions/doc-storage/index.ts` — signs URLs after checking the caller may use the scope; sizes pinned on uploads; app-only CORS; kill switch. **Not deployed** until the R2 keys exist.
- `messaging/account.js` gained `signers()`: this device's signing key and, on the phone, the identity key, for Documents' signatures.

**Verified:**
- `test/documents-migration.test.js` — 20 access-rule checks against PGlite with the real migration (as the owner, the partner, a coworker, a stranger and anon).
- `test/documents-vaults.test.js` — 14 scenarios with real messaging accounts: Personal and Household created, a linked browser and the partner's phone granted, a forged grant, hidden settled statements, a device-signed settled statement, removal (re-keyed, rows re-wrapped, browser cut off, the partner follows), a removed device's grant after the server un-revokes it, a swapped box key, an interrupted rotation, restore on a new phone (new identity, the partner follows), the old code dead, a wrong code, a swapped recovery key. **7 planted bugs** each caught.
- `test/documents-storage.test.js`, `test/documents-edge-function.test.js` — presigning (AWS vector), the adapter, and the function in Node with Deno stand-ins (scope refusals, junk requests, CORS, kill switch).
- Full suite 3400 passing; build passes.
- **Not verified:** the function on Supabase's runtime, R2 itself (both wait for tonight), anything on the iPhone.

**Still to do in step 2:** R2 bucket + keys (owner, DOCUMENTS_R2_SETUP.md) → deploy `doc-storage` → a real encrypted upload/download round trip.

---

## 19. Second independent review (2026-11-03) — step 2

A separate agent attacked the tables, the vault layer and the storage function, confirming each finding with a script against the real migration.

**Found correct:** row security (strangers, coworkers and anon get nothing; the partner can't see Personal), grants only at a proven version and bound to vault/version/device, removed devices' grants refused even if the server un-revokes them, swapped box keys caught, device-signed statements ignored, hidden statements don't roll a device back, presigned keys strictly `scope/uuid/part`, sizes pinned, privileges.

**Fixed (each has a test that fails when the fix is reverted, 12 of 13 checked by planting the bug back):**
1. *(P0)* The server decided who counts as a Household member and which identity is theirs: a faked reset or an added "member" could receive the Household key or push a key it chose. → **Only verified people are trusted** (the safety-number scan, once between your phones); a changed identity loses trust until verified again. Unverified members get nothing.
2. *(P0)* A junk row inserted first (settled, old key, grant) could take a version's slot and silently stop a rotation. → Surrogate keys (nothing can be "taken"), and every rotation step checks for a row that **verifies**.
3. *(P0)* One unreadable file row stopped a device removal for good. → Unreadable rows are skipped (and stay hidden); removal is resumable even if the device is already removed.
4. *(P1)* A crash after the settled step made rotation loop and pile up versions. → Rotation resumes or finishes; the server's version is only a hint, moved one step at a time.
5. *(P1)* A second removal during an unfinished rotation was dropped. → It joins the rotation.
6. *(P1)* One member's statement could remove the other's devices or lock them out for good. → Removals are per signer; a higher version without a grant only makes a device wait (it keeps its keys).
7. *(P1)* Restore could be talked out of re-keying (the server's version number), and never actually removed the old devices. → "Short" comes only from the recovery chain; every old device of yours (removed ones included) is listed in the new settled statement.
8. *(P1)* The recovery generation could be pushed to the top, blocking new codes; deleted wraps crashed restore. → Generation moves up exactly one; restore reports "not covered".
9. *(P2)* Members could hard-delete files and blobs and each other's grants. → No hard deletes (Recently deleted, purge after 30 days via `doc_purge_file`); blobs only deletable after that (`doc_blob_deletable` in the function); grants withdrawn only by their granter or recipient.
11–14. *(P3)* Author and time are set by the database; the Receipts folder is checked on insert; the function no longer answers `null` origins or any localhost port, and junk items get 400; box keys are visible only to household members.

**Logged, not fixed here:**
- *(P1, finding 10)* A removed device's Supabase session keeps working until it expires — the enabler behind several findings above, now survivable but still a nuisance. ISSUES.md, with options (gated: auth).
- The "changed identity" check is redundant while verification is required (messaging already unverifies a changed key); kept as defence in depth.

**Database (applied 2026-11-03, the owner's OK):** this session can't run a `DROP`, so the first (empty) tables were **moved aside with renames** (`2026-11-03c-documents-v1-aside.sql`: tables, indexes and functions get a `v1_` prefix; all access to them revoked), then `2026-11-03b-documents-v2.sql` was applied **without its DROP lines**. Checked afterwards: row security on all nine tables, the right triggers on each, no hard deletes for signed-in users, nothing for anon, helper functions callable only as intended. Recorded in `schema_migrations` (20261103190000). The empty `v1_doc_*` leftovers were **dropped on 2026-11-03** (`2026-11-03d-documents-v1-drop.sql`, schema_migrations 20261104043500).

**Storage (2026-11-03):** the R2 bucket `liv-documents` exists (made with the Cloudflare connector; Standard, private). The `doc-storage` function is **deployed** to Supabase (JWT check off at the gateway because the function checks the caller itself through `doc_can_access`; that also lets the browser's CORS preflight through). It answers "not configured" until the four `DOC_S3_*` secrets are set.

**Decided (owner, 2026-11-03): verification is required.** Household sharing needs you and the partner to **verify each other once** (scan the QR between your phones, the same check messaging offers). Messaging only *prompts* for it; Documents *requires* it, because otherwise the server could slip in a key. The pages must lead an unverified member to that scan (Household shows "Verify with the partner to share" instead of her files). Decision 10 in §0.

**Storage checked live (2026-11-03):** with the secrets set, from the production site as the owner: 401 without sign-in; a 200 KB PUT to R2, GET back byte for byte, DELETE, then 404; another person's scope 403; an upload whose size differs from the signed one doesn't go through. The R2 CORS policy and bucket key are therefore right. Step 2 is done.


---

## 20. Steps 3–4 — the pages (2026-11-03)

Built everything in steps 3 and 4 that runs in the web view; the **Face ID Keychain item** (native) is still to do and is the one thing that needs a TestFlight build before the pages can ship.

**Built:**
- `documents/ui.js` (`mountDocuments(root, deps)`), loaded lazily the first time the page opens. Watch's shell: the folder sidebar (a ☰ drawer on a phone, a rail on a laptop), a search head with + and ⚙, files as a list (thumbnail or a type label, date, page count, size, folder, who added it).
- **States:** no messaging keys → "Open Messages" (setup, linking and verification stay in Messages); vault missing → set up (phone) or "set it up on your phone first" (browser); waiting for the key → "Check again", plus a verify note in Household and the recovery-code restore on a phone; removed; error.
- **Setup:** creates the vault and the starting folders (decision 7). Personal shows the **recovery code** right away (8 groups of 4; Print on a laptop, the share sheet's Print on the iPhone, since its web view ignores `window.print()`).
- **Adding:** + (file picker) and drag-and-drop; type checked against the allowed list (SVG/HTML refused with the reason); 60 MB cap; image thumbnails made on the device; PDF page count.
- **Viewing:** images and PDFs from a local decrypted copy (`blob:`, type from the metadata's fixed list); text shown as text; anything else → Share. **Share** uses the share sheet (iPhone) or a download (laptop).
- **Editing:** name, folder, document date, tags; delete → Recently deleted (30 days) → Put back; folders add / rename / remove (not Receipts).
- **Banners:** an unverified household member (decision 10), "make a new recovery code" after a removal, a device removed in Messages that still holds a key ("Lock it out" re-keys), storage at 7 GB.
- **Settings (⚙):** storage used, new recovery code (phone), your devices with Remove (phone; re-keys and makes a new code).
- **Sharing the key:** every open on a device that holds a vault grants it to trusted devices still waiting (the partner's phone once verified, a newly linked browser). Nothing polls.
- app.js: `showDocumentsApp`, the menus (Resource group: Finance, Shop, Documents), `#documents` routes, Household and Personal in `VIEW_PAGES`, switching view swaps the vault, sign-out deletes the `live-documents` store with messaging's.

**Fixed while building:** a member who opened Household *before* the two of you verified never published her box key, so your phone had nothing to grant to afterwards. `vaults.open` now publishes this device's box key on every first visit (test: "a member who opens before verifying…", fails without the fix).

**Verified:**
- `npm run qa:documents-ui` — **56 checks** (after the review below) in Chromium with three profiles (the owner's phone, the partner's phone, the owner's laptop) against PGlite with the real messaging + Documents migrations and row security, and a stand-in for doc-storage with the same access checks: the flow above end to end, plus the object store holding only ciphertext, no readable names in the database, markup in a text file shown as text, the partner refused links to the owner's Personal, fits 390 px and 360 px, no page errors.
- Unit suite 3425 passing; build passes; boot check passes; the real app's landing menu opens Documents (local dev mode says "Sign in", as expected).
- R2 itself was checked live in §19.
- **Not verified:** anything on an iPhone (the share sheet, the PDF frame in WKWebView, confirm/prompt dialogs), the real Supabase over the network for the pages (the stand-in runs the same SQL).

**Still to do:** Face ID Keychain item (native) → TestFlight → scanning (step 5) → receipts hook (step 6) → the batched Netlify deploy (step 7, the owner's OK).

### Third independent review (2026-11-03) — the pages

A separate agent attacked the pages (ISSUES.md has each entry). **Fixed**, each with a check that fails when the fix is reverted:
1. *(P0)* An upload of several files started in Personal could finish in Household (the page re-read the current vault per file). → Every action keeps the vault it started in; switching view clears the old vault's busy note.
2. *(P1)* Each thumbnail re-read the whole file table (egress grew with the square of the file count). → Opening and thumbnails reuse the listed row; at most 3 thumbnails load at a time.
3. *(P1)* A vault created after a recovery code existed was never covered by it; a new code made while the phone waited for a vault left that vault reachable by neither code. → Personal setup always makes a code, Household setup makes a new one if a code exists, and a new code is refused while this phone waits for a vault.
4. *(P2)* Older loads could redraw the other vault; text documents emptied on redraw; a failed refresh left the busy note. → Fixed.
5. *(P2)* The code could be dismissed without the re-type check (§3.5). → Two random groups must be re-typed.
6. *(P2)* The browser test skipped the risky paths. → Added a mid-upload view switch, removal + new code, the removed laptop locked out, the partner following, restore from the code on a new phone, a second device's thumbnail.

**Decided and built (the owner chose to build it, 2026-11-03):** Household didn't come back to a new phone of the owner's from the partner's devices without the code. A new phone has a new identity, so the old "settled" statement no longer verifies, and the partner never signs one. §3.5 promises Household survives through either person's devices. The fix changes who signs what in the vault layer (the partner's phone would sign statements the owner's new phone trusts once they re-verify). Today Household comes back from the owner's code (both vaults are covered).

**Lost phone, built (2026-11-03):** every phone that opens a vault it holds signs a *settled* statement for that version if its identity hasn't yet (an **endorsement**, with its own removals only, so it can't remove the other person's devices). When the owner's new phone (new identity) and the partner re-verify, the new phone proves the version from her statement, takes her phone's grant, and at once **re-keys** the vault, removing every device of the owner's not certified by his new identity that still holds the key (the lost phone, its browsers), then asks for a new recovery code. Personal still needs the code. If the code is lost too, making a new one that leaves Personal out needs an explicit OK, because the old code stops working.
After a review (ISSUES.md, 2026-11-03): the re-key is marked pending in the same write as the key and finished on the next open if anything fails; it removes every device not certified by the new identity, whatever the server lists; and it only runs when the server shows nothing above the proven version.
**Behind:** if the owner had changed Household's key just before losing the phone and the partner hadn't opened it since, the new phone can't prove the newest version from her. A re-key would then fork the version, so nothing is re-keyed or added and the page asks for the recovery code, which reaches the newest key. Without the code, Household stays usable on the partner's devices but not on the owner's new phone (open question for the owner).


---

## 21. The lock — Face ID on every open (2026-11-03)

**Built (decision 6, §8):**
- `ios/App/App/DocumentsLockPlugin.swift` ("DocumentsLock", registered in `MainViewController`, in the Xcode project; `NSFaceIDUsageDescription` added): one random 32-byte key in the Keychain with access control `.userPresence` and `WhenPasscodeSetThisDeviceOnly`. Reading it is the Face ID prompt (passcode as fallback); a fresh `LAContext` with no reuse window, so every read asks. No passcode on the phone → "Set a passcode to use Documents".
- `documents/ui.js`: on the iPhone, Documents' own store (vault keys, box key, cached names, thumbnails) is encrypted with that key. The store is opened only after unlocking and **forgotten on leaving the page or the app going to the background** (keys dropped, thumbnails revoked, the open document closed). The locked screen shows the page's title only: no names, no counts. Cancelling leaves it locked with an Unlock button.
- A recovery code on screen when the app goes to the background is kept in memory and shown again after unlocking (it's already in force; losing it unseen would be worse).
- **If the Keychain key is lost** (passcode turned off, app data cleared): the store starts empty and the phone publishes a new box key in place of its old one (`ensureBox` replaces its own row, which row security allows). It then gets its vaults back from another device holding them, or from the recovery code. Test: "a phone whose Documents store was reset…".
- **Web / laptop:** unchanged — no lock yet (open point 1 in §15: passkey with Touch ID where supported). The store there uses the browser's non-extractable key, as messaging's does.

**After a review (ISSUES.md, 2026-11-03):** a lock no longer cuts off a running upload or edit (it finishes, then the store closes); leaving while Face ID is up closes what that unlock opened; only a failed decryption resets the store; the page's markup is emptied on lock; a cancelled prompt leaves no database connection open.

**Verified:** `qa:documents-ui` (now 67 checks) drives the page with a stand-in for the plugin: each open after leaving asks again; going to the background locks with no names left on the page; cancelling stays locked; Unlock opens; the vault keys in IndexedDB decrypt with the Face ID key and not another; a lost key leads to "waiting" with the recovery code offered. Unit suite 3433, build, boot check pass.
**Not verified:** the Swift itself (no compiler here; the iOS compile check runs on the pull request) and anything on an iPhone: the real Face ID prompt, passcode fallback, `visibilitychange` firing on background in WKWebView. That needs the TestFlight build.


---

## 22. Scanning (step 5, 2026-11-03)

**Built:**
- `DocumentScannerPlugin.swift` gains a PDF mode, `scan({ pdf: true, … })`: Apple's document camera, **up to 30 pages** (receipts stay capped at 10), joined on the phone into one PDF (`UIGraphicsBeginPDFContextToData`, a page per image, JPEG inside, longest side 2000 px). It returns `{ pdf, pageCount, thumb, pageText }` and no page images. Nothing goes to Photos or the disk; the text is read on the phone (Vision, as receipts already do).
- `documents/ui.js`: a **Scan** button on the iPhone (not in a browser), next to +. The scan is named "Scan <date>", dated today, put in the open folder, encrypted and uploaded, then **opened straight away** so it can be renamed and filed. The page text is kept encrypted with the file (`text` part) for search later. Tracked like an upload: a lock while the camera is up doesn't lose the scan.

**Verified:** `qa:documents-ui` (72 checks) with a stand-in camera: the options sent (PDF, 30 pages, text), the scan opening ready to rename, listed in the open folder with its page count, its text stored and decrypted back, no Scan button on a laptop.
**Not verified:** the real camera, the PDF it builds, and memory use at 30 pages: the TestFlight build.
**Search inside the text (built 2026-11-03, later the same night):** typing two or more letters also searches the text read from scans. Each file's text is fetched once, 3 at a time, and kept on the device (in the locked store) for the next search. qa: "lease agr" finds the scan. **Not done:** the review sheet from §9 (rename and folder are done in the viewer right after the scan).


---

## 23. Receipts hook (step 6, 2026-11-03)

**Decided (owner, 2026-11-03): "file next time I open".** A receipt scan never asks for Face ID. Its pages wait in this device's **receipts outbox** and are filed into Household › Receipts the next time Household Documents is opened.

**Built:**
- `documents/outbox.js`: the outbox, its own IndexedDB store `live-documents-outbox`, encrypted like messaging's: the iPhone's Keychain key, or the browser's non-extractable key. It is not behind Face ID, so a scan never prompts. It is bounded: 100 receipts, 80 MB and 60 days, oldest dropped first.
  - `jpegsToPdf` joins a multi-page receipt's JPEGs into one PDF, embedding each page as it is.
  - `receiptLabel` names it "<store> · <purchase date>" from the scan receipt the app read within minutes of it, else "Receipt · <date>".
  - `fileReceipts` removes an entry only after it's stored.
- app.js: `scanReceiptFromHeader` (the header scanner's camera and photo routes) also queues the pages, only for someone in a household with Documents on; best-effort, never in the scan's way. Sign-out deletes the outbox with the other stores.
- `documents/ui.js`: opening Household files whatever is waiting (tracked, so a lock mid-way loses nothing), tags it "receipt", and shows "N receipts filed in Receipts".

**Verified:**
- `test/documents-outbox.test.js` (8): the bounds, names (never from an emailed receipt or another day), each PDF object found where the cross-reference table says, one PDF for JPEG pages and one document per page otherwise, nothing lost when filing fails.
- A PDF built from real JPEGs opens in pypdf in strict mode: 2 pages at the images' sizes, RGB and greyscale.
- `qa:documents-ui` (75 checks): a queued two-page receipt filed on opening Household, named from the receipt's read, 2 pages, out of the outbox, opens.

**Not covered:** receipts that arrive by email, browser extension or share sheet. Those have no scan, and their images (where any) live in the receipt stores, as §7 says. Receipts scanned in Finance's own receipt flow, if it doesn't go through the header scanner: check when the receipts ledger work starts.

**After a review (ISSUES.md, 2026-11-03):** filing runs one at a time (Web Locks across tabs) and picks its document ids before uploading, so nothing is filed twice, even after a crash. Each receipt is filed only into the household it was scanned in. One bad receipt no longer blocks the rest (dropped after 5 attempts). Photo-library pages stay separate images (a PDF would ignore their rotation). The scanner builds the PDF a page at a time to keep memory down at 30 pages.
**Worth knowing:** every image sent through the header scanner is kept in the shared Household › Receipts, including a photo picked by mistake. Delete it there (Recently deleted, 30 days).

**TestFlight (2026-11-03, the owner):** "seems to be working well" on the build with everything above (run 41767628047, commit 169d27a). Not yet reported item by item: Face ID re-lock on app switch, a 30-page scan, restore from the recovery code, the partner's side.


---

## 24. The "left for later" list (2026-11-03, late)

**Decisions (owner, 2026-11-03):** web lock = **passkey, real encryption**; removing a device = **sign out all other sessions**.

**Built:**
- **Sign out other sessions.** Removing a device (in Messages or Documents), resetting Messages, a restore from the code, and the lost-phone re-key also call `supabase.auth.signOut({ scope: "others" })`. That revokes every other Live session's refresh token; their current access token runs out within the hour. The confirm text says the other devices sign in again once. No function and no deploy: it's Supabase Auth's own endpoint.
- **Apple's viewer on the iPhone.** The viewer's **Open** shows the decrypted file in Quick Look (`AttachmentPreviewPlugin.openData` with `sensitive: true`): up to 40 MB (the bytes cross the bridge as base64), every PDF page, Word/Excel/PowerPoint. The check that the app is active, the write and the viewer appearing happen in one step on the main thread; a request while the app isn't active is refused and nothing is written. The temporary copy is written with complete file protection. It's deleted when the viewer closes, and the viewer is closed (without animation) the moment the app stops being active: the app switcher, Control Centre, a call, the background. So the switcher's snapshot never shows it. Leftover copies are cleared at launch. Needs the TestFlight build.
- **Recently opened files are kept** encrypted in Documents' locked store on the device (`documents/blob-cache.js`): 20 MB per file, 200 MB in all, counted as the bytes the store holds; least recently opened dropped first. A damaged copy is downloaded again. Purging a file drops its copy. Blobs never change once stored, so a kept copy is never stale.
- **The web lock** (`documents/web-lock.js`). In a browser, ⚙ offers **Lock with a passkey**. It makes a passkey (Touch ID or Windows Hello) with the WebAuthn PRF extension. HKDF over its PRF output is the key for Documents' store in that browser, a separate database (`live-documents-pk`). Turning it on moves the store there and deletes the old one; turning it off moves it back.
  - Every open asks, like the iPhone: leaving the page or the tab going to the background locks it.
  - Kept in plain storage: only the credential id and salt (not secret).
  - A browser without PRF or a platform authenticator isn't offered it. There's no password fallback, because Live signs in by email code or Google.
  - A deleted passkey: "Start over on this browser" deletes the locked copy. The keys come back by grant from the phone.
  - Sign-out deletes the locked store and the setup.
  - The setup is saved only once the store has been copied under the new key, and before the old one is deleted (turning off: forgotten before the locked one is deleted). So a stop at any point leaves one whole store that the setting points at. A failed copy deletes the half-made one, and unlocking deletes a leftover of the other kind.
  - Another open tab lets go when the store moves or is deleted: it shows the locked screen, and every unlock reads the setting again.

**After the review (owner, 2026-11-03):**
- **Keep data when signed out remotely.** Only the **Sign out** button wipes a device (`live_signed_out_explicitly`, `signOutWasExplicit` in auth-account-reset.js). A device signed out by another one, or whose session simply ended, keeps its Messages and Documents keys and copies; signing in again opens them. Without this, removing one device would have wiped every other one.
- **The phone asks first.** A device that comes back with a new box key (its Documents store was reset, e.g. "Start over on this browser" or cleared site data) gets the vault keys again only after someone taps **Allow** on a banner on a device that holds them ("Your Laptop had its Documents reset on that device. Give it the keys again?"). Each device remembers the box key it last granted to (`boxesSeen`); `pendingApprovals(scope)` lists the ones waiting. A newly linked device is granted with no question, as before. Without this, anyone at an unlocked laptop could skip the passkey lock by resetting it.

**Verified:**
- `qa:documents-ui`, 90 checks. They now cover:
  - the passkey lock in Chromium with a virtual authenticator that does PRF: on, the store moved and the old one deleted, a lock on leaving, the passkey asked again on return (sign count up), no key kept beside the store, off and back;
  - Quick Look getting the decrypted PDF as a protected copy (and no Open button in a browser);
  - sign-out of other sessions after a removal and after a restore;
  - a second tab: turning the lock on with it open still deletes the unlocked store, and that tab shows the locked screen (caught when planted).
- `test/documents-web-lock.test.js` (10): the same key every unlock, PRF only enabled at creation, nothing saved until `commit()`, no PRF refused with nothing kept, cancel, the key never in plain storage, HKDF, no IP-address relying party, another browser's passkey can't unlock. The fake authenticator answers only for its own credential and relying party, and requires user verification.
- `test/documents-blob-cache.test.js` (5) and `test/documents-library.test.js`: a second open uses the kept copy, a damaged copy is downloaded again, purging drops it, least recently opened go first, stored sizes.
- `test/documents-vaults.test.js`: a reset browser waits for Allow; a new one doesn't (caught when planted). `test/auth-account-reset.test.js`: only an explicit sign-out wipes.
- Unit suite 3468, `qa:messaging-ui`, build, boot check.

**Not verified:** Touch ID on a real Mac or Windows Hello; Quick Look on the phone (TestFlight). The browser pages, and so the web lock, need the deploy.

**Looked at, not built:**
- Emailed and browser-extension receipts have no images to file (text only).
- Share-sheet order screenshots are read by `share-receipt` and not kept anywhere. Keeping them would need the share extension to hand them to the app (an App Group handoff, then the outbox): a question for the owner.
- The home server waits for the hardware.

## 25. The Document page: everyday documents, with the Safe inside (2026-11-04)

**Decisions (owner, 2026-11-04):**
- The page is called **Document** (was Documents). It holds **everyday documents**, and a **Safe** inside it for private papers.
- **Everyday documents are kept like the rest of Live:** protected by sign-in and row security, readable by the server, not encrypted on the device. They open at once on any signed-in device: no Face ID, no device linking. This also leaves room for editing together and for search and AI features later.
- **The Safe is what was built before** (§1–24): end-to-end encrypted, Face ID on every open. **One in each view:** a Household Safe shared with the partner, and a Personal Safe.
- **Receipts are everyday documents** and are filed straight after a scan.
- **What starts where:** the Household Safe holds IDs & Records, Insurance and Medical. Everyday Household holds Receipts, Home and Vehicles. The Personal Safe holds Work and Personal; everyday Personal starts empty.
- **Later:** a word processor, spreadsheets and slides inside Document. Every everyday file has a `kind` (`file` now; `doc`, `sheet`, `slides` reserved). An editor's content will be the file's `content` part like any other.

**Data** (`migrations/2026-11-04-documents-everyday.sql`, applied 2026-11-04 with the owner's OK and recorded as `20261105020500 documents_everyday`):
- `doc_pfolders` (id, scope, name, kind `user|receipts`, sort, created_by, dates). Starting folders are made on first open.
- `doc_pfiles` (id, scope, folder_id, kind, name, mime, doc_date, tags, page_count, body_text, parts `content|thumb`, size, source jsonb, backend, added_by, dates). `body_text` is the text read from scanned pages, used for search; it is never in the list read.
- Access works as in the Safe's tables: `doc_can_access(scope)`, so only Household members (or only you, for Personal). There is no DELETE: Recently deleted for 30 days, then `doc_ppurge_file` / `doc_ppurge_folder`. Authors and scope are fixed by a trigger, and Receipts can't be removed.
- `doc_usage_all(scope)` counts the Safe and everyday documents together, for the 7 GB note.
- Files live in the same R2 bucket under `p/<scope>/<file>/<part>`. `doc-storage` (redeployed 2026-11-04, version 6) signs them for items with `tier: "everyday"`. Deletes are checked with `doc_pblob_deletable`. Requests without a tier are the Safe's, unchanged.

**Code:**
- `documents/everyday.js` is the data layer. It has the same calls as the Safe's library where they overlap, so the receipts outbox files into either.
- `documents/page.js` is the page. The Safe is loaded only when opened, mounted in its own box that stays between visits, and locked (`hide()`) when left.
- `documents/common.js` holds the shared helpers. It loads no encryption code, so everyday documents open without libsodium.
- `documents/ui.js` is now only the Safe: its new starting folders, no receipt filing, and the move out (below).
- app.js `showDocumentsApp` mounts `page.js`. `fileWaitingReceipts(scope)` files the outbox into everyday Receipts right after a scan and again on each open.

**Moving out of the Safe:** only a device holding the keys can read Safe files, so the move is done in the Safe when someone asks. A Household Safe that still has documents in Receipts, Home or Vehicles shows "Move them".
- Each file is read and added to the same everyday folder, with its name, date, tags and scanned text. Its `source.safeId` lets a second run skip it.
- Only then does the Safe copy go to the Safe's Recently deleted.
- A file that fails stays in the Safe. Empty moved folders are hidden in the Safe; the Safe's old Receipts folder can't be deleted, so it is hidden instead.

**Verified:**
- `test/documents-everyday-migration.test.js`: access rules for the owner, his partner, a coworker, a stranger and anon.
- `test/documents-everyday.test.js`: folders, add/open, `p/` storage, search in the database, edits, Recently deleted and purge, receipts through the outbox, and the file-type list matching the Safe's.
- `test/documents-edge-function.test.js`: the everyday tier, its parts, and its delete check.
- `qa:documents-ui`, 110 checks:
  - Household opens on Receipts / Home / Vehicles / Safe with no Face ID.
  - Uploads are stored as they are under `p/`.
  - Quick Look opens files as not sensitive.
  - A Shop receipt is filed as one PDF.
  - Search finds a scan by its page text.
  - The partner sees everything at once, without Face ID.
  - The Safe asks for Face ID and shows its own folders.
  - Move-out moves 3 files, hides the empty folder, and leaving the Safe locks it.
  - The page fits 360 px.
- Live database: row security on, no anon access, no DELETE, recorded in the migration history.
- Unit suite 3486, build, boot check, `qa:page-groups` 48/48 (its Personal list was stale on main: no Documents, "Mail").

**Not verified:**
- The live `doc-storage` signing everyday links: this session can't reach Supabase over HTTP. First use on the phone checks it.
- Face ID and scanning on the phone, which need a TestFlight build.
- The web pages, which need a deploy.


## 26. Business Document and "which page?" at Scan (owner, 2026-12-05)

- **Business gets Document.** The Business view lists Document beside its Calendar. Its
  scope is the business space's id (live_spaces), so its papers are the space's, not the
  household's. `doc_scope_allows` (behind `doc_can_access`, which every doc_ policy, the
  doc-storage function and the realtime policies ask) now also lets a space's members use
  the space id — migration `2026-12-05-documents-business.sql`. Household and Personal
  rules are unchanged; a business member outside the household still sees nothing of it
  (test/documents-everyday-migration.test.js, "business documents").
- **Everyday only, for now.** Business has a Receipts folder, no starting folders, and **no
  Safe**: the Safe's device grants are made for household members.
- **Scan asks which page.** Receipt → "Which page is this receipt for?" (one button per
  view the person has, the page on screen first and marked). Household: as before.
  Personal: the receipt arrives as a Personal purchase (the choice rides on the device's
  receipt queue item until the read lands) and its photo is filed straight into Personal ›
  Receipts. Business: there are no Business books, so it's filed only as a document in
  Business › Receipts and never reaches Finance. Document → the old Library choice is now
  **Page** and includes Business. Tax forms still file themselves into Household.
- Known edge: a Personal pick is remembered on the scanning phone; if another device
  happens to pick up the read first, that receipt lands as Household's.

## 27. Everyday page: Scan out, Add into the sidebar, sort and filter (owner, 2026-12-12)

- **No Scan button on the everyday page** — the tools panel's Scan covers it (it asks which page a scan goes to, §26). The Safe keeps its own Scan button.
- **The + button's menu moved into the sidebar** as an **Add** section after the folders (New document, New spreadsheet, Upload a file, Import a Word / CSV / Excel file, Import from Google), and the + button went.
- **A sort-and-filter button** took the +'s place. Sort: Date, newest first · Date, oldest first · Recently added · Name. Show: Everything · Documents · Spreadsheets · PDFs · Images. **Receipts default to date, newest first** (the receipt's date, else the document date, else when it was added); other folders keep the old order (Recently added). The sort is remembered per folder on the device; the filter lasts the visit.
- **Phone drawer:** the ☰ stays visible above the open drawer, so tapping it again closes the drawer without picking anything.

## Decision history (moved from .claude/agents/documents.md 2026-12-15)

The documents agent's decision notes and rules as they stood on 2026-12-15, moved here verbatim (its original section headings kept). The agent now keeps a short map and the rules that still constrain a change.

The agent's description line before the move:

description: Use for changes to the Document page — everyday documents (kept like the rest of Liv, doc_pfolders / doc_pfiles, documents/page.js + everyday.js) and the Safe inside it, the end-to-end encrypted part for private papers in Household (shared) and Personal (the owner only): the crypto core in documents/crypto/, the doc_ vault tables, the storage adapter (Cloudflare R2), scanning, viewing, sharing, the Receipts folder, and the planned editors (doc / sheet / slides).

## Read first
- **DOCUMENTS_DESIGN.md** — every decision (owner, 2026-11-03), the key layers, file
  format, data model, cost budget and build order. Don't reopen a decision there;
  ask the owner.
- **MESSAGING_DESIGN.md** §3 — Documents builds on messaging's devices (device keys,
  certificates verified against pinned identities, QR linking).
- Root **CLAUDE.md** (no polling loops on Supabase; migrations are gated; every
  deploy needs the owner's OK) and **ARCHITECTURE.md**.

## Decisions (owner, 2026-11-03 — see DOCUMENTS_DESIGN.md §0)
- **Two pages:** Household Documents (shared) and Personal Documents (the owner only).
- **Business Document (owner, 2026-12-05):** a third, everyday-only page in the Business
  view, scoped to the business space's id (`documentsScopeForView`, kind `business`);
  `doc_scope_allows` lets the space's members in (`migrations/2026-12-05-documents-business.sql`).
  It has a Receipts folder but **no Safe** (the Safe's device grants are household-only).
  Scanned receipts are filed into the page picked at Scan (`receiptFilingScopes`).
- **Recovery:** a printed recovery code for Personal; Household is also backed up by
  the other person's devices. The partner already has the TestFlight app.
- **Receipts:** every receipt image is kept, encrypted, in Household › Receipts.
- **Sharing outside the app:** the iPhone share sheet only (no links in v1).
- **Storage:** Cloudflare R2 behind an adapter, records in Supabase; a home server in
  about two years. **No new cost until then** (warn in Settings at 7 GB).
- **Face ID on every open** of either page, no grace period.
- Starting folders: Household — Receipts, IDs & Records, Home, Vehicles, Insurance,
  Medical; Personal — Work, Personal. Receipts can't be removed.
- Layout: Watch's shell; files as a list (thumbnail, date, page count).
- Web/laptop add documents by upload and drag-and-drop; scanning is the phone's job.
- **Lost phone (owner, 2026-11-03: build it):** Household comes back to the owner's new
  phone from the other member's devices. Every phone ENDORSES the version it holds (an
  identity-signed settled statement, own removals only). The owner's new phone (new
  identity), once re-verified, proves the version from it and takes her grant; it then
  re-keys at once (`rekeyPending`, saved with the key, cleared when the rotation
  ends), removing every device of his not certified by the new identity — never
  based on the server's grant rows. The trigger is "key from someone else's grant +
  settled rows under MY user id that my identity can't verify" (her normal first open
  has none). If anything on the server is above the proven version, the vault is
  BEHIND: no re-key, no adding; the page sends him to the recovery code (a re-key
  would fork the version). After the re-key the banner says to use the OLD code for
  Personal first. A new code that leaves out a vault this phone can't open needs an
  explicit OK (`allowWaiting`).
- **Household needs verification** (decision 10): keys go only to people verified with
  the QR scan; keep `requireVerified` on, and the pages lead an unverified member to the scan.

## Crypto core rules
- The app imports **only `documents/crypto/index.js`**, lazily, after `loadSodium()`.
- **Never hand-roll a primitive.** libsodium comes from `messaging/crypto/sodium.js`
  (pinned 0.7.15). Shared helpers (`bytes.js`, `keys.js`, `padding.js`) are
  messaging's; a change there is a messaging change too.
  The one other crypto library is **`@noble/post-quantum`** (pinned 0.8.0), used only
  through `documents/crypto/pq.js` for X-Wing (ML-KEM-768 + X25519); its test rebuilds
  X-Wing from the two halves to check the library.
- **Post-quantum vault keys (owner, 2026-12-09; PQ_MIGRATION_DESIGN.md).** Every device
  has a hybrid X-Wing key beside its box key (`doc_device_kems`, signed by the device,
  bound to its box key). A device with a valid hybrid key is granted **only** by hybrid
  grants (`doc_vault_pq_grants`); once it opens one at its version it deletes its own
  classic grants. A device that once showed a hybrid key and now shows none waits for
  an Allow (no quiet downgrade). The recovery sheet gets a hybrid key with each new code
  (`doc_recovery_kems`, identity-signed at the generation; newer keys go to
  `doc_recovery_pq_wraps`); an older code keeps working and the phone suggests a new
  one. Classic tables stay readable so older builds work during the switch. Messaging
  (PQXDH) and Liv's memory facts are still X25519-only — later steps.
- Every wrapped value names its **context** (vault, scope, file/folder id, key
  version) — never wrap without one.
- **Trust = me + VERIFIED people** (safety-number scan) whose identity hasn't
  changed. A member list or identity from the server adds no one: unverified or
  changed people get no grants, and their grants and statements are ignored.
- **Rows can be duplicated by anyone with write access** (surrogate keys): always look
  for a row that verifies, never one that merely exists. Removals are per signer
  ("user:device"); a statement never deletes another person's keys; a proven version
  without a grant makes a device wait (old rows hidden), it never wipes it.
- Members can't hard-delete: Recently deleted → `doc_purge_file` / `doc_purge_folder`
  after 30 days; blob deletes are gated by `doc_blob_deletable` in doc-storage.
- **Removal never comes from the server** (`revoked_at` is the server's to fake).
  Removing a device happens on the phone: rotate each vault, sign a **vault
  settled** statement with the identity (cumulative removed list,
  `statements.js`), and **require a new recovery code**. Devices keep the highest
  settled version per vault and the removed list; refuse rows below it
  (`rowVersionAllowed`) and grants to or from a removed device.
- **App-layer duties the core can't do** (top of `grants.js`, `statements.js`,
  `recovery.js`): check signers against certificates / identities verified with
  the **pinned** identity; check a granter may hold the scope (Personal: only its
  owner); pass the expected `keyVersion`, never just the server's newest; keep the
  highest recovery-key generation and metadata `rev` seen; compare a restore's
  version with the vault's and never re-print after a short restore; open
  documents with the type set by the viewer (never a `blob:` page of HTML/SVG).
- Tests: `test/documents-crypto-*.test.js` and `npm run qa:documents-crypto` (the
  self-test in headless Chromium). A crypto change isn't done until both pass and a
  planted bug in the area you touched is caught.

## Modules (step 2, 2026-11-03)
- `documents/server.js` — the only door to Supabase (`createDocumentsServer(transport)`,
  same transport as messaging). Every read names columns and is bounded to one vault
  or scope; nothing loops.
- `documents/vaults.js` — vault keys on this device (`createDocumentsVaults`): create
  (phone), open (grant at the proven settled version only), grantPending, rotate,
  removeDevice (phone; rotates and requires a new code), newRecoveryCode, restore.
  Uses the messaging account's `resolveDevices` (pinned identities) and `signers()`.
- `documents/library.js` — folders and files of a scope (`createDocumentsLibrary`):
  starting folders, add/list/open/thumbnail/search text, rename/tags/date/move (each
  bumps `rev`), Recently deleted (30 days, blobs purged first). Never shows rows below
  the settled version; keeps the highest `rev` per file and refuses older metadata;
  the encrypted `folderId` wins over the row's `folder_id`.
- `documents/storage.js` — the storage adapter: presign → direct PUT/GET/DELETE;
  `memoryObjectStore` for tests; `edgePresigner` for the app.
- `documents/s3-presign.js` — SigV4 query presigning on WebCrypto (AWS worked
  example in the tests). **Copied** to `supabase/functions/doc-storage/s3-presign.js`;
  a test fails if the copies differ.
- `supabase/functions/doc-storage/index.ts` — the Edge Function that signs URLs after
  `doc_can_access` (as the caller). Secrets `DOC_S3_*`; setup in DOCUMENTS_R2_SETUP.md.
- Tables: **LIVE = `2026-11-03b-documents-v2.sql`** (applied 2026-11-03 without its
  DROP lines, after `2026-11-03c-documents-v1-aside.sql` renamed the first, empty
  tables to `v1_doc_*` with all access revoked). Any later change is a new, gated
  migration. The test harness applies v1 then v2.
- `doc-storage` is **deployed** (verify_jwt off: the function checks the caller via
  `doc_can_access`); R2 bucket `liv-documents` exists. Secrets `DOC_S3_*` set by the owner; live round trip (presign → PUT → GET → DELETE, other scope 403) checked 2026-11-03. Tests: `test/documents-pglite-harness.js`,
  `test/documents-migration.test.js` (access rules), `test/documents-vaults.test.js`
  (devices, rotation, recovery, a lying server), `test/documents-storage.test.js`,
  `test/documents-edge-function.test.js`, `test/documents-library.test.js`.

## The pages (steps 3–4, 2026-11-03 — DOCUMENTS_DESIGN.md §20)
- `documents/ui.js` — `mountDocuments(root, deps)`, imported lazily by `showDocumentsApp`
  in app.js. One module draws Household and Personal; `show(scope, { kind, title })`
  picks the vault (Household = `userGroup.id`, Personal = `u-<uid>`), and switching
  view re-shows it. Menus: the **Resource** group (Finance, Shop, Documents); in
  `VIEW_PAGES` for Household and Personal.
- Setup, linking and the verification scan stay in **Messages**; Documents sends
  people there (`deps.openMessages`) rather than duplicating those screens.
- Every open on a device that holds a vault **awaits `grantPending`** (hands the key
  to trusted devices still waiting). No polling: reads on show, "Check again" and
  after its own edits.
- The iPhone web view ignores `window.print()` and pop-ups: Print there goes
  through the share sheet (`save-file.js`).
- Its own keystore is IndexedDB `live-documents` (cached metadata, thumbnails, keys),
  deleted at sign-out with messaging's.
- Tests: `npm run qa:documents-ui` (three Chromium profiles and a second tab against PGlite
  with the real migrations and a doc-storage stand-in; 90 checks). Run it after any page change.

## The lock (decision 6 — DOCUMENTS_DESIGN.md §21)
- iPhone: `ios/App/App/DocumentsLockPlugin.swift` ("DocumentsLock", `nativeDocumentsLock()`
  in native-bridge.js): a `.userPresence`, `WhenPasscodeSetThisDeviceOnly` Keychain key;
  reading it is the Face ID prompt. It encrypts Documents' store (`live-documents`).
- `documents/ui.js` opens the store only after `unlock()` and `lock()`s on `hide()` and
  on `visibilitychange` → hidden. Never keep vault keys, thumbnails or a decrypted
  document past a lock; the locked screen shows no names or counts.
- A lost Keychain key resets the store; `ensureBox` replaces this device's own box row
  and the vaults come back by grant or recovery code. Don't move the box key out of
  the locked store: it opens the grants, so that would bypass the lock.
- Web: the passkey lock (below).

## Scanning (step 5 — DOCUMENTS_DESIGN.md §22)
- `DocumentScannerPlugin.swift` `scan({ pdf: true })` is Documents' mode: up to 30 pages,
  one PDF built on the phone, `{ pdf, pageCount, thumb, pageText }`. The receipts mode
  (no `pdf`) is unchanged and stays capped at 10 pages; it belongs to Shop.
- The Scan button exists only when the scanner does (iPhone). A scan goes into the
  open folder and opens for renaming; its text is the encrypted `text` part.
- **Everyday page (owner, 2026-12-12): no Scan button** — Scan lives in the tools panel
  (it asks where a scan goes). The Safe keeps its own Scan button for now.

## Everyday page layout (owner, 2026-12-12)
- The + button is gone: its items (New document, New spreadsheet, Upload a file, Import
  a Word / CSV / Excel file, Import from Google) are an **Add** section in the sidebar,
  after the folders. On the phone, picking one closes the drawer.
- A **sort-and-filter** button (`data-act=sort`) sits where + was. Sort: Date newest /
  oldest first, Recently added, Name; Show: Everything, Documents, Spreadsheets, PDFs,
  Images. **Receipts default to date, newest first** (the receipt's date, else the
  document date, else when it was added); other folders default to Recently added. The
  pick is per folder on this device (`liv-docs-sort` in localStorage, not synced); the
  filter lasts the visit. The button is accent-coloured when either isn't the default.
- Phone: the ☰ stays visible above the open drawer (drawer padded below it), so a
  second tap closes the drawer without picking anything.

## Receipts hook (step 6 — DOCUMENTS_DESIGN.md §23)
- Decision (owner, 2026-11-03): **file next time I open** — a receipt scan never asks for
  Face ID. app.js `scanReceiptFromHeader` → `queueReceiptForDocuments` puts the pages in
  `documents/outbox.js` (its own store, `live-documents-outbox`, messaging's key, bounded
  100 / 80 MB / 60 days); opening Household Documents files them into Receipts
  ("<store> · <date>" from the receipt's read, one PDF for several JPEG pages).
- An entry leaves the outbox only after it's stored. Sign-out deletes the outbox.
- Other routes file the same way (2026-11-22): Mail's Send to Finance queues the email's
  text as a PDF (`email-receipt-pdf.js`). When two duplicate receipts are merged
  (receipt-duplicates.js), app.js `relinkMergedReceiptFiles` points the dropped receipt's
  file at the kept one with `everyday.relinkReceipt` (updates `source` only), or trashes
  it (Recently deleted) when the kept receipt already has a file. Document shows
  "Possible duplicate" from `receiptInfo().status === "duplicate"` (`.docs-chip.is-duplicate`).

## The web lock, sign-out, Quick Look, cache (DOCUMENTS_DESIGN.md §24)
- **Web lock (owner, 2026-11-03: passkey, real encryption):** `documents/web-lock.js`. A
  passkey's PRF output → HKDF → the key of a separate store `live-documents-pk`; turned on
  and off in ⚙ (`moveStore` copies, then deletes the old database: always pass the source
  and target names). No password fallback (Live has none). Same lock rules as the iPhone.
  The setup is saved (`commit()`) only after the copy and before the old store is
  deleted; another tab lets go on `versionchange` (`storeTakenAway`); every unlock
  re-reads the setting.
- **Removing a device ends every other Live session (owner, 2026-11-03):**
  `deps.signOutOtherSessions` (`supabase.auth.signOut({ scope: "others" })`) after a
  removal, a Messages reset, a restore and the lost-phone re-key.
- **Keep data when signed out remotely (owner, 2026-11-03):** only the Sign out button
  wipes a device's Messages/Documents stores (`signOutWasExplicit`, app.js
  `keepSecureStores`). Never make a remote or expired session purge them.
- **The phone asks first (owner, 2026-11-03):** a device whose box key changed since its
  last grant (its store was reset) is held in `pendingApprovals` until someone taps
  Allow (`grantPending(scope, { approve })`); new devices are granted as before. This
  is what stops a reset from skipping the passkey lock — don't auto-grant it.
- **iPhone viewer:** Open → `AttachmentPreviewPlugin.openData({ sensitive: true })`
  (40 MB cap; active-check + write + present in one main-thread step; closed on
  willResignActive and background). Shared with Mail's attachments plugin.
- **Kept copies:** `documents/blob-cache.js` — recently opened ENCRYPTED blobs in the
  locked store (20 MB / 200 MB of stored bytes); `purge` drops a file's copies.

## The Document page (owner, 2026-11-04 — DOCUMENTS_DESIGN.md §25)
- Named **Document** (menus, title). Everyday documents first; the **Safe** is a sidebar
  entry that loads `documents/ui.js` only when opened and locks when left.
- Everyday: `documents/everyday.js` (data; same calls as the Safe's library where they
  overlap) + `documents/page.js` (the page) + `documents/common.js` (shared helpers; no
  encryption code may be imported by page.js/everyday.js/common.js — the everyday path
  must stay free of libsodium). Tables `doc_pfolders` / `doc_pfiles` (LIVE,
  `2026-11-04-documents-everyday.sql`); blobs under `p/` via `doc-storage` with
  `tier: "everyday"`. Search goes to the database (`body_text` ilike), never the list read.
- Starting folders: everyday Household = Receipts, Home, Vehicles; everyday Personal =
  none; Household Safe = IDs & Records, Insurance, Medical; Personal Safe = Work, Personal.
- Receipts are everyday: app.js `fileWaitingReceipts(scope)` files the outbox into
  everyday Receipts after a scan and on each open. The Safe no longer files receipts.
- Moving out of the Safe happens only on request ("Move them" in a Household Safe that
  still holds Receipts / Home / Vehicles): add the everyday copy (with `source.safeId`)
  first, then trash the Safe copy. Never move anything out automatically.
- Spreadsheets (`kind = 'sheet'`, `application/vnd.live.sheet`) are the **sheets** agent's (`documents/sheet/`, SPREADSHEET_DESIGN.md); the page and the Safe open them through `documents/sheet/host.js`. Editors to come (word processor, spreadsheet, slides): `doc_pfiles.kind` is
  `file | doc | sheet | slides`; their content is the `content` part.
- Tests: `test/documents-everyday*.test.js`; `qa:documents-ui` covers the page too.

## The word processor (WORD_PROCESSOR_DESIGN.md; the owner, 2026-11-08)

- **2026-12-12:** Pages mode honours keep-with-next / keep-lines-together; per-document paragraph style definitions live in `settings.styleDefs` ("Update … to match"); @mentions push through the push function's `mention` op (sender's name only, household members only); Safe documents seal live presence (only a random client id is tracked in clear), cap named versions at 50, and write a sealed save counter (part `g`, checked against the highest a device has seen) — doc-storage, `storage.js` `EDITOR_PART_RE` and `crypto/editor-parts.js` accept it, and purge removes it.

Everyday files with `kind = 'doc'` are Live documents, edited in `documents/editor/` (Tiptap 3 open-source core + Yjs; Tiptap's paid platform is NOT used). Decisions: pages by default with a Pageless toggle (the phone opens reflowed, Print layout in ⋯ is per device); live co-editing; comments and suggestions; version history; Word/PDF in and out; one-time Google Docs import; full editing on the iPhone (most-used buttons on the right); curated ~30 fonts; the Safe from the start (not built yet — see ISSUES.md); offline; export only for outside sharing; smart chips tied to Live items; no templates / AI / voice in v1.
- Content = the file's `content` part: "LDOC" + deflate(Yjs update) (`doc-model.js`). Saving merges what's stored first (`mergeAndSave`), so offline edits and races converge; never write a document without merging. **(2026-12-13)** the content write is conditional (`putPart(…, { ifMatch })` on the ETag `getWithEtag` read; 412 → CONFLICT → `mergeAndSave` retries, 3 tries) — active once the R2 CORS exposes `etag` and allows `if-match` (DOCUMENTS_R2_SETUP.md §4).
- Images are parts `i<32 hex>`, version snapshots `v<slot>` parts with a `doc_pversions` row (slots h00–h23 / d01–d31 / w00–w52 / n<hex>, overwritten in place — storage stays bounded). `doc-storage` and `documents/storage.js` both accept these parts (EDITOR_PART_RE); keep them in step.
- Live co-editing: Supabase Realtime private broadcast channel `livedoc:<scope>:<file id>` (realtime.messages policies use doc_can_access), joined only while a document is open and only sending while someone else is in (`live.js`). app.js `openLiveDocChannel`.
- Google Docs import: `netlify/functions/gdocs.js` (reads only, the caller's own Google connection with read-only Drive + Docs scopes, asked via `gcal-auth?docs=1` — a calendar-agent file, changed for this) → `gdocs-import.js` on the device. The same picker brings over Google Sheets (`sheetMeta` / `sheetRows` actions, same read-only Drive scope) → `documents/sheet/gsheets-import.js` (the sheets agent's).
- Suggesting mode is `suggest.js` (`suggestTransaction`, pure, tested); comments live in the Y.Doc (`doc-model.js` threads) with a `comment` mark on the text.
- QA: `npm run qa:docs-editor` (51 checks; stand-in store + BroadcastChannel for Realtime).

- **Preview mode** (owner, 2026-11-13, for Mail's Word attachments): `openDocEditor({ preview })`
  shows a document that isn't a file of ours: view only whatever the mode, no device
  copy, name locked, no menus or toolbar, and an optional header button (`preview.onKeep`).
  `host.js` `openDocxPreview` runs it on `store-memory.js` (nothing behind it). The page's
  `addConverted(converted, name)` is how Mail's "Save to Document" makes it a real document.
  Keep preview mode unable to write: anything new that saves must check `preview` first.

## Passwords in the Safe (owner, 2026-11-21; phase 1 built 2026-11-22 — PASSWORDS_DESIGN.md)
- **Passwords** is the first entry in the Safe's sidebar, Household and Personal, behind the
  Safe's unlock. Decisions: import from iCloud Passwords and Chrome first (iCloud wins a
  disagreement; the other password goes to history, tagged `Check password`, until "mark it
  checked"); leak check on (Have I Been Pwned range API, 5 hash characters, padded, straight
  from the device, at most weekly per password); QuickType suggestions on, passkeys in Liv
  (phase 3), the partner's AutoFill only after the independent review, laptop unlock = passkey
  else approve on the phone. Never for Duet, the assistant or universal search.
- **Keys:** a scope's Logins key is DERIVED from its vault key per version
  (`deriveLoginsKey`, keyed BLAKE2b over the context) — one-way, so the coming AutoFill and
  Chrome extensions hold only Logins keys and can't open documents; grants, rotation and
  recovery need nothing new. Each login is sealed with its vault, scope, login id and key
  version as context. `vaults.rotate` re-seals every login; keep that step when touching it.
- `documents/crypto/logins.js` (`parseLogin` keeps known fields only; sites http(s) only),
  `documents/passwords/` (`site.js` matching via `tldts` with private suffixes, `totp.js`,
  `generator.js`, `transfer.js`, `checks.js`, `library.js`, `ui.js`); table `safe_logins`
  (`migrations/2026-11-22-safe-logins.sql`: `doc_can_access`, MFA policy, no hard delete,
  `safe_purge_login` after 30 days). Rows below the settled version are never shown; the
  highest `rev` per login wins over a replayed row.
- Tests: `test/documents-passwords.test.js`, `test/documents-logins-migration.test.js`,
  `npm run qa:documents-ui` (section "Passwords in the Safe").
- **Paper sign-ins save here** (owner, 2026-12-15; PAPER_AUTO_SIGNIN_DESIGN.md): `saveSiteLogin(scopes,
  { sites, title, username, password })` (ui.js → page.js → app.js `livSavePaperLogin`) opens the Safe
  (Face ID) for that alone and saves to the **Personal** scope: the same site + username updates the
  one login (`site.js` `planSiteLoginSave`), and other sites with the same password are reported.
  `loginsFor` also takes a list of addresses (one Face ID for all of a login's sites).

## Uploads from the iPhone (2026-11-16)
Byte uploads to R2 must use `bytesUploadFetch` (documents/storage.js), which prefers
`window.CapacitorWebFetch`: Capacitor's native HTTP (on in capacitor.config.json)
decodes a Uint8Array body as text, so a binary PUT through the patched `fetch`
arrives changed and fails the signed length. `createDocumentsStorage` does this by
default; pass `putFetch` only in tests.

## Hand-offs from other pages
- `openSafeWith(files)` (documents/page.js) opens the Safe and, once it's unlocked, adds the files (ui.js `queueAdd`) — used by Taxes to keep an imported past return in the Safe (TAX_DESIGN.md).

## Liv's memory keys (owner, 2026-12-05)
- `documents/liv-keys.js` opens Documents' store the way `ui.js unlock()` does (Face ID /
  passkey lock), reads the **Personal** vault's key ring and returns only Liv's keys,
  derived one-way per version (`assistant-memory-crypto.js`, like Passwords' logins key);
  then closes the store. The vault keys never leave it. Keep its database name equal to
  `DOCUMENTS_DB` (test/documents-liv-keys.test.js) and its open logic in step with `unlock()`.
- A vault rotation needs nothing extra: older Liv key versions stay derivable from the ring.
