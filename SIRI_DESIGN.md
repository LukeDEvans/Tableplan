# Siri in Liv: design & as built

Status: **Built (2026-12-22, PR #589; syncing right away, `claude/siri-sync`). Asked for by the owner, 2026-12-22.** iPhone only; ships by TestFlight. No Netlify deploy, database change or new permission; two Supabase functions (liv-assistant, liv-mcp). Compiled against the iOS 27 SDK; **not yet tried on a phone** (§6).

This is not the old Siri voice command (a Shortcut plus a passphrase, removed 2026-10-14). It is built into the app and needs no setup beyond opening Liv once after the update.

## 1. Decisions

The owner, 2026-12-22:
1. **A plain "play"** resumes what was last playing, or starts the queue if there is nothing to resume. That includes "play music in Liv".
2. **iOS 27 only.** Both phones qualify; no fallback for older ones.
3. **Build it all:** Listen, Calendar, Tasks, Mail and groceries.
4. **Things added by voice sync right away**, using the phone's Liv share key, add only (§5).

Made while building, for the owner to change if he likes:
- **Household additions are confirmed by Siri first** (assistant decision 18: shared Household edits always ask). Personal ones aren't, and neither are household tasks on the owner's phone: he decided the same day that Liv may change tasks without asking.
- **Email only opens a new message.** Siri never writes or sends one.
- **Finance, Health, Documents and the Safe can't be reached.** Siri also can't read the calendar or task list, only add.

## 2. What can be said

| Say | What happens |
|---|---|
| "Play / resume in Liv" | Resumes, else the queue |
| "Play <song, artist, album, playlist> in Liv" | Apple Music, or a playlist or Favorite songs saved in Liv |
| "Play <show> in Liv", "the latest episode of <show>" | A podcast saved in Liv: the episode under way, else the newest unplayed |
| "Play <station / audiobook> in Liv" | Favourite, recent and loaded stations; books on the phone |
| "Play rain sounds in Liv" | Ambient; a recording must have been played once (it's then saved) |
| "Add an event … in Liv" | Calendar: Personal by default, or the one named |
| "Add a reminder … in Liv" | Tasks: on its day, else the backlog |
| "Add to my Liv shopping list" | Siri asks what, then confirms; commas split items |
| "Write an email with Liv" | Opens a new message |

It says no, rather than dropping part of a request, for: repeating events or tasks, guests, reminders at a place, and "play next / add to the queue".

## 3. How it works

Siri runs Liv's native code, usually with no web view. So nothing in an intent depends on the page.

| Piece | Where |
|---|---|
| The actions, entities and set phrases | `ios/App/App/LivSiriIntents.swift`; `LivShortcuts` in `MainViewController.swift` |
| Search: one `IntentValueQuery` over every kind, scored like Listen's Best result | `LivAudioQuery`, `LivSiriMatch` (same scores as `listen-search-rank.js`, checked in CI) |
| Snapshot (what to resume, queue, shows, stations, books, sounds, playlists, calendar names) and inbox | `LivSiriPlugin.swift` (`LivSiriStore`); written by `siri-link.js` `buildSiriSnapshot` when the app is left |
| Players | `LivTtsPlugin.shared`, `LivAmbientPlugin.shared` (one instance for Siri and the page) and MusicKit |
| Page side | app.js "Siri": `writeSiriSnapshot`, `catchUpWithSiri`, `takeOverSiriPlayback`, `fileSiriEntries` |

- **Taking over.** When the page next runs it "starts" the item Siri already has playing. `take()` puts the native player on hold first, so the page's usual stop-then-play leaves the sound alone. The mini-player, queue and history then match. Episodes heard before that are marked played.
- **Resume after iOS closed Liv.** The native player notes its spot every 10 s, so resuming uses that rather than an older saved position.
- **Filing.** Each entry goes to the row of the view it was for, whichever view is open. Its id comes from the phone, so a repeat adds nothing. Entries for another account are left alone.
- **On the phone only.** Snapshot and inbox are files in Application Support, encrypted until first unlock, not backed up, and deleted at sign-out.

## 4. Limits

- Podcasts must be saved in Liv; songs come from Apple Music.
- An article resumed with Liv closed is read by the phone's own voice, not Emily (her audio links expire). Publisher audio plays normally.
- Ads aren't skipped in an episode Siri picks by name while Liv is closed.

## 5. Syncing right away (owner, 2026-12-22)

| Step | Where |
|---|---|
| Keep it in the inbox, then POST `{ siri: entry }` with `x-liv-share-key` | `LivSiriSync` (LivSiriPlugin.swift) |
| Check the key (hash, revoked, expiry) → its owner | `shareReply` (liv-assistant) |
| Add it as that person, no model involved | `siriAdd` (liv-mcp `write-tools.js`) |

- **Add only:** one event, task or grocery line per request. The key still can't change or delete anything directly, and `siri_add` is in no tool list: only liv-assistant, with the service key, reaches it. At most 25 in 10 minutes.
- **Never lost:** it stays on the phone until the server answers 200. Offline, with the key off or refused, the app files it when it opens; an online addition later also sends up to five that were waiting.
- **Never twice:** the id comes from the phone, and the change log remembers it, so a repeat can't bring back something deleted since.
- **With Liv on screen**, the app files it itself.
- **Undo:** logged like Liv's own changes.
- **Risk accepted:** someone holding a stolen key could add items until it's revoked (Settings › Assistant › Share sheet).

## 6. Checks

- `test/siri-link.test.js` (15), the voice cases in `test/assistant-liv-mcp.test.js`, `npm run qa:siri` (17: the real page and bridge with a stand-in phone), full suite, boot check.
- CI on the Mac runner: compile, `scripts/ios-test-siri-match.sh` (the Swift matching itself), `scripts/ios-check-siri.sh` (the actions are in the app's Siri metadata).
- **Only a phone can show:** that Siri picks these actions and hears "Liv"; playing while locked and with Liv closed; whether Siri uses Liv or Apple Music when no app is named; the confirmation wording.

## Sources

- https://developer.apple.com/documentation/appintents/app-schema-domain-audio
- https://developer.apple.com/documentation/mediaintents/responding-to-audio-search-and-playback-requests
- https://developer.apple.com/videos/play/wwdc2026/343/
- https://developer.apple.com/documentation/appintents/app-schema-domains
