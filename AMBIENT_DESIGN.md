# Ambient — Listen tab for sleep and relaxation sounds

The full plan, decisions and research are in the Liv project doc `claude/AMBIENT_DESIGN.md`. This
copy holds what the code relies on and what's built.

## Decisions (Luke, 2026-12-20)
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

## Next
1. The recordings: pick CC0 loops (3–5 min, crossfaded, ~−23 LUFS, AAC 128 kbps), `SOURCES.md`,
   upload to R2, fill each sound's `variants` with `{ id, url, place, licence }`. The phone
   downloads each on first use into Application Support/Ambient (not backed up).
2. Mini-player icon while Ambient plays alongside; an Ambient section in Listen search.
3. Later: places per sound (Earth.fm partnership or CC archives), morning fade-in, Siri / Watch.

**Not verified:** the Swift engine hasn't been compiled or heard here (no Xcode in the build
sandbox) — the TestFlight build compiles it; listening on the phone is Luke's check.
