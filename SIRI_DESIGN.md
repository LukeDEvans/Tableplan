# Siri in Liv: design & as built

Status: **Built on branch `claude/siri` (2026-12-22). Asked for by Luke, 2026-12-22.** iPhone only; ships by TestFlight. No Netlify deploy, database change or new permission. Compiled against the iOS 27 SDK; **not yet tried on a phone** (§6).

This is not the old Siri voice command (a Shortcut plus a passphrase, removed 2026-10-14). It is built into the app and needs no setup beyond opening Liv once after the update.

## 1. Decisions

Luke, 2026-12-22:
1. **A plain "play"** resumes what was last playing, or starts the queue if there is nothing to resume. That includes "play music in Liv".
2. **iOS 27 only.** Both phones qualify; no fallback for older ones.
3. **Build it all:** Listen, Calendar, Tasks, Mail and groceries.

Made while building, for Luke to change if he likes:
- **Household additions are confirmed by Siri first** (assistant decision 18: shared Household edits always ask). Personal ones aren't, and neither are household tasks on Luke's phone: he decided the same day that Liv may change tasks without asking.
- **Things added by voice wait on the phone until Liv next opens**, then sync. Sending them straight to the server would mean letting the phone's Liv share key write data — a security change, so it needs his OK (§5).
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

## 5. Open: send additions straight away?

Today "milk" said to Siri reaches Marijane's phone when Luke's Liv next opens. The alternative lets this phone's Liv share key add groceries, events and tasks through the gateway at once (add only: no reading, changing or deleting). It widens what a stolen key could do, so it waits for Luke's OK.

## 6. Checks

- `test/siri-link.test.js` (14), `npm run qa:siri` (17: the real page and bridge with a stand-in phone), full suite, boot check.
- CI on the Mac runner: compile, `scripts/ios-test-siri-match.sh` (the Swift matching itself), `scripts/ios-check-siri.sh` (the actions are in the app's Siri metadata).
- **Only a phone can show:** that Siri picks these actions and hears "Liv"; playing while locked and with Liv closed; whether Siri uses Liv or Apple Music when no app is named; the confirmation wording.

## Sources

- https://developer.apple.com/documentation/appintents/app-schema-domain-audio
- https://developer.apple.com/documentation/mediaintents/responding-to-audio-search-and-playback-requests
- https://developer.apple.com/videos/play/wwdc2026/343/
- https://developer.apple.com/documentation/appintents/app-schema-domains
