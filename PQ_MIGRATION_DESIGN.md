# Post-quantum migration: design and plan

Status: **Step 1 (the Safe's vault keys) built, PR #485, 2026-12-09. Migration applied 2026-12-09. Step 3 (Liv's memory) built 2026-12-12, migration applied.** Step 2 (Messaging) built 2026-12-12. Step 5 (hybrid signatures) designed 2026-12-14, not built — waiting on the owner. Step 4 not started.

## Why (owner, 2026-12-09)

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
| Signatures (Ed25519: device certificates, box/KEM keys, grants, prekeys, identity statements) | — | No old data exposed, but **these decide who may hold keys**. Whoever can forge them can add a device and be handed future vault keys and sessions, and the hybrid KEMs don't stop that (their keys are vouched for by Ed25519). Was "lower priority"; raised 2026-12-14 → step 5. |
| P-256 (APNs ES256 token; passkey ES256 assertions) | — | APNs: a forged token could send fake notifications at most. Passkeys: the web lock's key comes from the PRF (HMAC on the authenticator), not from the signature, so the Safe isn't exposed through P-256. Apple's to change. Web Push (VAPID, P-256 aes128gcm) is no longer sent; the unused `web-push` package was removed 2026-12-14. |
| TLS | Providers' job | Keep platforms updated. |

## Plan

1. **The Safe's vault keys: hybrid X-Wing.** ← built 2026-12-09
2. Messaging and Calls: PQXDH (Signal's spec), using the same library. ← built 2026-12-12 (below)
3. Liv's memory facts: seal to an X-Wing key. ← built 2026-12-12
4. Add all of this to the independent security review that comes before the partner gets Household passwords.
5. **Hybrid signatures (Ed25519 + ML-DSA-65)** on identities, device certificates and everything they sign. ← designed 2026-12-14 (below), not built

## Step 1: what was built

- **X-Wing** (draft-connolly-cfrg-xwing-kem, ML-KEM-768 + X25519) from `@noble/post-quantum` 0.8.0, pinned and used only through `documents/crypto/pq.js`. The test suite rebuilds X-Wing from ML-KEM-768, X25519 and SHA3-256 to check the library. The library loads only with the Safe (the `web-lock` chunk).
- **Seal:** KEM encapsulate → keyed BLAKE2b over a label and the KEM ciphertext → XChaCha20-Poly1305 with the caller's context plus the recipient's public key as associated data. Wire: `v1 ‖ KEM ct (1120) ‖ wrap.js seal`. A sealed vault key is 1,194 bytes.
- **Device hybrid key** (`doc_device_kems`): generated next to the box key and kept in the same locked store as a 32-byte seed. Signed by the device's Ed25519 key, **bound to its box key**.
- **Hybrid grants** (`doc_vault_pq_grants`): same checks as classic grants, with their own labels, so one can never pass for the other. A device with a verified hybrid key counts as granted **only** by a hybrid grant. Every Safe visit runs `grantPending`, so each device is upgraded in place, the phone included (it grants itself).
- **Retiring classic grants:** once a device opens a hybrid grant at its version, it deletes its own classic grants **up to that version** (never above it, which it may still need). It re-checks on every visit while one is there, because an older build can add one again. Copies already in Supabase backups age out with the backups. They can't be recalled.
- **No classic grants without a yes:** once the hybrid tables exist, an updated build never gives a new X25519-only copy of a vault key by itself. Any device without a verified hybrid key goes on the Allow list with its own wording ("on an older version of Liv… Update Liv there, or allow it…"). That covers an older app, and a device whose key the server hid. Only when the tables are missing altogether (a 404 or schema-cache error) does it grant as before. Any other error stops `grantPending`, so a network blip can't become a downgrade.
- **Finishing the upgrade:** upgrading grants doesn't change the vault **key**, and classic copies of it may already be in backups. When every device of a scope holds a hybrid grant and the recovery code is hybrid, the phone shows **Finish**. That's one rotation to a key that was only ever sealed the hybrid way, and it protects everything added afterwards. `pqUpgradeStatus` / `finishPqUpgrade`. It's the owner's tap, not automatic: two phones rotating the same Household vault at once isn't safe.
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
- **Calls** aren't built yet (the throwaway Call Test was removed 2026-12-13). CALLS_DESIGN.md signals real calls over these messaging sessions, so their setup will be PQXDH from the start; the call media itself (WebRTC's DTLS-SRTP) won't be post-quantum — that's the browser's and iOS's to change. (Corrected 2026-12-13: the step-2 note first said calls were already covered.)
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

## Step 5: hybrid signatures — design (2026-12-14, not built)

### Why now

Steps 1–3 protect what is *encrypted* against harvest-now-decrypt-later. They don't protect *who may hold keys*: every KEM public key, grant and prekey is trusted because an Ed25519 signature says so, and every Ed25519 device key is trusted because the person's Ed25519 identity certified it. Since this plan was written, reporting has put the Anthropic/OpenAI weakness in elliptic curves, and industry moves point at 256-bit curves. Chrome and Edge stop trusting P-256 CAs on 15 March 2027. Mozilla is moving off P-256 and X25519. OpenSSH dev code demotes Ed25519. None of this is official (security watch, 2026-12-14; improvement log). If Ed25519 forgery became practical, an attacker who also controls the server could certify a device of their own under the owner's or the partner's identity and be handed new vault keys and message sessions.

