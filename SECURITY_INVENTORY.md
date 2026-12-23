# Security inventory: what Liv depends on

The weekly **security watch** (a scheduled task, the owner 2026-12-11) reads this file and checks security news and advisories against it. **Keep it current:** a PR that adds or removes a crypto primitive, a crypto or parsing library, a place secrets live, or an outside service updates this file in the same PR. A stale inventory makes the watch miss things.

Last full review: 2026-12-11. Services and Edge Functions brought up to date by the security watch, 2026-12-14.

## 1. Cryptography in use

| Where | Primitive | What it protects | Notes |
|---|---|---|---|
| Safe: files, names, logins, file keys (`documents/crypto/`) | XChaCha20-Poly1305 (libsodium secretbox / secretstream), 256-bit keys | Everything in the Safe at rest | Symmetric |
| Safe: vault keys → devices | **X-Wing** (ML-KEM-768 + X25519, `@noble/post-quantum`) hybrid grants; legacy X25519 `crypto_box_seal` grants still readable | Each vault key | PQ_MIGRATION_DESIGN.md step 1, merged 2026-12-09 |
| Safe: recovery sheet | Argon2id (`crypto_pwhash`) → anchor key (symmetric) + X25519 and X-Wing recovery keys | Restoring a vault | Code is about 140 bits |
| Safe: Logins key | BLAKE2b-256 keyed derivation from the vault key | Passwords | |
| Device identity, certificates, grants, statements | Ed25519 | Who may hold keys | Forgery risk only, not past data |
| Messaging (`messaging/crypto/`) | **PQXDH** (X3DH + ML-KEM-1024, `messaging/crypto/pq.js`, signed PQ prekeys in `msg_pq_prekeys`) + Double Ratchet: X25519, Ed25519, HKDF-SHA256, HMAC-SHA256, XChaCha20-Poly1305; classic X3DH only with devices on older builds | Messages and call invites (each carries the call key) | PQ step 2, 2026-12-12. Call media (WebRTC DTLS-SRTP) won't be post-quantum |
| Liv's memory facts and away replies (`assistant-memory-crypto.js`, `liv-memory`, `liv-assistant/seal.bundle.js`) | **X-Wing** (`documents/crypto/pq.js`, key in `assistant_liv_kems`) once a device has published it; classic X25519 `crypto_box_seal` for older facts and until then. BLAKE2b key derivation | Personal memory facts, replies finished while away | PQ step 3, 2026-12-12 |
| Liv's kept chats (`assistant_chat_archive`) | XChaCha20-Poly1305 under the person's Liv chat key, like the synced chat | Past chats | 2026-12-22 |
| Server access to a person's Liv memory (`assistant_server_access`, opt-in, off by default) | **X-Wing** seal of Liv's derived keys (never the vault key) to the `liv-memory` function's key, derived (BLAKE2b) from the Supabase Vault secret `liv_memory_access_seed` | Personal memory and kept chats of people who turned it on | The owner, 2026-12-22. Whoever holds the service role key can read the seed, so it also opens these. Seed not created yet |
| Web lock (`documents/web-lock.js`) | WebAuthn passkey PRF → HKDF-SHA256 | Unlocking the Safe on a laptop | Passkey signatures are P-256 (ES256) |
| iPhone lock (`DocumentsLockPlugin.swift`) | Keychain item, `.userPresence` (Face ID), WhenPasscodeSetThisDeviceOnly | Unlocking the Safe | |
| Device key stores (`MessagingKeysPlugin.swift`, `messaging/keystore.js`) | Keychain (AfterFirstUnlockThisDeviceOnly); WebCrypto AES-GCM non-extractable wrapping key in IndexedDB | Device keys at rest | |
| Each phone's Liv share key (`assistant-share.js`, `ShareTokenStore.swift`) | 256-bit random secret; only its SHA-256 on the server (`assistant_share_keys`); Keychain, AfterFirstUnlockThisDeviceOnly, app + share extension | The share sheet's chat, and (2026-12-22) Siri adding one event, task or grocery line at a time — add only, 25 per 10 min | Revocable in Settings › Assistant |
| Newspaper logins for signing back in (`ArticleReaderPlugin.swift` `PaperLoginKeychain`, `news-auto-signin.js`) | Keychain generic password, service `com.mrlukedevans.live.paper-logins`, AfterFirstUnlockThisDeviceOnly, not synchronizable, **no Face ID** (owner, 2026-12-15) | Each paper's email + password, so Liv can sign back in by itself | Plaintext to any code running in the app after first unlock. Typed into the paper's page from WebKit's isolated client world, main frame and the paper's own hosts only. Never sent to Liv's server; the master copy is the Personal Safe. PAPER_AUTO_SIGNIN_DESIGN.md |
| 2FA codes (`documents/passwords/totp.js`, Supabase MFA) | TOTP (HMAC-SHA1/256) | Sign-in second step; stored 2FA secrets | |
| Messages photos (`messaging/crypto/attachments.js`, `messaging/photos.js`) | XChaCha20-Poly1305 with a fresh 32-byte key per photo; SHA-256 of the blob; key and hash inside the ratchet envelope | Pictures sent in Messages (R2 `m/`, readers checked by `msg_blob_readable`) | Anyone with the key and the blob reads that one photo |
| Calls (`messaging/calls.js`, `messaging/crypto/callkey.js`, `call-ui.js`) | A fresh 32-byte call key per call, sent inside the ratchet invite; every signal on the Realtime channel (SDP offers/answers with their DTLS fingerprints, ICE candidates, hang-ups) sealed with XChaCha20-Poly1305, call id as associated data. Media: WebRTC DTLS-SRTP device to device; STUN `stun.cloudflare.com` only (no relay yet). Rings: VoIP push (`push` op `call`, callees checked with `msg_can_see`) and `ring:<user>` pings | Audio/video calls, up to 4 people | The call key isn't replaced when someone leaves (later rekey). STUN sees each device's public IP; calls behind strict NATs fail until TURN. Not post-quantum (DTLS) |
| Messages code integrity (`messaging/integrity.js`, `/crypto-integrity.json`) | SHA-256 (WebCrypto) over the built crypto chunks, compared with the last run | Shows a silent change to the encryption code on the web (not a defence against a malicious deploy) | A false alarm or a missed warning |
| Leak check (`documents/passwords/checks.js`) | SHA-1 k-anonymity prefix to Have I Been Pwned | Password breach check | Only 5 hex chars leave the device |
| OAuth state, presynth keys (`netlify/functions/_oauth-state.js`, `_presynth-key.mjs`) | HMAC-SHA256 | OAuth flows, signed URLs | |
| R2 presigned URLs (`documents/s3-presign.js`, `doc-storage`, `photo-sync`) | AWS SigV4 (HMAC-SHA256) | Upload and download of ciphertext and thumbnails | |
| Push (`supabase/functions/push/apns.ts`) | APNs ES256 JWT (P-256 ECDSA) | Notifications (iPhone only; Web Push is no longer sent, `web-push` removed 2026-12-14) | Notifications show the sender only, never message or document content (PQ_MIGRATION_DESIGN.md) |
| Hashing (photos, health, content store, extension) | SHA-256 | Dedupe ids, not secrets | |
| Transport | TLS run by Supabase, Netlify, Cloudflare, Apple and Google | Everything in transit | Nothing for Liv to configure |

