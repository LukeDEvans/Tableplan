# Ambient recordings — sources and licences

Listen › Ambient's recordings (AMBIENT_DESIGN.md). The owner, 2026-12-20: CC0 / public
domain, or CC BY with a credit (shown behind the (i) at the bottom of the tab).

Each file is fetched into R2 (`ambient/<file>`) by the doc-storage function the first time
someone plays it, and saved on the phone after that. **Never change a file in place** — a
new recording gets a new name (`rain-v2.m4a`) and a new entry in `ambient-sounds.js`, so
phones that saved the old one fetch the new one.

Made with `python3 scripts/ambient-make-loops.py <blanket>/data/resources/sounds ambient-audio`:
silence trimmed, end crossfaded into the start (300 ms, equal power) so the loop never drops
out, repeated to at least 90 s, levelled to −23 LUFS, AAC 128 kbps stereo.

The eight below come from **Blanket** (github.com/rafaelmardojai/blanket), which already
edited them into loops; its SOUNDS_LICENSING.md lists each source.

| File | Sound | Original | Author | Edited by | Licence |
|---|---|---|---|---|---|
| rain-v1.m4a | Rain | [Rain](https://freesound.org/people/alex36917/sounds/524605/) | alex36917 | Porrumentzio | CC BY |
| thunderstorm-v1.m4a | Thunderstorm | [Storm](https://freesound.org/people/digifishmusic/sounds/41739/) | Digifish music | Porrumentzio | CC BY |
| ocean-v1.m4a | Ocean waves | [Waves](https://freesound.org/people/Luftrum/sounds/48412/) | Luftrum | Porrumentzio | CC BY |
| stream-v1.m4a | Stream | [Stream](https://freesound.org/people/gluckose/sounds/333987/) | gluckose | — | CC0 |
| crickets-v1.m4a | Night crickets | [Crickets Chirping At Night](https://soundbible.com/2083-Crickets-Chirping-At-Night.html) | Lisa Redfern | — | Public domain |
| wind-v1.m4a | Wind | [Wind](https://freesound.org/people/felix.blume/sounds/217506/) | felix.blume | Porrumentzio | CC0 |
| birdsong-v1.m4a | Birdsong | [Birds](https://freesound.org/people/kvgarlic/sounds/156826/) | kvgarlic | Porrumentzio | CC0 |
| fireplace-v1.m4a | Fireplace | [Fireplace](https://soundbible.com/1543-Fireplace.html) | ezwa | — | Public domain |

Still to come (Freesound, with the owner's API key): Forest, Rainforest, Rain on a roof, Waterfall, Fan.