**The cheapest moment is before any break.** The new post-quantum identity keys have to be introduced to the other person's devices with an Ed25519 signature. That introduction is only trustworthy while Ed25519 still is. Done now, each device pins the new key once and needs both signatures from then on. Done after a break, it needs an in-person safety-number check.

### What gets a second signature

Every `crypto_sign_detached` in the crypto code (inventory, 2026-12-14):

| Signer | What | Where |
|---|---|---|
| Identity (phone) | device certificate (`identitySig`) | `messaging/crypto/keys.js` |
| Identity | vault-settled, recovery key, recovery KEM statements | `documents/crypto/statements.js` |
| Identity | device removal statements | `messaging/crypto/removals.js` |
| Device | certificate self-signature (`deviceSig`) | `keys.js` |
| Device | signed prekey; PQ prekeys | `keys.js`; `messaging/crypto/pq.js` |
| Device | box key; KEM key; classic and X-Wing grants | `documents/crypto/grants.js` |

One-time X25519 prekeys aren't signed today and don't need to be.

### The construction

- **Algorithm:** ML-DSA-65 (FIPS 204), from the `@noble/post-quantum` 0.8.0 already pinned (`ml-dsa.js`). No new library. Public key 1,952 bytes, signature 3,309 bytes. Keep only a 32-byte seed, as step 1 does for the KEM. Measured in Node: about 2.4 ms to sign and 1.2 ms to verify. Measure WebKit on the phone in the self-test.
- **Hybrid = both, always.** Each key pair (identity and every device) gains an ML-DSA-65 key. A v2 signature is the Ed25519 signature followed by the ML-DSA signature over the **same** bytes, with a **new label** per message kind (`…/v2`), so a v1 and a v2 signature can never be swapped. It verifies only if both verify. Use hedged ML-DSA signing (noble's default), not deterministic. Put the hybrid code in one module (`messaging/crypto/sig.js`: `hybridSign`, `hybridVerify`, `requireSigPub`), the way `pq.js` holds the KEMs.
- **The certificate gains the device's ML-DSA public key** (cert v2). Both the identity's and the device's own signatures are hybrid. So a device's ML-DSA key is trusted exactly the way its Ed25519 key is today.
- **Identity upgrade statement:** the phone publishes `LiveMsg/identity-pq/v1 ‖ userId ‖ ed25519 identity pub ‖ ML-DSA identity pub`. The Ed25519 identity key signs it, and the ML-DSA key signs it too as proof of possession.
- **Pinning:** a device that has pinned someone's Ed25519 identity accepts their ML-DSA identity the first time it sees a valid statement, and then **never accepts a different one or a classic-only signature from that person again**. This is the same rule as step 2's `pqPeers`. The phone that owns the identity pins its own key at creation.
- **Safety numbers v2** take in the ML-DSA identity key, so the owner's and the partner's numbers change once. They compare them once (QR scan), and that closes the gap if the server ever hid the statement from first contact.

### Rollout (no flag day)

1. **Publish.** A build that has step 5 creates the ML-DSA keys, publishes the identity statement, re-certifies its own devices with v2 certificates and re-signs its box key, KEM key and prekeys as v2. Linked devices need to be online once so they can make their key and self-sign. New certificates, grants and statements are hybrid from then on. Devices still read v1.
2. **Re-sign what's stored.** Each device re-signs the live grants it issued. A device that receives a grant keeps the vault key in its locked store, so a grant only matters while it is waiting to be opened. Check this in `vaults.js` before building, because it decides how many grants need re-signing.
3. **Require.** Once all of the owner's and the partner's devices show v2, the phone signs a "signatures v2 required" statement under both keys, and devices refuse v1 from then on. The phone signs it, not a server setting, so the server can't downgrade anyone. Older builds stop working with the Safe and Messages until they update. That only affects the two of them.

### Server and storage

- New columns or tables for the ML-DSA public keys and the identity statement. They follow the existing pattern: insert-only own rows, row security and the restrictive MFA policy. Applied through `execute_sql` and logged in `schema_migrations`.
- Rows get bigger: about 3.3 KB more per signature and 1.9 KB per key. With two people and a few devices that is negligible, and PQ prekeys are only 21 per device.

### Not covered (and why)

- **APNs token (ES256):** Apple sets the algorithm. A forgery means fake notifications at most, and notifications only name the sender.
- **Passkeys (ES256):** the web lock's key comes from the PRF, so the Safe isn't exposed. Follow Apple/FIDO if they add ML-DSA passkeys.
- **TLS and call media (DTLS):** the platforms' job.
- **The Double Ratchet's later X25519 steps:** PQXDH mixes the KEM secret into the root key, so later chains still depend on it. Signal's triple ratchet (SPQR) is the next step if the threat firms up. It isn't part of this step.

### Tests and review (before merge)

- Unit: every signed kind round-trips; v1 and v2 labels can't be swapped; either half missing or changed is refused; a pinned ML-DSA key can't be replaced; once "required", v1 is refused; a different identity's ML-DSA key is refused.
- Engine (PGlite with real migrations): publish → re-certify → a linked device upgrades → a grant made and opened as v2 → the "required" statement switches v1 off. An older build keeps working until then.
- Self-test on the phone (WebKit timing). Then an **independent review** by a fresh agent, as for step 1, and fold the result into step 4's review.

### Decisions for the owner

1. Build now, or wait for the algorithm to be named? The recommendation is now, for the "cheapest moment" reason above.
2. Compare safety numbers with the partner once after both phones update (step 3 of the rollout needs it).
3. When to require v2 (rollout step 3). The suggestion is a week after both phones are on the new build.
