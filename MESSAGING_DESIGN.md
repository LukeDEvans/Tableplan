Status: **DESIGN AGREED** (owner, 2026-10-29/30). **Step 1 merged (#200). Steps 2–5 and most of 7 built on `claude/messaging-step2`; the `msg_` migration is LIVE (applied and verified 2026-10-30).** Push (step 6) waits on notifications Phase 2. Nothing deployed to Netlify — §17.

Goal: end-to-end encrypted messages between app users, Signal-level protection, living in the current Mail page, which is renamed **Message**. Phone numbers (SMS) may come later as an invite link into the app (§13).

---

## 0. Decisions (all resolved)

| # | Question | Decision |
|---|---|---|
| 1 | Which devices | Web and iPhone. **Phones are the trusted devices**; browsers and the laptop app are linked from a phone by QR scan. The partner moves to the TestFlight app. |
| 2 | History on new devices | **None.** One key per device; a newly linked device sees only messages sent after it was linked. |
| 3 | Encryption | **Signal's protocol (X3DH + Double Ratchet), implemented by us on libsodium** — not Signal's own library (no browser support, "use outside Signal unsupported", AGPL). |
| 4 | Content in v1 | **Text + app cards** (recipe, event, trip, Shop item…). Built text-first, cards second, shipped together. No photos yet. |
| 5 | Conversations | **Groups from the start** (1:1 is a two-member group). |
| 6 | Page layout | **Messages \| Mail tabs** at the top of the renamed Message page; Messages is the default; last tab remembered. |
| 7 | Group changes | **Any member** can rename, add, remove, or leave. Every change shows in the thread. |
| 8 | Phone notifications | **Sender only** ("the partner sent a message", "the partner in Household"). Browsers: unread badge while the app is open, no pop-ups. |
| 9 | Verification | **Prompted, not required.** "Not verified" notice + Verify (QR); check mark once verified; "security code changed" flagged in the thread. |
| 10 | Message lifetime | **Disappearing by default.** Any member can change or turn off a thread's timer. "Delete for everyone" included. |
| 11 | Default timer | **1 week.** |
| 12 | Extras | **Read receipts on**, per-person switch. **No typing indicators** (would need a live connection). **No editing.** |

---

## 1. Checks against the code

1. ✅ **The iPhone app runs bundled JS** (2026-10-30): `capacitor.config.json` has no `server.url`; it loads `dist` from the signed TestFlight build. So the phone's crypto code really comes from the build, and phones can be the trusted devices.
2. ✅ The Mail page became **Message** with Messages | Mail tabs (`#mailMainPage`; route `#mail` unchanged). Contacts has no link between a contact card and an app user, so its **Message** button is deferred (§17).
3. ❌ Notifications **Phase 2 (APNs) was never applied**: `live_push_subscriptions` has no device columns and no rows (checked 2026-10-30). Push for messages (step 6) needs Phase 2 first, including the owner's Apple key steps.
4. ✅ The laptop app links like any browser (it runs the web app): "Link this browser" → scan or paste on the phone.

---

## 2. Architecture overview

- **One crypto implementation, in JS**, on `libsodium-wrappers-sumo` (**pinned to 0.7.15 exactly** — 0.7.16's ESM build is broken; "sumo" has the streaming HMAC the HKDF needs). It runs in Chrome and inside the iPhone app's web view, so phone and browser can't drift apart.
- It lives in `messaging/crypto/`, small and rarely changed. The rest of the app imports only `messaging/crypto/index.js`.
- **Loaded lazily** when Messages opens: libsodium is ~350 KB gzipped, so it must not be in the boot bundle.
- **Integrity check (web):** the build records a hash of the crypto chunk; each browser remembers the hash it last ran and shows a one-line warning if it changes without an app version bump. This doesn't stop a malicious deploy, but it makes a silent one visible. (Step 7.)
- **No Swift crypto.** The notification extension never decrypts (§9).
- Server (Supabase) stores only: public keys, device certificates, one-time prekeys, and an **inbox of ciphertext** deleted once delivered. It never holds a private key or plaintext.

---

## 3. Keys and devices

**Primary identity (one per person, on their phone)**
- An **Ed25519 signing key**, created on first setup, kept in the iOS Keychain (via a small native plugin) — never leaves the phone. (The design first listed an X25519 key here too; it has no job, so it was dropped.)
- It signs each device's certificate, and it's what the safety number / QR verification checks.

**Device keys (every device, phone included)**
- Ed25519 (signs the device's prekeys) + X25519 (its X3DH identity key).
- **Signed prekey** (X25519, signed by the device's Ed25519 key together with its creation time, rotated ~monthly; initiators refuse one older than 60 days).
- **One-time prekeys**: batch of 20, refilled to 20 when fewer than 5 remain.
- **Device certificate**: `{user_id, identity key, device_id, kind, device keys, created_at}`, length-prefixed, with **two signatures**: the person's **primary identity key** vouches for the device, and the **device's own key** proves it holds the keys being certified (so nobody can certify someone else's device as theirs). A recipient trusts a device only if both verify against the identity key it has stored for that person. Verifying someone's phone once covers all their linked devices.
- **Server rule (step 2):** a device's keys can appear in only one certificate (unique `sign_pub` and `dh_pub` in `msg_devices`).

**Storage on device**
- iPhone: a wrapping key in the Keychain encrypts the key store and session state at rest.
- Browser: a non-extractable WebCrypto AES-GCM key in IndexedDB wraps the libsodium keys. (Raw keys are in memory while the app is open — an accepted limit of web crypto.)
- Clearing browser data = that browser is gone; re-link it (decision 2).

**Linking a browser or the laptop app**
1. The new device generates its keys and shows a QR: `{device_id, device public keys, one-time code}`.
2. The phone scans, shows "Link Chrome on Mac?", and on approval signs the device certificate and uploads it.
3. The new device can now receive messages sent from then on.
- Devices list in Settings → Messaging: name, type, last seen, **Remove** (revokes the certificate; contacts stop sending to it on their next send).
- Linked devices unused for 60 days are flagged for removal (open, §13).

**New phone / reset:** creates a new primary identity. Everyone's thread shows "the owner's security code changed"; linked devices must be re-linked from the new phone.

**Safety numbers** follow Signal's construction: per person, SHA-512 iterated 5,200 times over the identity key and user id; 30 digits each, sorted, 60 total. The QR carries both fingerprints, so a scan catches a swapped key on either side.

---

## 4. Protocol

Following Signal's published specs (X3DH, Double Ratchet, a light form of Sesame for multi-device). Post-quantum (Signal's newer PQXDH) is out of scope — libsodium has no ML-KEM; noted for later.

- **Sessions are per device pair.** Sending to the partner = encrypt separately for each of her devices **and each of my other devices**.
- **Session start (X3DH):** fetch the recipient device's certificate, signed prekey, and claim one one-time prekey (`claim_prekey` RPC, which deletes it atomically). Verify the certificate chain and prekey signature before use. `SK = HKDF(0³², 0xFF³² ‖ DH1 ‖ DH2 ‖ DH3 [‖ DH4], "LiveMsg/X3DH/v1")`; AD binds **both ends' full identity**: user id, identity key, device id, and both device keys.
- **Every message (Double Ratchet):** fresh message key per message; DH ratchet step on each reply. Out-of-order messages handled with stored skipped keys (at most 1,000 skipped per gap, 2,000 stored, dropped after 7 days).
- **Primitives:** X25519 (low-order keys rejected), Ed25519, HKDF-SHA256 and HMAC-SHA256 (chain keys), XChaCha20-Poly1305 (message encryption; key derived from the message key, a **random 24-byte nonce** sent with each message; AD ‖ header as associated data). Plaintext padded to 64-byte blocks.
- **Wire (version 2):** a version byte, then either a normal message (`header ‖ nonce ‖ ciphertext`) or a prekey message (`IK ‖ EK ‖ spkId ‖ opkId ‖ header ‖ nonce ‖ ciphertext`). The initiator keeps sending prekey messages until it first hears back. The prekey message's identity key is **compared to** the sender's certificate, never trusted on its own.
- **Several sessions per device pair** (up to 5, most recently used first): if both devices start at once, or one side resets, older sessions still decrypt stragglers while the newest is used to send. A straggler on an older session doesn't make it the sending session. Sessions that already know a message's ratchet key are tried first, which keeps the cost of a forged message low.
- **Replay guard for first messages:** each device keeps the ephemeral keys of prekey messages that set up a session, for the life of that signed prekey, and refuses repeats.
- **App-layer rules (steps 2–3), which the core can't enforce:** store a record before sending or acting on a message, under a per-device-pair lock or version check (two tabs must not both advance one record); record `newPrekeyMessage` and delete `usedOneTimePrekeyId` after storing; if a decrypted envelope is invalid, still store the returned record; rate-limit failed decrypts per sending device; accept `sync` only from your own certified devices, `control` only from current members, and `delete_for_everyone` only for the sender's own messages; dedupe envelope ids.
- **Session repair:** if a message can't be decrypted (lost state, e.g. cleared browser data), the device replies with an automatic `reset_session` and the sender starts a new session; the thread shows a quiet "a message couldn't be decrypted" line.

**Testing honesty:** Signal's specs don't ship official test vectors for the full protocol. Assurance comes from libsodium's own primitives (never hand-rolled), the RFC 4231 / RFC 5869 vectors for HMAC/HKDF, a property-test suite (random message order, loss, simultaneous starts, resets), and the same self-test run in Node, in Chromium through Vite, in the production bundle, and (step 2) on the phone.

---

## 5. Message format (inside the encryption)

One versioned envelope for everything, validated by `messaging/envelope.js` on both sending and receiving; unknown fields are dropped:

```jsonc
{
  "v": 1,
  "type": "text" | "card" | "control" | "receipt" | "sync",
  "conv": "<conversation id>",
  "id": "<message id>",
  "sentAt": "<iso>",
  "expireSecs": 604800,          // the thread's timer when sent (null = off)
  "body": { ... }                 // per type, below
}
```

- `text`: `{ "text": "..." }` (max 4,000 chars, not blank).
- `card`: `{ "kind": "recipe"|"event"|"trip"|"shop", "ref": "<item id>", "snapshot": { "title", "subtitle", "date", "thumb" } }` — the snapshot always renders; tapping opens the real item **only if the recipient can see it** (Personal items stay private). The thumb (https only) is a URL the sender chose, so it's loaded through the app's image proxy or on tap, never automatically — otherwise it would tell the sender when and from where the card was read.
- `control`: `group_create`, `group_rename`, `member_add`, `member_remove`, `member_leave`, `timer_set` (1 h / 1 day / 1 week / 4 weeks / off), `delete_for_everyone`, `reset_session`.
- `receipt`: `{ "read": ["<message ids>"] }`.
- `sync`: to my other devices — `sent` (a copy of a message I sent), `verified` (verification status), `read` (read up to a message).

---

## 6. Groups

- Every conversation is a group with a member list; 1:1 is two members.
- **Clients are the authority on membership.** A member list only changes through `control` messages from a current member (decision 7). The server's member table exists for routing and access rules only — if it ever disagreed, clients ignore it, so the server can't add anyone.
- A group message is encrypted once per device of every member over the pairwise sessions (§4). Fine at household size.
- Group name is inside the encryption; the server never sees it.
- Changes show in the thread: "the partner renamed the group Household", "the owner added …", "… left".

---

## 7. Disappearing messages, deletion, receipts

**Timer (decisions 10–11)**
- New conversations default to **1 week**. Any member can change it (1 hour, 1 day, 1 week, 4 weeks, off) via `timer_set`, shown in the thread.
- Sender's devices: countdown starts at send. Recipient's devices: starts when the message is **read on that device** — unread messages wait.
- Expired messages are erased from local storage on a sweep (app open, visibility change, every minute while open).
- Cards disappear like text; the underlying recipe/event is untouched.

**Delete for everyone**
- Sender only, within **24 hours** of sending (Signal's window; open, §13). Recipients' devices erase it and show "Message deleted".

**Read receipts (decision 12)**
- On by default, per-person switch in Settings → Messaging. Following Signal: if you turn yours off, you also stop seeing others'.
- Receipts are themselves encrypted messages, batched (one per thread per open).

**Not included:** typing indicators, editing.

---

## 8. Supabase data model

New tables, `msg_` prefix. **Nothing touches `tableplan_states`; no `STATE_SCHEMA_VERSION` bump.** RLS on all, no `anon` grants. (Migration is step 2 and gated on the owner's OK.)

```sql
create table public.msg_identities (            -- one per person (primary identity)
  user_id      uuid primary key references auth.users on delete cascade,
  sign_pub     bytea not null,
  updated_at   timestamptz not null default now()
);

create table public.msg_devices (
  device_id    uuid primary key,
  user_id      uuid not null references auth.users on delete cascade,
  kind         text not null check (kind in ('phone','linked')),
  label        text,                              -- "Chrome on Mac"
  sign_pub     bytea not null,
  dh_pub       bytea not null,
  created_at_ms bigint not null,                  -- certified value
  cert_sig     bytea not null,                    -- signed by the user's primary identity
  spk_id       int not null, spk_pub bytea not null, spk_sig bytea not null,
  last_seen_at timestamptz,
  revoked_at   timestamptz
);

create table public.msg_prekeys (
  device_id uuid not null references public.msg_devices on delete cascade,
  prekey_id int  not null,
  pub       bytea not null,
  primary key (device_id, prekey_id)
);
-- claim_prekey(device_id) security definer: delete-and-return one row (null if empty).

create table public.msg_conversation_members (   -- routing/access only (§6)
  conversation_id uuid not null,
  user_id         uuid not null references auth.users on delete cascade,
  primary key (conversation_id, user_id)
);

create table public.msg_inbox (
  id                  bigint generated always as identity primary key,
  recipient_device_id uuid not null references public.msg_devices on delete cascade,
  sender_device_id    uuid not null,
  conversation_id     uuid not null,              -- opaque id, for notification labels (§9)
  ciphertext          bytea not null check (octet_length(ciphertext) <= 65536),
  created_at          timestamptz not null default now()
);
create index msg_inbox_recipient on public.msg_inbox (recipient_device_id, id);
```

**RPCs** (explicit columns, `return=minimal` on writes):
- `msg_send(batch jsonb)` — inserts one row per recipient device in one call; checks the sender is a member and each recipient device belongs to a member and isn't revoked.
- `msg_fetch(after_id bigint, max int default 100)` — this device's rows after the cursor.
- `msg_ack(ids bigint[])` — **deletes** delivered rows.
- Daily (the maintenance function): delete inbox rows older than 30 days (a device offline that long misses them), and prekeys of revoked devices.

---

## 9. Delivery & notifications

**iPhone**
- On send, the server pushes each recipient phone via `_push.js` with only `{ conv: "<uuid>", from: "<user uuid>" }` — opaque ids.
- A **Notification Service Extension** looks those ids up in a small name table the app keeps in shared App Group storage (contact and group names, refreshed when they change) and shows "the partner sent a message" / "the partner in Household". Unknown conversation → "New message". **Apple sees only ids; the extension does no decryption.**
- Opening the app (or tapping the notification) runs `msg_fetch`, decrypts, acks.
- Collapsed per conversation so ten messages don't make ten alerts.

**Browsers (no pop-ups, decision 8)**
- `msg_fetch` on open and on focus; while the app is visible, a light check every **30 s on the Message page, 2 min elsewhere**; none while hidden. Empty result ≈ 0.3 KB. (A bounded, justified read per CLAUDE.md's Supabase cautions: one indexed RPC on a near-empty table, visible-only.)
- Unread badge on Message in the menu and the landing page.

---

## 10. Egress & cost

| Source | Frequency | Bytes out | Monthly (2 users, ~6 devices) |
|---|---|---|---|
| Message fetch (per device) | per message | ~0.5–1 KB text, ~1.5 KB card | < 1 MB |
| Browser checks while open | 30 s / 2 min, visible only | ~0.3 KB empty | ~2–5 MB |
| Key/prekey/device reads | new session or device | ~2 KB | ~0 |
| Pushes | per message | 0 from the database | 0 |

- Inbox rows are deleted on delivery, so storage stays near zero.
- Kill switch: env `MESSAGING_DISABLED=1` stops the notify function; the client hides sending.
- **No money:** libsodium, APNs and the Notification Service Extension are free. App Store Connect export-compliance answer needed for the TestFlight build (standard algorithms; likely the annual self-classification report — confirm at that step).

---

## 11. UI

**Message page** (renamed from Mail; title, menu entry, landing card)
- Tabs **Messages | Mail** at the top; Messages default; last tab remembered. Mail tab = today's Mail page, unchanged (incl. its AI recipe toggles and Contacts).
- **Messages list:** conversations by recency, unread dot, timer icon, verified check.
- **Thread:** bubbles, cards, system lines (group changes, timer changes, security code changed, couldn't decrypt), read state on your last message, "Not verified · Verify" banner until verified.
- **Composer:** text field (with the standard clear "x"), **+** for cards → picker of recipe / event / trip / Shop item.
- **New conversation:** pick one or more people → optional group name.
- **Thread info:** members (add/remove/leave), name, timer, verify per person.
- **Contacts:** a **Message** button beside call / text / FaceTime for app users.

**Settings → Messaging**
- Set up messaging (phone) / Link this device (browser: shows QR).
- Devices (list, remove), Link a device (phone: scanner).
- Read receipts switch, default timer.
- Run crypto check (the self-test, §15) — useful on the phone.
- Reset messaging (new identity; ends all sessions).

**Views:** messaging is per person and appears in every view; not shared through Household data.

---

## 12. Build order

Test without Netlify deploys: phone on TestFlight, laptop on a local dev server (`npm run dev:local`) against the live Supabase project.

1. ✅ **Crypto core** (`messaging/crypto/`, `messaging/envelope.js`) + tests. No UI, no deploy.
2. **Migration** (gated — applied via the Supabase MCP after the owner's OK) + key store (Keychain plugin, IndexedDB wrap) + phone setup + device linking + verification + the self-test in Settings. TestFlight build.
3. **1:1 text**: send/fetch/ack, sync to own devices, receipts, disappearing timer, delete for everyone, session repair.
4. **Groups**: create, rename, add/remove/leave, fan-out.
5. **Cards**: picker, snapshot, access-aware open.
6. **Push**: notify function, Notification Service Extension + App Group name table, export-compliance answer. TestFlight build. (The notify function needs a Netlify deploy → batch with step 7, or run it as a Supabase Edge Function to avoid one — decide at build.)
7. **Mail → Message rename + tabs + Contacts button + integrity check**, then **one batched Netlify deploy** (with the owner's OK) so both browsers get it. The partner installs TestFlight and sets up on her phone first, then links her browser.

Watch the Supabase API logs for 48 h after steps 2 and 7.

---

## 13. Later & open

- ~~Photos (compress on device, encrypted, size-capped, deleted after delivery).~~ Built 2026-12-13 (§20).
- ~~Phone numbers / invite links~~ — **not planned** (owner, 2026-12-13): Messages is only for Liv users; no invites for people outside Liv.
- Group admins (any-member is the v1 rule).
- History transfer when linking (much less useful with disappearing messages; likely dropped).
- Post-quantum key agreement (PQXDH) if a suitable audited library appears.

**Open, minor (sensible defaults above, confirm anytime):** delete-for-everyone window (24 h); read-receipt reciprocity (Signal's rule); auto-removal of linked devices unused for 60 days.

---

## 14. Tests

- **Crypto (built, §15).**
- **Protocol (steps 3–4):** fan-out covers every member device + own devices; revoked device excluded; server-forged membership ignored; group control messages from non-members rejected; timer start rules (send vs read); delete-for-everyone window.
- **Server (step 2):** RLS — a user can't read another device's inbox, claim prekeys for nothing, or insert to non-members; `msg_ack` deletes; no `anon` access; egress guard (no messaging code references `tableplan_states`).
- **Manual (TestFlight + dev laptop):** setup, link, remove; verify by QR; security-code-changed after reset; text, group, card (Household recipe opens, Personal one shows snapshot only); disappearing after read; delete for everyone; locked-phone notification shows sender only; cleared browser data → re-link works.

---

## 15. Step 1 — what's built (2026-10-30)

**Files** (owned by `.claude/agents/messaging.md`; CI's agent-coverage guard now scans `messaging/`):

| File | What it does |
|---|---|
| `messaging/crypto/sodium.js` | Loads libsodium once (`loadSodium()`). |
| `messaging/crypto/bytes.js` | Bytes, base64url, u32, length-prefixed fields, constant-time compare. |
| `messaging/crypto/kdf.js` | HMAC-SHA256 and HKDF-SHA256 on libsodium's streaming HMAC. |
| `messaging/crypto/keys.js` | Identity/device keys, device certificates, signed/one-time prekeys, X25519 with low-order rejection, safety numbers + QR. |
| `messaging/crypto/x3dh.js` | X3DH initiator/responder. |
| `messaging/crypto/ratchet.js` | Double Ratchet; pure, JSON state; skipped-key limits. |
| `messaging/crypto/session.js` | Session records (≤5 per device pair), wire format, prekey/normal messages. |
| `messaging/crypto/padding.js` | 64-byte block padding. |
| `messaging/crypto/index.js` | The public API (`sealEnvelope` / `openEnvelope` + key functions). |
| `messaging/crypto/selftest.js` | Self-test for any environment (Settings → Messaging later). |
| `messaging/envelope.js` | Envelope validation (§5). |

**Verified:**
- `test/messaging-crypto-kdf.test.js` — RFC 4231 HMAC and RFC 5869 HKDF vectors (all three), bytes, padding.
- `test/messaging-crypto-keys.test.js` — certificates (every field, re-splitting, malformed input), prekey signatures, low-order keys, safety numbers and QR (swapped key on either side caught).
- `test/messaging-crypto-session.test.js` — review regressions (§16), conversations, no one-time prekey, repeated prekey messages, one-time-prekey reuse refused, replays (in order and out of order), tampering at several offsets with the stored record unchanged, imposter identity key, another device can't read, skip limit, skipped-key expiry, simultaneous starts, reset after lost state, session cap, no mutation; **8 seeded property runs** of 300 random steps each (both directions, reordering, 5% loss, sometimes simultaneous starts).
- `test/messaging-envelope.test.js` — every type accepted, unknown fields dropped, 19 hostile shapes rejected, seal/open round trip.
- **Planted bugs:** dropping the header from the associated data (20 tests fail) and not deleting a used skipped key (caught once the out-of-order replay test was added — that test exists because the first run missed it). Removing the explicit duplicate check is caught by authentication anyway (defence in depth).
- `npm run qa:messaging-crypto` — the self-test in headless Chromium through Vite: 9/9. The **Vite production bundle** of the self-test also passes 9/9 in Chromium (~350 KB gzipped, hence lazy loading).
- **Not yet verified:** the iPhone's WebKit (step 2, via Settings → Run crypto check).

---

## 16. Independent review (2026-10-30)

A separate agent, which hadn't seen the code written, attacked the crypto core against the Signal X3DH and Double Ratchet specs and confirmed each finding with a script.

**Found correct:** the chain and root key derivations, X3DH (DH order, the 0xFF prefix, zero salt, prekey signature checked first, low-order keys refused), the ratchet step order, skipped-key handling and limits, nothing committed on failure, header and wire bounds, constant-time comparison, length-prefixed certificates, safety numbers and QR, and envelope rebuilding (stray fields and `__proto__` don't carry through).

**Fixed (each now has a test that fails if the fix is reverted):**
1. *(P1)* A server could certify one person's device keys as another person's device, mislabelling who sent a message (nothing readable). → Device certificates carry the device's own signature, and the session AD binds both ends' user id, identity key and device id.
2. *(P1)* Reusing a stale record (two tabs, a retried save) reused a key **and** nonce. → Random nonces; the store-before-send lock is now a written app-layer rule.
3. *(P1)* A captured first message could be replayed after its session aged out, and the replayed session took over sending. → Seen-store of first-message ephemeral keys; the core reports each new one for the app to record.
4. *(P2)* A forged message could cost ~87 ms of work against all five sessions. → Likely session tried first; per-sender rate limit at the app layer (step 3).
5. *(P2)* A message whose envelope was invalid left its key derivable. → The advanced record is returned for storing, with the message dropped.
6. *(P2)* Sender authorization (`sync`, `control`), the card-thumb tracking risk, and loose dates. → Written as app-layer rules (§4, §5); dates must be ISO UTC.
7. *(P3)* Ids are limited to `A–Z a–z 0–9 _ -` (one byte form), and signed prekeys carry a signed creation time and expire after 60 days.

**Test gaps closed:** the vacuous "identity separation" test is gone; the session-limit test now checks which session is evicted and which sends; the one-time-prekey test now says plainly that deleting the prekey is the app's job.


---

## 17. Steps 2–7 — what's built (2026-10-30)

**Live in Supabase:** `migrations/2026-10-30-messaging.sql` — `msg_identities`, `msg_devices`, `msg_prekeys`, `msg_conversation_members`, `msg_inbox` with row security, the `msg_*` functions and the device guard. Applied by the owner's approval from the laptop session; verified afterwards (RLS on all five tables; no anon access; no TRUNCATE for signed-in users — Supabase's default ALL grants were revoked; functions callable by signed-in users only; `msg_prune` service-role only; trigger active); recorded in `schema_migrations` (20261030193500). `scripts/check-messaging-migration.mjs` runs 80 access checks against PGlite with Supabase's default privileges simulated.

Who can message whom: people sharing a household group or business space (`msg_can_contact`). Known limit (ISSUES.md P2): in a group mixing household and business people, members who aren't contacts of each other can't see each other's devices — fine until someone joins Business.

**Client modules:** `messaging/server.js` (the only door to Supabase), `keystore.js` (IndexedDB, AES-GCM under a non-extractable key; Keychain key on iPhone; Web Locks), `account.js` (setup, linking, prekeys, pinned identities, verification), `engine.js` (conversations, fan-out, receive, groups, timers, receipts, delete for everyone, session repair), `ui.js` (the Messages tab), `peek.js` (menu badge).

**Changes from the plan, found while building:**
- **Link code**: compact binary (`LIVEMSG2:`, ~430 characters; QR 73 modules instead of 101). The new device signs the identity key it was *shown*; the phone refuses the link unless that's its real identity — so a lying server is caught at link time and the new device's pinned identity is the true one, with no extra code to compare.
- **Primary identity** is an Ed25519 key only (no X25519).
- **New devices and existing conversations**: a newly linked device holds messages for conversations it doesn't know yet; any of my devices that sees a new sibling sends it each open conversation's shape (name, members, timer — never history) as `sync` "conv", which releases them.
- **Content to my own devices** travels as `sync` copies; group changes go to all my devices directly; receipts never go to my own devices.
- **Contacts "Message" button** deferred: nothing links a contact card to an app user yet. Start a conversation from Messages › New (lists household and business people).
- **Settings**: Messaging's settings live in Messages › ⋯ (Devices & security: devices, link a device, read receipts, crypto check, reset), not the global Settings dialog.
- **Crypto-chunk integrity check** (§2): built 2026-12-13 — `vite.config.mjs` builds messaging/crypto/ and libsodium into their own chunks and writes `/crypto-integrity.json` (files + `CRYPTO_VERSION` from `messaging/crypto/version.js`); `messaging/integrity.js` hashes the served files (SHA-256, WebCrypto) and the Messages tab warns when they change while the version doesn't ("I expected it" accepts). Web only; the iPhone ships its code in the app. `test/messaging-integrity.test.js` fails when messaging/crypto/ changes without a version bump.

**Native (needs a TestFlight build):** `MessagingKeysPlugin.swift` (Keychain wrapping key, …ThisDeviceOnly) and `QrScanPlugin.swift` (AVFoundation QR scanner, iOS 15), registered in `MainViewController`, added to the Xcode project; camera permission text updated. Compile-checked by CI's unsigned `xcodebuild`, **not run on a phone**.

**Verified:**
- `test/messaging-account.test.js` (17) and `test/messaging-engine.test.js` (19) against PGlite with the real migration and row security; every security rule confirmed by a planted bug (identity check at link time, certificate check, identity-change flag, account check, scan verification, sync-only-from-me, conversation binding, delete-only-own, member check, store-before-send, timer start).
- `npm run qa:messaging-ui` — three Chromium profiles (the owner's phone, the owner's browser, the partner's phone) at 390 px against a PostgREST-shaped stand-in on PGlite: setup, linking by pasted code, conversation, delivery, HTML shown as text, copy on the owner's browser, reply, read receipt, card, matching safety numbers, crypto check — 26/26, no page errors, no sideways scroll.
- Real app (local dev): boot check passes; landing and page menu say **Message**; tabs switch and remember; Mail tab unchanged.
- **Not verified:** anything on an iPhone (Keychain plugin, QR scanner, the web view running the crypto) — first TestFlight build; the real Supabase over the network (the stand-in runs the same SQL and policies).

**Still to do:**
- **Step 6, push**: after notifications Phase 2 (APNs) is applied — then a notify function + the Notification Service Extension (sender only).
- ~~The crypto-chunk integrity check (§2).~~ Built 2026-12-13 (see §17).
- Daily cleanup: `msg_prune()` is now called from the daily maintenance function (`daily-briefing.js`) — live once deployed.
- **Deploy** (the owner's OK required) + TestFlight build; then the partner installs TestFlight, sets up on her phone, and links her browser.

---

## 18. Second review — the app layer (2026-10-30)

A second separate agent attacked everything above the crypto core (account, engine, keystore, server functions, sign-out) the way §16 attacked the core. Every finding below was fixed before merging, and each has a test that fails when its fix is reverted (`test/messaging-engine-review.test.js`, plus the account tests and `scripts/check-messaging-migration.mjs`; confirmed by planting each bug back).

**Fixed:**
1. *(P0)* Leaving or being removed kept the conversation's messages on the device indefinitely (the sweep skipped left conversations). → Leaving, removal, or a leave from another of my devices erases them at once; the sweep also cleans any left conversation.
2. *(P0)* Signing out (or switching accounts) left the keys and plaintext in the browser for the next person. → `messaging/signout.js`: the device is removed from the account, the store deleted and the Keychain wrapping key destroyed, on sign-out and account switch.
3. *(P1)* One forged inbox row (the server can add one) made session repair discard the working session, losing every message already in flight. → Repair adds a session; it never discards existing ones.
4. *(P1)* The inbox cursor skipped a row committed after a higher id had been fetched (ids are handed out before commit). → No cursor: rows are fetched from the start and tracked by id once handled.
5. *(P1)* A failure part-way through receiving (an acknowledgement lost, the app stopped) could duplicate messages or mark real ones undecryptable. → A decrypted envelope is parked under the same lock that stores its session record, and filed on the next run.
6. *(P1)* One unreachable device (an old browser with an expired signed prekey) stopped the whole send. → Each device is sealed separately and skipped if unreachable; the sender sees **Not delivered · Retry** only when nobody else got it.
7. *(P1)* A contact I'd verified changing their security code only showed a notice. → Sending to them is refused until I check the new code or choose Send anyway (decision 9 is unchanged for contacts never verified).
8. *(P1)* A linked browser could remove the phone, leaving the account without its trusted device. → Only the phone removes devices; a phone that was removed anyway sets itself up again under the same identity (contacts see no code change).
9. *(P1)* Anyone with a contact could flood their inbox. → Migration `2026-10-31-messaging-limits.sql`: 3000 queued rows an hour per person, 2000 waiting rows per device, 32768 characters per message.
10. *(P2)* Leaving on one of my devices didn't close the conversation on the others.
11. *(P2)* Messages held for unknown conversations weren't bounded. → Kept 7 days, at most 1000.
12. *(P2)* With read receipts off, I still saw other people's. → Off hides both ways (Signal's rule).
13. *(P2)* Two tabs could overwrite each other's conversation changes. → One lock per conversation for every local read-then-write.
14. *(P3)* Contacts could read when each of my devices was last used, and drain my one-time prekeys. → `last_seen_at` is no longer readable; 200 prekey claims an hour per person.

**Found while fixing:** a contact who set up again (new install or reset) never received an existing conversation — their new device held its messages forever. Now a device I'm writing to for the first time is sent the conversation's shape (group, then timer) right after the message, which releases it. And in the UI check: a browser linked moments before a new conversation missed it (the phone's one-minute device cache) — linking now refreshes the phone's list of its own devices, and a copy of my own message for a conversation a device hasn't learned yet is held and released like any other.

**Verified:** 114 messaging tests (`test/messaging-*.test.js`) against PGlite with both migrations; 13 of the fixes confirmed by planting the bug back (each makes tests fail); `npm run qa:messaging-ui` 28/28, now including sign-out (device removed, store deleted); crypto QA passes; full suite 3215 passing; build passes.

**Migration 2026-10-31** is additive (no DROP), re-runnable, and checked by `scripts/check-messaging-migration.mjs` (89 checks over both migrations). **Applied 2026-10-30** via execute_sql (additive part, then the revokes and column grant separately); verified afterwards: `msg_rate` has row security and no access for signed-in users or anon, `msg_rate_take` isn't callable by them, `last_seen_at` isn't selectable while the key columns are, the new `msg_send` / `msg_claim_prekey` bodies are live; recorded in `schema_migrations` (20261031090000).

## 19. Identity-signed device removals (2026-11-24)

Closes the P1 "Messaging trusts the server for device removal" (ISSUES.md, from the
Documents crypto review). Until now a removed linked device was "removed" only by
`msg_devices.revoked_at`, which the server sets; its certificate still verified, so
a server that cleared the mark kept it in everyone's fan-out.

- **Statement** (`messaging/crypto/removals.js`): `LiveMsg/devices-removed/v1 ‖ userId ‖
  generation ‖ sorted removed device ids`, signed by the person's identity key (only
  on the phone). Verified against the identity the reader **pinned**, never one the
  server supplied.
- **Table** `msg_device_removals` (migration 2026-11-24): one row per person —
  generation, `removed_device_ids uuid[]` (≤ 500), sig. Readable by anyone who can
  message them (`msg_can_contact`), written only by the owner, MFA policy.
- **Phone removes a device**: signs the cumulative list (+1 generation), publishes it,
  then sets `revoked_at` as before. A linked device removing another linked device can
  only set `revoked_at`; the phone's next `maintain` signs that in.
- **Senders** (`resolveDevices`): skip any device on a verified list, and keep the union
  of every list they've verified per identity (`removedSeen` in the keystore), so a
  server serving an older list can't un-remove a device. A new identity (reset) starts
  a fresh list. A failed read counts as "no list" — what's already been seen still holds.
- Tests: `test/messaging-device-removals.test.js` (a server clearing `revoked_at`, a
  rolled-back list, a forged list, a linked-device removal, row security).

## 20. Photos in messages (2026-12-13)

The owner asked for photos (the "later" list, §13). Built close to the design there: compressed on the device, encrypted, size-capped. The encrypted copy is not deleted the moment it's delivered (the store can't tell when every device has it); it goes after 30 days, or at once on delete-for-everyone.

- **On the device** (`messaging/photos.js`): the picked picture is redrawn as a JPEG, longest side 1600 px (re-encoding drops location and camera details), under 6 MB, plus a 24 px preview. `messaging/crypto/attachments.js` encrypts it with a fresh 32-byte key (XChaCha20-Poly1305, blob = "LMA1" ‖ nonce ‖ ciphertext).
- **Stored** encrypted in R2 at `m/<blob id>` through the doc-storage Edge Function (tier `msg`). Uploading first claims the id with `msg_blob_claim` (migration `2026-12-13-msg-photos.sql`), naming the conversation's members as its readers (each a contact or someone the sender shares a conversation with, `msg_can_see`); 60 an hour per person. Old rows are cleared by claims and by the daily `msg_prune`. Only the sender and the readers get a download link (`msg_blob_readable`), only the sender a delete link. The table holds no key.
- **The envelope** (type `photo`) carries the blob id, the key, the blob's SHA-256, size, width, height, the preview and an optional caption — all inside the Double Ratchet. A receiver checks the size and hash before decrypting, so a store that swaps the bytes is refused ("This photo didn't match what was sent").
- **How long:** R2 deletes `m/` objects after 30 days (bucket lifecycle rule "Messages photos 30 days", set 2026-12-13); delete-for-everyone deletes the sender's stored copy at once. A device that has downloaded a photo keeps it with its message and drops it when the message goes (expired, deleted, conversation left: `sweepAll`). The longest disappearing timer is 4 weeks, so photos in timed conversations are gone everywhere before the store's copy expires; in a conversation with the timer off, a device that never opened a photo within 30 days sees "This photo is no longer available".
- **Older builds** drop a photo message (they don't know the type); the merge's TestFlight build and the web deploy update both together.
- An independent review (2026-12-13) found a mixed-group failure, unpruned rows, the deletion wording and small UI leaks; all fixed before merging (ISSUES.md).
- **Not done:** several photos at once, video, saving to the camera roll, full-resolution originals.
- Tests: `test/messaging-photos.test.js` (crypto, envelope rules, the access functions in Postgres, end to end with a tampered blob), `test/documents-edge-function.test.js` (tier `msg`).

## Decision history (moved from .claude/agents/messaging.md 2026-12-15)

The messaging agent's decision notes and rules as they stood on 2026-12-15, moved here verbatim (its original section headings kept). The agent now keeps a short map and the rules that still constrain a change.

## Read first
- **MESSAGING_DESIGN.md** — every product and protocol decision (owner,
  2026-10-29/30), the data model, egress budget and build order. Don't reopen a
  decision there; ask the owner.
- Root **CLAUDE.md** (Supabase cautions — no polling loops on tables; migrations are
  gated) and **ARCHITECTURE.md** (§8 background jobs, §19 shared infra).

## Post-quantum (PQXDH, 2026-12-12 — PQ_MIGRATION_DESIGN.md step 2)
- New sessions use PQXDH when the other device has signed ML-KEM-1024 prekeys
  (`messaging/crypto/pq.js`, table `msg_pq_prekeys`, RPC `msg_claim_pq_prekey`);
  classic X3DH only for a device with none (an older build). Type-3 first messages
  go only to devices that published PQ prekeys.
- Never fall back to classic for a device remembered in `pqPeers` (downgrade guard).
  A classic session is replaced by a PQXDH one on the next send once the peer has
  PQ prekeys.
- `msg_claim_prekey` and `msg_claim_pq_prekey` reach anyone `msg_can_see` allows.

## Decisions (owner, 2026-10-29/30 — see MESSAGING_DESIGN.md §0)
- Web and iPhone. **Phones are the trusted devices**; browsers and the laptop app are
  linked from a phone by QR. The partner moves to the TestFlight app.
- **One key per device; no history on newly linked devices.**
- **Signal's protocol (X3DH + Double Ratchet) implemented here on libsodium**, not
  Signal's own library.
- v1 content: **text + app cards**. **Groups from the start**; **any member** can
  rename, add, remove or leave.
- Message page = **Messages | Mail** tabs. Phone notifications show the **sender
  only**; browsers get an unread badge, no pop-ups.
- Verification **prompted, not required**. **Disappearing by default, 1 week**;
  delete for everyone; **read receipts** (per-person switch); **no typing
  indicators**; **no editing**.

## Crypto core rules
- The rest of the app imports **only `messaging/crypto/index.js`** — never the files
  behind it. Keep that API narrow.
- **Never hand-roll a primitive.** Everything comes from libsodium via
  `messaging/crypto/sodium.js` (pinned to `libsodium-wrappers-sumo` **0.7.15
  exactly** — 0.7.16's ESM build is broken, see PAPERCUTS.md).
- **Load it lazily** (`await import(...)`) when Messages opens: libsodium is about
  350 KB gzipped and must not slow the app's boot.
- Every function is **pure**: it returns a new record/state and never mutates its
  input, so a failed decrypt can't damage a session. Callers store the new record
  **before** sending, and delete a used one-time prekey **after** storing.
- A sender's device keys come from its **certificate** (both signatures verified
  against the identity key stored for that person), never from the message itself.
- **App-layer rules the core can't enforce** are listed in MESSAGING_DESIGN.md §4 and
  at the top of `messaging/crypto/session.js`: store-before-send under a lock, the
  prekey seen-store, sender authorization for `sync`/`control`, failed-decrypt rate
  limits, card thumbs only via proxy or on tap. Every step that wires the core into
  the app must implement and test them.
- Tests: `test/messaging-*.test.js` (RFC 4231/5869 vectors, seeded property tests for
  reordering/loss/simultaneous starts, tampering, replays) and
  `npm run qa:messaging-crypto` (the self-test in headless Chromium). A crypto
  change isn't done until both pass and a planted bug in the area you touched is
  caught by a test.

## Modules (step 2–3, 2026-10-30)
- `messaging/server.js` — the only door to Supabase (`createMessagingServer(transport)`
  + `createRestTransport` for PostgREST). Every read names columns; nothing loops.
- `messaging/keystore.js` — on-device storage (IndexedDB, AES-GCM under a
  non-extractable key; on iPhone the wrapping key comes from the Keychain) and
  `withLock` (Web Locks across tabs).
- `messaging/account.js` — phone setup, linking by code, prekey upkeep, pinned
  identities (first key seen is pinned; a change flags "security code changed"),
  safety numbers and QR verification.
- `messaging/engine.js` — conversations, fan-out, receive, groups, timers, receipts,
  delete for everyone, session repair, holding messages for conversations a new
  device doesn't know yet (released by a `sync` "conv" from my other device).
- `messaging/ui.js` — the Messages tab (`mountMessages(root, deps)`), imported by
  app.js the first time the tab opens; `messaging/peek.js` — the menu badge's
  one-id inbox check (no crypto). app.js glue is under "Message page: Messages | Mail
  tabs" next to `showMailApp` (tabs, card sources/openers, badge); keep it thin.
- Native: `ios/App/App/MessagingKeysPlugin.swift` (Keychain wrapping key) and
  `QrScanPlugin.swift` (AVFoundation QR, iOS 15), registered in MainViewController,
  reached via `native-bridge.js` `nativeMessagingKeys()` / `nativeQrScan()`.
- UI check: `npm run qa:messaging-ui` (three Chromium profiles against a PGlite
  stand-in for Supabase; phone width; screenshots).
- Tests run against a real Postgres with the real migration and row security:
  `test/messaging-pglite-harness.js` (PGlite) + `test/messaging-account.test.js`,
  `test/messaging-engine.test.js`; `scripts/check-messaging-migration.mjs` for the
  SQL access rules. The `msg_` tables are LIVE (applied 2026-10-30) — any change is
  a new, gated migration. The harness and the check script apply **every** messaging
  migration in order (`2026-10-30-messaging.sql`, `2026-10-31-messaging-limits.sql`);
  add a new one to both lists.
- `messaging/signout.js` — sign-out and account switch forget messaging on the device
  (remove the device, delete the store, destroy the Keychain key). Wired from app.js
  `purgeLocalMessaging`.

## App-layer rules from the second review (MESSAGING_DESIGN.md §18) — keep them
- Receive has **no cursor**: rows are fetched from the start and tracked by id
  (`doneRows`); a decrypted envelope is parked (`pend:<rowId>`) under the same lock
  that stores its session record, then filed.
- Session repair **adds** a session; never discard existing sessions.
- Fan-out seals **per device** and skips the unreachable; status "failed" (Not
  delivered · Retry) only when no one else got it. A device written to for the first
  time is sent the conversation's shape (`introduce`).
- A **verified** contact whose code changed blocks sending (`SAFETY_CHANGED`) until
  acknowledged; unverified ones only show the notice (decision 9).
- Leaving / removal / a leave from my other device **erases** the conversation's
  messages here. Held messages: 7 days, 1000 total.
- Only the phone removes devices; a removed phone re-registers under the same identity.
- **Removals are identity-signed** (the owner's go-ahead 2026-11-24; migration
  2026-11-24-msg-device-removals.sql, `messaging/crypto/removals.js`): the phone signs
  the full list of its owner's removed devices (`msg_device_removals`, one row per
  person, generation number). `resolveDevices` skips every device on a list that
  verifies against the **pinned** identity, whatever `revoked_at` says, and keeps the
  union of every list it has seen (`removedSeen`), so an older list can't bring a
  device back. A removal made on a linked device is server-only until the phone's next
  `maintain` signs it in.
- Read receipts off hides others' receipts too.
- Server limits (migration 2026-10-31): ciphertext ≤ 32768 chars, 3000 queued rows/hour
  per person, 2000 waiting rows per device, 200 prekey claims/hour; `last_seen_at`
  isn't readable. Envelope limits (`LIMITS`) must keep the largest envelope under the
  ciphertext cap.

## Calls (CALLS_DESIGN.md — agreed 2026-11-29, not built)
- Calls ride on messaging: offers/answers are a sealed `call` envelope type; a per-call
  key encrypts the fast signals on a private Realtime channel. 1:1 and groups up to 4
  (mesh), same contacts as Messages, CallKit + VoIP push on the iPhone, Cloudflare TURN.
- **Step 0's Call Test was removed (owner, 2026-12-13):** the Beta page, its messaging module
  and the `CallTest` plugin are gone; its two `calltest:` realtime policies are dropped by
  `migrations/2026-12-13-remove-call-test.sql` (applied 2026-12-13). Nothing calls yet;
  real calls start at CALLS_DESIGN.md step 1. What step 0 learned is in CALLS_DESIGN.md.
- **Push for calls (2026-11-30):** `ios/App/App/CallCenter.swift` — the one CallKit provider +
  PushKit registry, started in AppDelegate (a VoIP push must be reported to CallKit at once or
  iOS stops delivering them), plus the `LivPush` (tokens) plugin. `CallCenter` still queues call events for the
  calls plugin to come.
  `push-device.js` uploads tokens; `supabase/functions/push` sends (test alerts, VoIP rings).
  Step 0 found: the `voip` background mode is required for the call screen at all, and a
  locked phone can only be rung by a VoIP push.

- **Crypto-chunk integrity check (2026-12-13):** `messaging/integrity.js` + `messaging/crypto/version.js` + the `crypto-integrity` plugin in vite.config.mjs. **Any change in messaging/crypto/ (or the libsodium pin) bumps `CRYPTO_VERSION` and `SOURCE_HASH`** — test/messaging-integrity.test.js prints the new hash.
- **Calls (2026-12-14, CALLS_DESIGN):** `messaging/calls.js` (the manager: invite over the ratchet, sealed signals on `call:<conv>:<call>`, mesh ≤ 4, 45 s ring, busy/declined/missed/answered-elsewhere), `messaging/crypto/callkey.js`, `messaging/call-ui.js` (ring + in-call screen), the 📞/🎥 buttons in a thread, envelope type `call` (never stored; the thread gets a system `call` line). Rings: `push` op `call`/`missed` (callees checked with `msg_can_see` as the caller) and `ring:<user>` pings while the page is visible (app.js `syncRingChannel`). iOS: `LivCallPlugin` in `CallCenter.swift`. Migration 2026-12-14-calls.sql (topic functions + 4 realtime.messages policies). STUN only — the TURN Worker waits for the owner's Cloudflare key; no rekey on leave, no Calls tab or Join bar yet.
- **Photos (2026-12-13, MESSAGING_DESIGN §20):** `messaging/photos.js` + `messaging/crypto/attachments.js`; encrypted blobs in R2 `m/<id>` via doc-storage tier `msg`; `msg_blobs` + `msg_blob_claim/readable/deletable` (migration 2026-12-13-msg-photos.sql); R2 lifecycle deletes `m/` after 30 days.
- **Messages is only for Liv users** (owner, 2026-12-13): no invite links or SMS for people outside Liv.
