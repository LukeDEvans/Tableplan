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
- **MESSAGING_DESIGN.md** (product and protocol decisions, data model, egress budget, build order; its "Decision history" holds what moved out of this file), **CALLS_DESIGN.md** (a Liv Project doc), **PQ_MIGRATION_DESIGN.md**. Don't reopen a decision; ask the owner.
- CLAUDE.md applies (no Supabase polling, MFA policy on new tables, migrations via execute_sql, deploys need the owner's OK); ARCHITECTURE.md §8, §19.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `messaging/*.js`, `messaging/crypto/*.js`
- state: none — messages never go in tableplan_states; they live on each device and in the msg_ tables

## Rules (keep these)
**Crypto core (`messaging/crypto/`)**
- The app imports only `messaging/crypto/index.js`, lazily when Messages opens (libsodium ~350 KB must not slow boot). Keep that API narrow.
- Never hand-roll a primitive: libsodium via `messaging/crypto/sodium.js`, pinned to `libsodium-wrappers-sumo` 0.7.15 exactly (0.7.16's ESM build is broken).
- Every function is pure (returns a new record, never mutates). Store the new record before sending; delete a used one-time prekey after storing.
- A sender's device keys come from its certificate (both signatures checked against the pinned identity), never from the message.
- Any change in `messaging/crypto/` (or the libsodium pin) bumps `CRYPTO_VERSION` and `SOURCE_HASH` (`messaging/crypto/version.js`; test/messaging-integrity.test.js prints the hash).
- PQXDH when the other device has signed ML-KEM-1024 prekeys (`msg_pq_prekeys`); never fall back to classic for a device in `pqPeers` (downgrade guard).
- App-layer rules the core can't enforce are at the top of `messaging/crypto/session.js` and MESSAGING_DESIGN.md §4: store-before-send under a lock, prekey seen-store, sender authorization for `sync` / `control`, failed-decrypt limits, card thumbs only via proxy or on tap.

**Engine and server**
- `messaging/server.js` is the only door to Supabase; every read names columns, nothing loops. The badge (`messaging/peek.js`) reads one id, no crypto, never while hidden.
- Receive has no cursor: rows tracked by id (`doneRows`); a decrypted envelope is parked (`pend:<rowId>`) under the same lock that stores its session record.
- Session repair adds a session; never discard existing ones. Fan-out seals per device and skips the unreachable; "failed" only when no one got it.
- A verified contact whose code changed blocks sending (`SAFETY_CHANGED`) until acknowledged; unverified ones only see the notice.
- Leaving / removal erases the conversation here. Held messages: 7 days, 1000 total.
- Only the phone removes devices; removals are identity-signed lists (`msg_device_removals`, `messaging/crypto/removals.js`), and `resolveDevices` keeps the union of every list seen.
- Server limits: ciphertext ≤ 32768 chars; envelope `LIMITS` must keep the largest envelope under it.
- Messages is only for Liv users (no invite links or SMS). No typing indicators, no editing; disappearing by default (1 week).

**Calls and photos**
- Call envelopes (`call`) are never stored; signals sealed with a per-call key on `call:<conv>:<call>`; mesh ≤ 4. A VoIP push must be reported to CallKit at once (`ios/App/App/CallCenter.swift`). STUN only until the TURN Worker exists.
- Photos: encrypted blobs in R2 `m/<id>` via doc-storage tier `msg` (`msg_blobs`), deleted after 30 days.

**Tables**
- The msg_ tables are live: any change is a new migration, added to both the PGlite harness list and `scripts/check-messaging-migration.mjs`.
- app.js glue (the Messages tab, rings, sign-out purge) stays thin; `purgeLocalMessaging` must keep deleting the store and the Keychain key.

## Verify
- `test/messaging-*.test.js` (PGlite harness with the real migrations), `npm run qa:messaging-crypto` (a crypto change also needs a planted bug caught), `npm run qa:messaging-ui` after UI changes. Swift (Keychain, QR, CallKit) ships as a TestFlight build.