## 2. Libraries that matter for security

Pinned exact unless noted. Check releases and advisories for each:

- `libsodium-wrappers-sumo` 0.7.15: all of the Safe's and Messaging's classical crypto.
- `@noble/post-quantum` 0.8.0 (and its `@noble/hashes`, `@noble/curves`): X-Wing — the Safe, and since 2026-12-12 Liv's memory (bundled into the `liv-memory` and `liv-assistant` seal bundles); ML-KEM-1024 — Messaging's PQXDH (2026-12-12).
- `tldts` 7.5.5: password-to-site matching (Public Suffix List).
- `qrcode-generator` 2.0.4: device linking QR.
- **Parsers of untrusted files** (a parsing bug in any of these is a real risk): `fast-xml-parser` ^5.12.1 (MusicXML, xlsx and docx import, news feeds, the Dutch reader), `pdfjs-dist` ^4.10 (PDF viewing), `docx`, `fflate` (zip), `katex`, `opensheetmusicdisplay`, the `@tiptap/*` / `yjs` / `y-protocols` editors.
- `@capacitor/*` 6.x: the iPhone shell and plugin bridge.
- Build-time only, never shipped in the app or functions: `node-gyp` (via `opensheetmusicdisplay` → `gl`) brings in `tar` and `undici`. Advisories against these are low priority (see ISSUES.md).

