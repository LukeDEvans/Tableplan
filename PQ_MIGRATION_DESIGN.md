# Post-quantum migration: design and plan

Status: **Step 1 (the Safe's vault keys) built, PR #485, 2026-12-09. Migration applied 2026-12-09. Step 3 (Liv's memory) built 2026-12-12, migration applied.** Steps 2 and 4 not started.

## Why (Luke, 2026-12-09)

In early December 2026 the NSA told national-security operators to speed up their move to post-quantum cryptography. Anthropic and OpenAI then said their researchers had found mathematical weaknesses in some classical public-key cryptography. NIST's post-quantum standards weren't affected. The algorithm hasn't been named, and EFF warned that data collected now may be decryptable soon.

The risk to Liv is **harvest now, decrypt later**: someone copies encrypted rows (Supabase, its backups, or TLS traffic) today and breaks the public-key part later.

## Where Liv stood

| Layer | Algorithm | Exposure |
|---|---|---|
| Files, names, logins, file keys | XChaCha20-Poly1305, 256-bit keys | None known. Symmetric. |
| Vault keys → devices (grants) | X25519 `crypto_box_seal` | **Harvestable.** One broken grant opens a whole vault. |
| Vault keys → recovery sheet (sealed top-ups) | X25519 `crypto_box_seal` | **Harvestable** (anchors are symmetric and fine). |
| Messaging / Calls | X3DH + Double Ratchet (X25519) | Harvestable traffic; messages expire after a week. |
| Liv's memory facts | X25519 sealed boxes (`assistant-memory-crypto.js`) | Harvestable. → X-Wing from step 3. |
| Signatures (Ed25519, passkeys) | — | Only future forgery, not old data. Lower priority. |
| TLS | Providers' job | Keep platforms updated. |

## Plan

