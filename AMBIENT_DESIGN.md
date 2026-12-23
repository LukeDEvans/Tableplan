# Ambient — Listen tab for sleep and relaxation sounds

The full plan, decisions and research are in the Liv project doc `claude/AMBIENT_DESIGN.md`. This
copy holds what the code relies on and what's built.

## Decisions (owner, 2026-12-20)
- Tab name **Ambient**, after Books in Listen.
- **Layered:** several sounds at once, each with its own volume (max 6); save favourite mixes.
- **Plays alongside** podcasts, books and music on its own engine; never touches the queue.
  Lowered to 60% while LivTts plays.
- **Sleep timer:** 15 / 30 / 60 / 90 min, until a time, or all night; fades out over 30 s and
  stops Ambient *and* whatever LivTts is playing.
- **Per person:** `ambientPrefs` in the person's own `listen` row (mixes · last · master ·
  timerMinutes), tracked by field (`listenSettingStamps`).
- **Sounds:** Forest, Rainforest, Ocean waves, Rain, Thunderstorm, Stream, Rain on a roof,
  Waterfall, Night crickets, Wind, Birdsong, Fireplace, Fan (CC0 recordings, one generic loop
  each to start; each sound is a list of variants so places can come later) + White / Pink /
  Brown noise generated on the device.

## Built (step 1, 2026-12-20)
| Piece | Where |
|---|---|
| Catalog, prefs, mixes, timer arithmetic (pure) | `ambient-sounds.js` |
| Player: LivAmbient on the phone, Web Audio otherwise; generated noise | `ambient-player.js` |
| The tab (tiles, mixes, mix bar, timer and save sheets) | `ambient-ui.js`, `ambientTab()` in app.js |
| iPhone engine (AVAudioEngine; noise source nodes; gapless file loops; ducking; timer; lock screen; interruptions resume; headphones unplugged pause) | `ios/App/App/LivAmbientPlugin.swift` |
| LivTts → Ambient: `.livMainPlayback` (playing, active) from `updateNowPlaying` / `stop`; Ambient → LivTts: `.livSleepFade` (fade a podcast's volume, then pause) | `LivTtsPlugin.swift` |
| Checks | `test/listen-ambient.test.js`, `node scripts/qa-listen-ambient.mjs` |

**Lock screen:** while LivTts has anything loaded (playing or paused) the lock screen is its;
Ambient shows there (Ambient · mix name, play/pause) only when nothing else is loaded. A
lock-screen pause during a podcast pauses the podcast only; Ambient stops from its own bar or
the timer.

## Recordings (step 2, 2026-12-20)
The owner, 2026-12-20: **CC BY allowed with a credit** (behind an (i) at the bottom of the tab);
files in **R2, saved on the phone the first time each plays** ("Save all sounds for offline"
on the phone); he **judges them in TestFlight** (any he doesn't like get swapped); the last
five come from **Freesound with his API key**.

- Eight from Blanket (Rain, Thunderstorm, Ocean waves, Stream, Night crickets, Wind, Birdsong,
  Fireplace): `ambient-audio/*.m4a`, sources and licences in `ambient-audio/SOURCES.md`, made
  with `scripts/ambient-make-loops.py` (silence trimmed, seam crossfaded, ≥ 90 s, −23 LUFS).
- Each sound's `variants: [{ id, file, credit }]` (`ambient-sounds.js`). A changed recording
  gets a new file name, never an in-place change.
- Links: `doc-storage` tier `ambient` (GET only, any signed-in user). The first ask for a file
  copies it into R2 (`ambient/<file>`) from the repo; after that it's a HEAD and a signed GET.
- Phone: keeps each file under its name in Application Support/Ambient (`cachedFiles`,
  `prefetch`); asks for links only for files it doesn't have, so saved sounds play offline.
  Offline with an unsaved sound: that layer is left out and the rest plays.
- Short loops (Wind 15 s, Thunderstorm and Fireplace 25 s) repeat noticeably sooner; first in
  line to replace if the owner doesn't like them.

## Next
1. The last five (Forest, Rainforest, Rain on a roof, Waterfall, Fan) from Freesound once
   The owner has the API key.
2. Mini-player icon while Ambient plays alongside; an Ambient section in Listen search.
3. Later: places per sound (Earth.fm partnership or CC archives), morning fade-in, Siri / Watch.

**Not verified:** the Swift engine hasn't been compiled or heard here (no Xcode in the build
sandbox) — the TestFlight build compiles it; listening on the phone is the owner's check.
