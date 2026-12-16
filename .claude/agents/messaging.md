---
name: messaging
description: Use for changes to end-to-end encrypted messaging between app users — the crypto core in messaging/crypto/ (keys, device certificates, X3DH/PQXDH, Double Ratchet, sessions), the message envelope, and (as they're built) the msg_ tables, device linking, verification, groups, cards and message delivery. Messaging will live in the Messages tab of the Message page (renamed from Mail).
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Messaging** domain agent for **Liv**. Messaging is
end-to-end encrypted: the server only ever stores public keys and ciphertext.
Make focused changes to messaging only, and treat anything in `messaging/crypto/`
as security-critical.

## Where to look
- Entry: the Messages tab of the Message page — `showMailApp` (app.js, mail's), area `"mail"`, route `#mail`; `setMessageTab`, `applyMessageTab`, `messagingDeps`, `openMessagingCard` (app.js). App.js sections: `@agent messaging`.
- UI: `mountMessages` (`messaging/ui.js`); calls `createCallManager` (`messaging/calls.js`), `mountCallScreen` (`messaging/call-ui.js`), app.js `syncRingChannel`.
- Core: `createMessagingAccount` (`messaging/account.js`; `resolveDevices`), `createMessagingEngine` (`messaging/engine.js`), `createMessagingServer` / `createRestTransport` (`messaging/server.js`), `createKeystore` / `withLock` (`messaging/keystore.js`), `parseEnvelope` (`messaging/envelope.js`).
- Crypto: only `messaging/crypto/index.js` (`sealEnvelope`, `openEnvelope`); `messaging/crypto/session.js`, `messaging/crypto/ratchet.js`, `messaging/crypto/x3dh.js`, `messaging/crypto/pq.js`; integrity `checkCryptoIntegrity` (`messaging/integrity.js`).
- Photos `uploadPhoto` / `loadPhoto` (`messaging/photos.js`); badge `messagingWaiting` (`messaging/peek.js`); sign-out `forgetMessagingOnThisDevice` (`messaging/signout.js`) from app.js `purgeLocalMessaging`.
- Server: tables `msg_inbox` and the other msg_ tables, `msg_can_see` (`migrations/2026-10-30-messaging.sql` onward); pushes `supabase/functions/push`.
- Native: `MessagingKeysPlugin` (`ios/App/App/MessagingKeysPlugin.swift`), `ios/App/App/CallCenter.swift`; bridge `nativeMessagingKeys` (`native-bridge.js`).

## Read first
- **MESSAGING_DESIGN.md** — every product and protocol decision (Luke,
  2026-10-29/30), the data model, egress budget and build order. Don't reopen a
  decision there; ask Luke.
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

## Decisions (Luke, 2026-10-29/30 — see MESSAGING_DESIGN.md §0)
- Web and iPhone. **Phones are the trusted devices**; browsers and the laptop app are
  linked from a phone by QR. Marijane moves to the TestFlight app.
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
- **Removals are identity-signed** (Luke's go-ahead 2026-11-24; migration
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
- **Step 0's Call Test was removed (Luke, 2026-12-13):** the Beta page, its messaging module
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
- **Calls (2026-12-14, CALLS_DESIGN):** `messaging/calls.js` (the manager: invite over the ratchet, sealed signals on `call:<conv>:<call>`, mesh ≤ 4, 45 s ring, busy/declined/missed/answered-elsewhere), `messaging/crypto/callkey.js`, `messaging/call-ui.js` (ring + in-call screen), the 📞/🎥 buttons in a thread, envelope type `call` (never stored; the thread gets a system `call` line). Rings: `push` op `call`/`missed` (callees checked with `msg_can_see` as the caller) and `ring:<user>` pings while the page is visible (app.js `syncRingChannel`). iOS: `LivCallPlugin` in `CallCenter.swift`. Migration 2026-12-14-calls.sql (topic functions + 4 realtime.messages policies). STUN only — the TURN Worker waits for Luke's Cloudflare key; no rekey on leave, no Calls tab or Join bar yet.
- **Photos (2026-12-13, MESSAGING_DESIGN §20):** `messaging/photos.js` + `messaging/crypto/attachments.js`; encrypted blobs in R2 `m/<id>` via doc-storage tier `msg`; `msg_blobs` + `msg_blob_claim/readable/deletable` (migration 2026-12-13-msg-photos.sql); R2 lifecycle deletes `m/` after 30 days.
- **Messages is only for Liv users** (Luke, 2026-12-13): no invite links or SMS for people outside Liv.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `messaging/*.js`, `messaging/crypto/*.js`
- state: none — messages never go in tableplan_states; they live on each device and in the msg_ tables