1. **The Safe's vault keys: hybrid X-Wing.** ← this step
2. Messaging and Calls: PQXDH (Signal's spec), using the same library. ← built 2026-12-12 (below)
3. Liv's memory facts: seal to an X-Wing key.
4. Add all of this to the independent security review that comes before Marijane gets Household passwords.

## Step 1: what was built

- **X-Wing** (draft-connolly-cfrg-xwing-kem, ML-KEM-768 + X25519) from `@noble/post-quantum` 0.8.0, pinned and used only through `documents/crypto/pq.js`. The test suite rebuilds X-Wing from ML-KEM-768, X25519 and SHA3-256 to check the library. The library loads only with the Safe (the `web-lock` chunk).
- **Seal:** KEM encapsulate → keyed BLAKE2b over a label and the KEM ciphertext → XChaCha20-Poly1305 with the caller's context plus the recipient's public key as associated data. Wire: `v1 ‖ KEM ct (1120) ‖ wrap.js seal`. A sealed vault key is 1,194 bytes.
- **Device hybrid key** (`doc_device_kems`): generated next to the box key and kept in the same locked store as a 32-byte seed. Signed by the device's Ed25519 key, **bound to its box key**.
- **Hybrid grants** (`doc_vault_pq_grants`): same checks as classic grants, with their own labels, so one can never pass for the other. A device with a verified hybrid key counts as granted **only** by a hybrid grant. Every Safe visit runs `grantPending`, so each device is upgraded in place, the phone included (it grants itself).
- **Retiring classic grants:** once a device opens a hybrid grant at its version, it deletes its own classic grants **up to that version** (never above it, which it may still need). It re-checks on every visit while one is there, because an older build can add one again. Copies already in Supabase backups age out with the backups. They can't be recalled.
- **No classic grants without a yes:** once the hybrid tables exist, an updated build never gives a new X25519-only copy of a vault key by itself. Any device without a verified hybrid key goes on the Allow list with its own wording ("on an older version of Liv… Update Liv there, or allow it…"). That covers an older app, and a device whose key the server hid. Only when the tables are missing altogether (a 404 or schema-cache error) does it grant as before. Any other error stops `grantPending`, so a network blip can't become a downgrade.
- **Finishing the upgrade:** upgrading grants doesn't change the vault **key**, and classic copies of it may already be in backups. When every device of a scope holds a hybrid grant and the recovery code is hybrid, the phone shows **Finish**. That's one rotation to a key that was only ever sealed the hybrid way, and it protects everything added afterwards. `pqUpgradeStatus` / `finishPqUpgrade`. It's Luke's tap, not automatic: two phones rotating the same Household vault at once isn't safe.
- **Recovery:** the code's Argon2 output also derives an X-Wing seed (labelled hash of the X25519 seed half), so **existing codes derive the same keys as before**. Each new code publishes an identity-signed hybrid recovery key at its generation (`doc_recovery_kems`). Later vault keys are sealed to it (`doc_recovery_pq_wraps`), and the classic sealed rows for that vault are deleted. A code printed before this keeps working. Until a new one is printed, top-ups stay classic and the phone shows a gentle banner (`needsPqCode`).
- **Older builds keep working:** the classic tables are unchanged and still read. An updated build on a database **without** the new tables behaves exactly like an older build (tested), so the order of TestFlight and the migration can't lock the Safe.

### Limits (stated plainly)

- **Data already harvested is not protected retroactively.** If someone already holds an old classic grant, they can open the vault key it carries. They can also open file keys wrapped under that key and any files still encrypted with those file keys. A rotation protects what's added after it. Full protection of existing files needs a re-encryption pass. It isn't planned, because there's no sign anything was taken.
- The web app picks this up only on the next Netlify deploy. Until then the laptop runs the old build. When the laptop is the one granting, it keeps adding classic grants. Each device retires the ones made for it on its next visit. After a rotation, an updated phone gives the old-build laptop the new key only after an Allow.

### Files

`documents/crypto/pq.js` (new), `grants.js`, `recovery.js`, `statements.js`, `index.js`, `selftest.js`, `documents/vaults.js`, `documents/server.js`, `documents/ui.js` (banner), `migrations/2026-12-09-documents-pq.sql`, `test/documents-crypto-pq.test.js`, `test/documents-vaults-pq.test.js`.

### Independent review (2026-12-09)

A separate reviewer attacked the first version. Fixed: no key rotation after the upgrade (→ Finish); a first-contact downgrade when the server hides a hybrid key (→ no classic without Allow); a transient error turning into a downgrade (→ fall back only when a table is missing); classic grants re-added by an old build never retired again (→ re-check); deleting classic grants above the device's version (→ `lte`); the same for recovery wraps; a new-code banner that couldn't clear without the tables; unclear Allow wording; and weak tests (now a real key swap, and a moved seal under a valid signature). Not changed: `doc_recovery_kems` has no server-side generation guard. The client already requires the generation to match the identity-signed recovery key.

### Verified

- `test/documents-crypto-pq.test.js`: X-Wing matches its construction; seal round trip, tamper, wrong key, wrong context; grant binding; a classic grant isn't accepted as hybrid; old codes derive identical classic keys; restore through hybrid wraps; moved or foreign wraps rejected.
- `test/documents-vaults-pq.test.js` (real migrations, row security, PGlite): new devices get hybrid grants only; legacy devices upgrade in place and their classic grants go; an old build elsewhere still works; an updated build before the migration works and then upgrades; a dropped or re-paired hybrid key needs Allow; a forged hybrid grant is ignored; strangers can't read or write the new tables; the recovery sheet moves to hybrid with the next code and restore uses it.
- Planted bugs caught: a classic grant counted for a hybrid device; the downgrade guard removed; the hybrid grant signature check removed; the hybrid key signature check removed; the version limit on retiring removed; any error treated as a missing table.
- Full suite (5,263 + node), `vite build`, browser boot check, `qa:documents-crypto` in headless Chromium (the hybrid grant included).
- Migration applied to Supabase 2026-12-09 and checked: row security on, 4 policies each including the MFA one, no anon access, no updates except `doc_recovery_kems`' three columns.
- **Not verified:** the iPhone's WebKit (the self-test there needs a TestFlight build).

## Step 3: Liv's memory (2026-12-12)

- **Key:** each Personal vault key version also derives an X-Wing seed (`LiveDocs/liv-kem-key/v1`, same one-way derivation as the box key), so the Safe's grants, rotation and recovery code carry it with nothing new to manage.
- **Published** in `assistant_liv_kems` (insert-only, own rows, MFA policy) by the first device that unlocks memory on a build with this change. A row already there that doesn't match the Safe shows the same "doesn't match your Safe" warning as the box key (and nothing is published over it).
- **Sealing:** the memory pass (`liv-memory`), Liv's away replies (`liv-assistant`) and the app seal **v2** when the person's X-Wing key is published: `"LQ" ‖ pqSeal(kemPub, padded body, context(kind, id, user, key version))`. Otherwise classic v1 as before. Devices open both; a v1 box that happens to start with "LQ" falls back to the classic open.
- **Limits:** facts sealed before this stay classic (re-sealing them on an edit upgrades them). Chats were already symmetric (XChaCha20-Poly1305) and are unaffected.
- **Verified:** `test/assistant-memory-crypto.test.js` (v2 round trip, v1 still opens, moved seals and the X25519 key alone refused, away replies), `test/assistant-memory.test.js` (publishes once, seals v2, warns on a foreign key). Migration applied and grants checked (authenticated: select + insert only).

## Step 2: what was built (2026-12-12)

- **PQXDH, Signal's spec (rev. 3), with ML-KEM-1024** from the same pinned `@noble/post-quantum` 0.8.0, used only through `messaging/crypto/pq.js`. The KEM shared secret is appended to X3DH's DH outputs and derived with its own info string (`LiveMsg/PQXDH/v1/CURVE25519_SHA-256_ML-KEM-1024`), so a classic and a hybrid derivation can never agree. The Double Ratchet is unchanged.
- **Signed PQ prekeys** (`msg_pq_prekeys`): one last-resort key per device (kept, rotated with the signed prekey's 30-day schedule, the previous one kept 14 days) and 20 one-time keys, topped up below 5. Each is signed by the device's Ed25519 key over a label, its kind, id, public key and creation time. The device keeps only the 64-byte ML-KEM seed.
- **First message** gains a type: `0x02 ‖ 0x03 ‖ … ‖ pqKind ‖ pqId ‖ KEM ciphertext (1,568) ‖ …`. It's sent only to a device that published PQ prekeys, so an older build never receives a type it can't read.
- **Claiming** (`msg_claim_pq_prekey`): a one-time key if any are left (deleted), else the newest last-resort key. Same guards as the classic claim: the authenticator-code rule, the hourly claim budget, and `msg_can_see`. The classic `msg_claim_prekey` now uses `msg_can_see` too, which finishes the mixed Household/Business group fix from #517 (devices were readable but their prekeys couldn't be claimed).
- **Downgrade guard:** once a device has shown PQ prekeys (or opened a PQXDH session to this one), it's remembered (`pqPeers`), and the server answering "none" for it afterwards stops the send to that device instead of falling back to classic. A device with no PQ prekeys (an older build) is asked again at most daily, so classic peers don't spend a claim on every message.
- **Upgrading existing conversations:** a classic session with a device that now has PQ prekeys is replaced by a PQXDH session on the next send; the old one stays (up to 5 sessions per device) for messages already on the way.
- **Calls** aren't built yet (only Settings › Beta › Call Test, plain signalling, throwaway). CALLS_DESIGN.md signals real calls over these messaging sessions, so their setup will be PQXDH from the start; the call media itself (WebRTC's DTLS-SRTP) won't be post-quantum — that's the browser's and iOS's to change. (Corrected 2026-12-13: the step-2 note first said calls were already covered.)
- **Self-test** (`selftest.js`, run in Chromium by `qa:messaging-crypto` and later on the phone) includes a PQXDH session, so WebKit is checked too.

### Limits

- **Messages already recorded aren't protected retroactively**, and a session that was classic stays classic until one side sends again. Messages expire after a week by default, which bounds the exposure.
- The downgrade guard is trust-on-first-use per device: if the server hid a device's PQ keys from the very first contact, the session would be classic. The safety number doesn't cover PQ keys (they're signed by the device key, which the identity certifies, so a swapped key is refused).
- The web app picks this up only on the next Netlify deploy; until then the laptop sends classic first messages (both sides still read them).

### Files

`messaging/crypto/pq.js` (new), `x3dh.js`, `session.js`, `index.js`, `selftest.js`, `messaging/account.js`, `messaging/engine.js`, `messaging/server.js`, `migrations/2026-12-12-msg-pq-prekeys.sql`, `test/messaging-crypto-pqxdh.test.js`, `test/messaging-pqxdh-engine.test.js`, `test/messaging-pglite-harness.js`.

### Verified

- `test/messaging-crypto-pqxdh.test.js` (8): ML-KEM-1024 sizes and seed round trip; signatures bound to key, kind, id, time and device; both sides agree and differ from classic; a swapped key refused; a full session over a type-3 first message with a one-time key used once; the last-resort key reusable; a missing key, a changed ciphertext byte and a bad kind refused; classic unchanged without a PQ key.
- `test/messaging-pqxdh-engine.test.js` (6, real migrations and row security in PGlite): setup publishes 1 + 20 keys of the right size; a new conversation is PQXDH both ways and the one-time key is consumed; an older build still gets classic; a classic session moves to PQXDH after the other phone updates; hiding PQ keys after they've been seen stops the send; a validly signed key from another device is refused.
- Every existing messaging test still passes (classic sessions, groups, removals, the review regressions).
