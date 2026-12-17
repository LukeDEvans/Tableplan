# Listen: next show no longer listed as "Up next" while it plays

- **What shipped:** on the iPhone, marking the playing show played (or removing it) started the next show, but the mini-player went idle in the moment before the native player picked it up and kept calling the new show "Up next in your queue" while it played. The bar is now pointed at the episode once it's loaded, and the refresh that turned it idle is skipped while the next show starts. (app.js `startNativePodcastEpisode`, `replaceNowPlayingIfLeftQueue`.)
- **PR:** claude/listen-replace-playing-bar
- **Reaches the phone through TestFlight; no Netlify deploy needed for it.**
- **Post-deploy steps:** none for Claude (web behaviour was already right; `node scripts/qa-listen-replace-playing.mjs` covers it).