## 3. Platforms and services

- **Apple:** iOS (WebKit in the app's web view; minimum iOS 15 today, iOS 26 planned), Keychain, Face ID, Sign in with Apple (native, for signing in to Liv — `apple-signin.js`, identity token + SHA-256 nonce checked by Supabase), HealthKit, PhotoKit, AlarmKit, ShazamKit, APNs, TestFlight.
- **Supabase** (project `noyocjcltrenwdovqrql`): Postgres with row security on every table plus the restrictive MFA policy, Auth (email, Google, Apple; TOTP 2FA), Edge Functions (`liv-assistant`, `liv-mcp`, `liv-memory`, `liv-web`, `doc-storage`, `photo-sync`, `health-sync`, `push`, `azure-tts`, `tax-read`, `finance-nightly`, `podcast-upcoming`, `weather-alerts`), Storage. **Backups and PITR hold copies of every row**, ciphertext included.
- **Netlify:** site and functions; all third-party API keys live in its environment variables.
- **Cloudflare R2:** Safe ciphertext, everyday documents, photo thumbnails, Ambient's public sleep-sound recordings (`ambient/`).
- **Google:** Gmail API, Google Calendar, OAuth sign-in. **SimpleFIN:** bank data.
- **AI providers:** Anthropic (Liv, Duet connector, and `tax-read`, which sends tax-form text after `taxes/mask.js` masks SSNs and account numbers; it refuses text that still looks like an SSN, stores nothing and logs no text); Azure TTS; Google Text-to-Speech.
- **Liv's web access** (`liv-web`): Brave Search API (`BRAVE_SEARCH_API_KEY`; SearXNG on the home server later) and Cloudflare DNS-over-HTTPS (`cloudflare-dns.com`), used to resolve a site's address before fetching it so private addresses are refused. Fetched pages are untrusted input to Liv.
- **Other keyed vendors** (keys in Netlify env vars; no private-tier data sent): Resend (outgoing email), SerpAPI, TMDB, Instacart, Google Maps / Places / Sheets / Docs, BiblioCommons. Keyless public feeds (news RSS, ESPN, TheSportsDB, Open-Meteo, api.weather.gov, NOAA, Iowa Mesonet, Apple iTunes / Podcasts search) are parsed as untrusted input.
- **GitHub:** repo `LukeDEvans/tableplan`, Actions (auto-merge, TestFlight, Supabase function deploys) with repo secrets. `doc-storage` fetches Ambient recordings from the repo's `ambient-audio/` (raw.githubusercontent.com, file names checked against one pattern) to copy them into R2 the first time they're asked for (2026-12-20).
- **Chrome extension** (`chrome-extension/`).
- **Liv's browser** (`LivBrowserPlugin.swift`, `browser.js`): WebKit `WKWebView`, one website data store per Liv account, tracker blocking, HTTPS first, no script message handlers. WebKit advisories matter here.
- **Home Assistant** (`home-assistant.js`): WebSocket API reached from the device; on the iPhone the address and token are their own Keychain item (service `com.mrlukedevans.live.liv-secrets`, WhenUnlockedThisDeviceOnly, 2026-12-13), elsewhere the encrypted `liv-home` store; never synced.
- **Passwords copy** (iPhone): `UIPasteboard` with `.localOnly` + `.expirationDate` (LinkOut `copySecret`, 2026-12-13), so a copied password never reaches Universal Clipboard.

## 4. Where secrets live

Netlify environment variables (vendor keys); GitHub repo secrets (Apple signing, `SUPABASE_ACCESS_TOKEN`); Supabase function secrets (APNs key, R2 keys, AI keys); device Keychain and IndexedDB (user keys, never on a server in plaintext; newspaper logins in the Keychain without Face ID, 2026-12-15). The Safe's contents are never readable by any server or by any AI, Liv included.

## 5. What counts as relevant news

A finding is relevant when it touches something in sections 1 to 4: a weakness in a primitive or parameter set Liv uses; an advisory or new release fixing a security bug in a listed library (at the version range Liv uses); a platform or service security incident (Supabase, Netlify, Cloudflare, Apple, Google, GitHub, Anthropic) affecting how Liv's data is stored or reached; or new official guidance (NIST, CISA, NSA, Apple) that changes what is considered safe for something Liv does. General security news that touches none of these isn't relevant.
