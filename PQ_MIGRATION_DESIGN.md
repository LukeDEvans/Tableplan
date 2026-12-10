# Post-quantum migration: design and plan

Status: **Step 1 (the Safe's vault keys) built on `claude/pq-vault-grants`, 2026-12-09. Held for Luke: the migration needs applying first.** Steps 2–4 not started.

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
| Liv's memory facts | X25519 sealed boxes (`assistant-memory-crypto.js`) | Harvestable. |
| Signatures (Ed25519, passkeys) | — | Only future forgery, not old data. Lower priority. |
| TLS | Providers' job | Keep platforms updated. |

## Plan

1. **The Safe's vault keys: hybrid X-Wing.** ← this step
2. Messaging and Calls: PQXDH (Signal's spec), using the same library.
3. Liv's memory facts: seal to an X-Wing key.
4. Add all of this to the independent security review that comes before Marijane gets Household passwords.

## Step 1: what was built

- **X-Wing** (draft-connolly-cfrg-xwing-kem, ML-KEM-768 + X25519) from `@noble/post-quantum` 0.8.0, pinned and used only through `documents/crypto/pq.js`. The test suite rebuilds X-Wing from ML-KEM-768, X25519 and SHA3-256 to check the library. The library loads only with the Safe (the `web-lock` chunk).
- **Seal:** KEM encapsulate → keyed BLAKE2b over a label and the KEM ciphertext → XChaCha20-Poly1305 with the caller's context plus the recipient's public key as associated data. Wire: `v1 ‖ KEM ct (1120) ‖ wrap.js seal`. A sealed vault key is 1,194 bytes.
- **Device hybrid key** (`doc_device_kems`): generated next to the box key and kept in the same locked store as a 32-byte seed. Signed by the device's Ed25519 key, **bound to its box key**.
- **Hybrid grants** (`doc_vault_pq_grants`): same checks as classic grants, with their own labels, so one can never pass for the other. A device with a verified hybrid key counts as granted **only** by a hybrid grant. Every Safe visit runs `grantPending`, so each device is upgraded in place, the phone included (it grants itself).
- **Retiring classic grants:** once a device opens a hybrid grant at its version, it deletes its own classic grants (all versions), once per version. Copies already in Supabase backups age out with the backups. They can't be recalled.
- **No quiet downgrade:** a device whose box key this device has seen paired with a hybrid key, now shown without one, waits for **Allow** (the same flow as a reset device).
- **Recovery:** the code's Argon2 output also derives an X-Wing seed (labelled hash of the X25519 seed half), so **existing codes derive the same keys as before**. Each new code publishes an identity-signed hybrid recovery key at its generation (`doc_recovery_kems`). Later vault keys are sealed to it (`doc_recovery_pq_wraps`), and the classic sealed rows for that vault are deleted. A code printed before this keeps working. Until a new one is printed, top-ups stay classic and the phone shows a gentle banner (`needsPqCode`).
- **Older builds keep working:** the classic tables are unchanged and still read. An updated build on a database **without** the new tables behaves exactly like an older build (tested), so the order of TestFlight and the migration can't lock the Safe.

### Limits (stated plainly)

- **Data already harvested is not protected retroactively.** If someone already holds an old classic grant, they can open the vault key it carries. They can also open file keys wrapped under that key and any files still encrypted with those file keys. A rotation protects what's added after it. Full protection of existing files needs a re-encryption pass. It isn't planned, because there's no sign anything was taken.
- The web app picks this up only on the next Netlify deploy. Until then the laptop runs the old build, which keeps adding classic grants when it is the one granting. The phone's next visit retires them.

### Files

`documents/crypto/pq.js` (new), `grants.js`, `recovery.js`, `statements.js`, `index.js`, `selftest.js`, `documents/vaults.js`, `documents/server.js`, `documents/ui.js` (banner), `migrations/2026-12-09-documents-pq.sql`, `test/documents-crypto-pq.test.js`, `test/documents-vaults-pq.test.js`.

### Verified

- `test/documents-crypto-pq.test.js`: X-Wing matches its construction; seal round trip, tamper, wrong key, wrong context; grant binding; a classic grant isn't accepted as hybrid; old codes derive identical classic keys; restore through hybrid wraps; moved or foreign wraps rejected.
- `test/documents-vaults-pq.test.js` (real migrations, row security, PGlite): new devices get hybrid grants only; legacy devices upgrade in place and their classic grants go; an old build elsewhere still works; an updated build before the migration works and then upgrades; a dropped or re-paired hybrid key needs Allow; a forged hybrid grant is ignored; strangers can't read or write the new tables; the recovery sheet moves to hybrid with the next code and restore uses it.
- Planted bugs caught: classic grant counted for a hybrid device, the downgrade guard removed, the hybrid grant signature check removed, the hybrid key signature check removed.
- Full suite (5,263 + node), `vite build`, browser boot check, `qa:documents-crypto` in headless Chromium (the hybrid grant included).
- **Not verified:** the iPhone's WebKit (the self-test there needs a TestFlight build), and the migration on Supabase (not applied yet).
