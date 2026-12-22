# Listen: one queue and player per person, libraries per view — design & as built

Status: **Built on branch `claude/listen-queue-per-person` (2026-11-13). Asked for by the owner, 2026-11-13.** Needs a TestFlight build for the phone and, for the laptop web app, the next batched Netlify deploy. No database migration (the new row is an ordinary `u-<uid>` row RLS already covers), no `STATE_SCHEMA_VERSION` bump.

## 1. The problem (confirmed in code)

The owner, 2026-11-13: podcasts started in Personal kept playing while he shopped in Household. They played to the end but stayed in the queue.

The queue isn't a stored list. It's worked out live from the view's `media` row: every unplayed episode of the saved shows inside the time window, sorted by tier, plus unread saved articles, unfinished books, and hand-added items (`getAutoPlaylist` / `getAllListenList`). "Played" was saved in `podcastProgress` in **the `media` row of the view on screen**. The episode finished in Household, so Household's row got the played mark and Personal's didn't, and the episode stayed in Personal's queue.

## 2. Decisions (owner, 2026-11-13)

1. The mini-player and queue are **one per person, the same in every view**.
2. Saved shows and episodes stay **per view**.
3. Listen play positions are **per person**. Watch stays shared in Household.
4. The queue fills automatically from **Personal shows only** (for someone who has Personal; the partner, who has only Household, from Household's shows). A Household episode joins the owner's queue only when he adds it by hand.

## 3. As built

| Thing | Where it lives now |
|---|---|
| Saved shows, saved articles, books, tiers, the window and sort settings | The view's `media` row (unchanged) |
| `podcastProgress`, `mediaProgress`, `readingProgress`, `mediaQueueAdded`, `mediaQueueRemoved`, `podcastAutoSkipped`, `mediaAllPinnedOrder`, `mediaHistory` | **The person's own `listen` row, `u-<uid>:listen`**, always in `state`, never swapped by a view switch |

- **`listen-queue.js`** (pure): the key list, the one-time merge, the PostgREST select for only those keys.
- **`app.js`**: a `listen` entry in `STATE_SECTIONS`; `SECTION_SCOPE.listen = "personal"`. Its delete list (removed queue entries) is the person's own (`tombstoneOwner`).
- **The queue's library** (`listenLibrary()`, views.js `listenHomeScope`): the person's primary view's `media` data. That's `state` when that view is on screen, otherwise its off-screen copy (the shadow, which the app already keeps and refreshes). A device that hasn't loaded that copy yet shows an empty queue rather than the other view's shows. `getAutoPlaylist`, `getAllListenList`, `queueAddedItems` and the bundle-series hold read from it; positions and queue edits come from `state`.
- **Episode lookup** (`findPodcastEpisode`) also searches the other view's off-screen copy, so a hand-added Household episode plays and stays listed in Personal.
- **One-time move** (`seedListenRowOnce`, at boot after the view's rows are aligned): once per person per device, it reads only the moved keys from both `media` rows (`state->key` selects, a few KB) and folds them in with what the device has. The more recent position wins, a finished mark sticks, and queue adds are joined Personal-first; removed entries stay removed. Repeating it changes nothing. The old rows are left as they are.
- **Data export**: `media_history_recent` now belongs to the `listen` section.

## 4. Egress

One small new row per person. The one-time move is one request per device, selecting only the moved keys. Nothing new runs on a view switch; the off-screen copy the queue reads was already kept.

## 5. Known gaps (ISSUES.md)

- An article read aloud while Household is on screen stays unread in Personal, because `readArticleIds` stays in the `media` row (the server reads it there).
- Personal's shows don't get new episodes while Household is on screen; they arrive on the next visit to Personal or the next boot/resume refresh.
- Until every device runs this build, an old build's positions and the new build's don't see each other.

## 6. Checks

- `test/media-listen-queue.test.js` (15): the section's keys match `listen-queue.js`, media no longer holds them, the section is fixed-personal, the home library per person, the merge rules, idempotence, the select.
- `test/media-queue-added.test.js` (+2): with Household on screen the queue is Personal's shows with the person's played marks; a hand-added Household episode stays in the queue in Personal.
- `npm run qa:listen-queue` (8, headless Chrome, local dev): the 2026-11-13 scenario end to end, including after a reload in both views.
- Full suite, `npm run check:boot`, `npm run qa:views` (118/118).
- **Not verified:** the iPhone app (native player end-of-episode with the screen locked while in another view); the one-time move against the real database (it needs a signed-in session).

## Decision history (moved from .claude/agents/listen.md 2026-12-15)

Moved verbatim from the agent file when it became a code map; the agent keeps only the rules that still constrain a change. Headings below are the agent's original section headings.

**Radio favourites and followed programs merge by union with add/remove stamps** (2026-11-17, `stamped-lists.js`, stamps in `mediaListStamps`): stamps are made in `persist()` against a baseline, so favouriting or following only needs its usual `persist()`.

## Art for articles (owner, 2026-12-08)
`publication-logo.js` picks every publication logo (Listen rows, the mini-player, News
tiles and sidebar): the site's own icon at 256px (never the old 64px, which looked
blocky), no hand-drawn NYT / Economist tiles, and an icon too small for its box is shown
smaller and centred (`.logo-low-res`), not stretched. Google only has the Star Tribune at 24px, so it uses its App Store app icon (256px), falling back to Google's if that address dies (`LOGO_OVERRIDES`, 2026-12-10). An emailed article gets its
**sender's** logo (`senderDomain`, saved by Move to Listen and the newsletter
conversion; older ones are matched by the paper their author/title names); a personal
mailbox gets an envelope. No 📰 emoji anywhere — articles without art get a plain icon.

## Naming — read this first
The page is **Listen** to the owner, but **internal keys did not change** (decision 6):
`activeAppArea` is `"media"`, the page-access key is `read`, `#media` / `#read` /
`#listen` all open it, and the library stays in the `media` state section. The
person's own queue state and positions are in the **`listen`** section (below). Change
visible labels only; renaming synced keys makes settings revert on other devices.
Listen is in the **Media** menu group (with Watch) on the landing page and the page
menu (restored 2026-10-17, the owner), and still opens from the **bottom dock's mini-player**
(`miniPlayerInfoBtn`). Its notification mark shows on both.

## Your scope (edit these)
- **Queue & library logic (pure, tested):** `media-queue-order.js` (the order the
  queue plays and Up Next lists), `media-queue-added.js` (manual "Add to queue"
  entries — tombstoned by entry id), `media-tier.js` (the Playlist tier board),
  `podcast-retention.js`, `media-progress.js` (resume positions), `media-history.js`,
  `media-state.js` (Continue · History · Saved), `media-sources.js`, `media-model.js`,
  `media-search.js` (Listen's search covers **audio only**).
- **Providers:** `media-provider-podcast.js` (+ `netlify/functions/fetch-podcast.js`),
  `media-provider-radio.js`, `radio.js` with `radio-provider-mpr.js`,
  `radio-provider-radiobrowser.js`, `radio-provider-user.js`. New providers follow the injected-`fetchJson`,
  pure/testable pattern and register through `media-provider.js` capabilities.
- **Speech:** `voice-service.js` (the seam every speech consumer uses — read-aloud
  *and* the assistant), `voice-registry.js`, `voice-prefs.js`, `tts-provider.js`,
  `tts-cache-identity.js`, `tts-article-text.mjs`, `tts-cache-sweep.mjs`,
  `kokoro-core.mjs` / `kokoro-store.mjs` / `kokoro-server/`, native
  `ios/App/App/LivTtsPlugin.swift`; server `generate-tts.js`, `kokoro-tts.mjs`,
  `presynth-*.mjs`, `_presynth-key.mjs`, `tts-cache-cleanup.js`; Supabase Edge Function
  `supabase/functions/azure-tts` (Azure neural voices — key in function secrets
  `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION`, Free F0 tier, audio cached in
  `article-audio` under the client's cache key).
- **Liv's voice (owner, 2026-12-03):** the assistant domain has its own default,
  **Emily** (`en-IE-EmilyNeural`, Irish English, provider `azure`) —
  `DEFAULT_ASSISTANT_VOICE_ID`; changing the article voice never changes Liv's.
  Settings › Voice has a "Liv's voice" card (Emily or the Apple voice), stored as
  `aiSettings.voice.overrides.assistant` (household). Spoken replies go through
  `speakAsLiv` in app.js and fall back to the device voice on any failure. The owner
  won't pay ElevenLabs; a Fish Audio voice may be added later as a second option.
- **Emily reading articles (owner, 2026-12-03):** `azure-tts` modes — `file` (short
  text, Liv's replies), `stream` (an article: the saved `full.mp3`, or a signed GET
  URL that streams Azure audio as it's made; nothing is spent until it plays) and
  `prepare` (make a saved article's file ahead; refused past `PREPARE_CEILING` of the
  month's 500K, counted in `azure_tts_usage`). Audio lives in the public
  **`voice-audio`** bucket (NOT `article-audio`, whose nightly sweep would delete it);
  parked text in the private `tts-jobs` bucket. In the iPhone app an Emily article
  plays on LivTtsPlugin's AVPlayer as an `audio` item (JS session kind
  `articleAudio`, `startListenNativeArticleAudio`), so it keeps reading locked; the
  lookahead queues the next articles the same way. The top 3 saved articles are
  prepared when the list shows (`prepareEmilyArticles`).
- **`app.js`:** the Listen sections of `activeAppArea === "media"` other than the
  music tab — `showMediaApp`, `renderMediaAllList` (the queue), podcasts, radio,
  Books, the mini-player / Now Playing. The top search bar is shared with the
  music agent and is the **only** search in Listen (owner, 2026-11-30;
  LISTEN_SEARCH_DESIGN.md §5): Podcasts, Radio and Books have **no** search button
  or bar of their own, and the Podcasts "Add show" card just focuses the bar. It
  asks Apple Music, podcast shows + episodes (iTunes, `listen-search-sources.js`),
  radio (`getRadio().search`) and books (Open Library) at once, and one **Best
  result** is picked across all of them by `rankListenSearch`
  (`listen-search-rank.js`: name match × kind weight + place in its own list +
  Apple's top hit + already yours) — "This American Life" → the podcast,
  "Olivia Rodrigo" → the artist. Sections below are ordered by how well each kind
  matched (music first on a tie). Subscribing, adding a book (into the custom
  wishlist you came from), playing a station or episode and pasting a feed link
  all work from the results. Search:
  `showMediaApp`, `renderMediaAllList`, `podcastQueue`, `mediaQueueAdded`, `miniPlayer`.
- **One queue and player per person (owner, 2026-11-13; LISTEN_QUEUE_DESIGN.md):**
  `listen-queue.js` lists the keys that live in the person's own **`listen`** row
  (`u-<uid>:listen`, never swapped by a view switch): `podcastProgress`,
  `mediaProgress`, `readingProgress`, `mediaQueueAdded`, `mediaQueueRemoved`, `listenReadArticleIds` (articles finished in any view; applyListenReadMarks brings Personal's media row up to date, 2026-12-13),
  `podcastAutoSkipped`, `mediaAllPinnedOrder`, `mediaHistory`. So a position or a
  finished mark is the person's in every view. The shows, articles and books that
  fill the queue automatically are the person's **home library** (`listenLibrary()`
  in app.js, views.js `listenHomeScope`): Personal for someone who has it, else
  Household — the owner chose "Personal shows only"; a Household episode joins his queue
  only by hand. `findPodcastEpisode` also looks in the other view's off-screen copy.
  Saved shows/episodes stay per view. Watch is unchanged (shared in Household). A
  one-time move (`seedListenRowOnce`) folds the old per-view copies in. QA:
  `npm run qa:listen-queue`.
- **Bottom-up queue (owner, 2026-12-01):** in the Bottom-up layout the queue starts at
  the bottom, by the bar, and goes up, like Mail: Now Playing lowest, Up Next above it
  in play order. `#mediaAllList` is a `column-reverse` scroller (styles.css Bottom-up
  block), so it opens at its bottom and stays anchored there on re-render;
  `renderMediaAllList` writes each section head after its rows when
  `data-controls="bottom"`. `sortable.js` reads `column-reverse` lists the right way up
  (drag and Alt+arrows). Top-down is unchanged. QA: `npm run qa:listen-queue-bottom`.
- **Data (`media` section — the library; the queue keys above moved to `listen`):** `podcasts`, `podcastProgress`, `podcastQueue`,
  `podcast*` settings and tiers, `mediaProgress`, `mediaHistory`, `mediaSaved`,
  `mediaQueueAdded` / `mediaQueueRemoved` / `mediaQueueFallback`,
  `mediaAllPinnedOrder`, `radioFavorites` / `radioFollowedPrograms` /
  `radioUserStations`, `readingItems` / `readingProgress` (Books),
  `mediaSettingStamps`. `radioFavorites` / `radioFollowedPrograms` merge by union with
  add/remove stamps in `mediaListStamps` (`stamped-lists.js`, made in persist(); removal
  stamps pruned after 120 days). `savedArticles` and the article keys are **News's** (they only
  sit in this section); `musicLibrary` is **music's**.

## The owner's decisions (keep them)
- **Newsletter briefings live only in Listen (2026-10-16).** The Morning / The world
  in brief (saved articles `news-*`) reach the queue like any saved article; News no
  longer shows them anywhere. Keep them in the queue.
- **Podcasts › Shows and Books look like the Watch page** (owner, 2026-11-11): covers in
  Watch's grid (`.watch-grid`, four a row on a phone); tapping a cover opens a panel under
  its row (`.watch-detail-row`, pointer placed by the shared `placeGridPanelPointer`) and
  the grid stays put — a show's panel lists its 5 most recent episodes with "All episodes"
  opening the full list; a book's panel has author, format,
  library availability and the library / Libby / Audible links. Don't bring back opening a
  show as its own page on tap. QA: `node scripts/qa-listen-grid.mjs`.
- **Upcoming episodes and the series hold** (owner, 2026-11-19; PODCAST_UPCOMING_DESIGN.md):
  episodes a show has announced but not released (the `podcast_upcoming` table, filled daily
  by the `podcast-upcoming` Edge Function from Apple's public catalog) show **only** in the
  show's panel and its full list as "Coming …" rows — never in the queue, no notifications.
  In **every** show (no per-show switch — the old `podcastBundleSeries` opt-in and its
  7-day guess are gone), a multi-part series stays out of the automatic queue while a part
  of it is still coming, then enters together; hand-added episodes are never held;
  "Release now" stays. If the rows are older than 3 days nothing is held. Every saved show
  is looked up. Keep Apple behind `supabase/functions/podcast-upcoming/apple.js` — nothing
  else may know Apple's URLs or page format (the owner wants leaving Apple to stay easy). Pure
  rules: `podcast-upcoming.js`. QA: `node scripts/qa-podcast-upcoming.mjs`.
- **Books stays in Listen** for now (mostly audiobooks); how to organize non-audio
  books is undecided — don't move Kindle/Libby out.
- **Saved articles still join the queue for read-aloud**; tapping one opens the
  reader in **News**, and closing it returns here with tab, search and scroll intact
  (`showMediaApp(null, { keepView: true })`).
- The mini-player shows no rewind-10s button (rewind lives in Now Playing). The dock
  uses the shared dock colors (`--dock-bg1/2`, `--dock-ink`).
- **Queue / Recent windows stop at "Past month" (2026-10-26).** Stored subscription
  episodes go back 30 days (`podcast-retention.js`), so don't add longer windows
  without keeping more (bigger synced `media` row). Stored 2/3-month values load as
  "month".
- **A podcast whose audio never loads moves the queue on** (`onPodcastLoadFailed`,
  2026-10-26), like music; an error after playback started leaves it for a retry.
- **Marking the item in the player played / read, or removing it from the queue,
  replaces it (owner, 2026-12-12).** If it was playing, it stops and the next item in the
  queue plays; if it was paused, it just stops. Every manual played / remove action calls
  `replaceNowPlayingIfLeftQueue(id)` after its change (rule: `afterItemLeftQueue` in
  `media-queue-order.js`); natural endings keep using the queue's own advance. A new
  played/remove button must call it too. QA: `npm run qa:listen-replace-playing`.
- **A paper's own narration beats any voice (owner, 2026-12-07).** When the phone's
  signed-in fetch of an article finds the paper's narration (The Economist reads every
  article), it's saved as `narrationUrl` and Listen plays that file on the native player,
  whatever voice is picked; a file that won't load is dropped and Liv's voice reads it.
  NYT too (2026-12-08): its narrated-articles MP3, a person's reading over NYT's
  automated voice — either beats Liv's voice (owner). Any other site too (2026-12-08):
  the phone also loads its page to find narration; a file whose length doesn't fit
  the article is dropped and Liv's voice reads it (ECONOMIST_AUDIO_DESIGN.md §7).
  Never let a fetch hold up the queue's hand-off: the page's audio search attaches
  later, and upcoming articles without text are fetched ahead (`prefetchQueuedArticle`)
  so the phone's own queue keeps going with the screen locked (2026-12-10, §8).
  Picker in `article-native-reader.js` (`pickNarrationUrl`). No articles go to Listen
  automatically (owner, 2026-12-07); an article linked in an email goes to Listen in a
  tap instead (MAIL_ARTICLE_LINKS_DESIGN.md). See
  ECONOMIST_AUDIO_DESIGN.md.
- **Music shows live under the Listen bell, not in the queue (2026-10-28).** NYT's
  The Amplifier is parsed by the inbox sweep (`netlify/functions/_music-show.js`, no
  AI; Mail → Automation toggle `amplifierToListen`) into a saved article `show-<gmail
  id>` carrying `musicShow`. The bell (`media-music-show-ui.js`) lists unfinished
  shows; Play hands the whole show to `LivTtsPlugin` as "speech" items (intro, each
  song's write-up) and "appleMusic" items (each song, through MusicKit's
  ApplicationMusicPlayer), so it runs with the phone locked. Finishing or dismissing
  marks the article read. Outside the iPhone app Play opens it to read. Pure helpers
  and matching: `media-music-show.js`. See AMPLIFIER_DESIGN.md.
  While a show's song plays, a silent mixable keep-alive keeps the app awake so the
  next write-up starts (2026-11-04; the owner played a whole show locked, 2026-11-05).
- **An interrupted read carries on (owner, 2026-11-05).** A text, Siri reading a
  message or any interruption of 30 s or less resumes the article by itself (longer
  ones only when iOS says "should resume"). After any interruption the plugin
  re-speaks from the last word on a fresh synthesizer (`resetSynth`), never trusting
  a paused `AVSpeechSynthesizer` to continue, and a resume with no words within 3 s
  restarts once more. Don't reinstate "isSpeaking && !isPaused means playing" — that
  is what left reads stuck (`test/tts-plugin-contract.test.js`).
- **Skip within an article (owner, 2026-11-05).** On the iPhone, the Now Playing back
  / forward buttons, the lock screen's ±skip and the seek bar move within the
  article by sentences (`skipSpeech` / `seekSpeech`; ≈15 characters a second at
  normal speed); forward past the end finishes the article. A skip while paused
  stays paused. Every `tts.<method>()` call must be registered in the plugin's
  `pluginMethods` (checked by the same test).
- **(2026-11-30) Bottom-up layout:** each panel's tab row (`.podcast-playlist-bar`) along the window's foot and Listen's bar (☰, search, bell) floating just above it; the search box is ringed like the buttons.

**Audiobooks (owner, 2026-12-10; AUDIOBOOKS_DESIGN.md):** stay inside every service's terms, even ones that seem silly — no DRM removal, no unofficial Audible/Libby APIs, never pull audio out of Libby's or Audible's players. Audible and Libby books are **handed off** (Books panel: **Open in Libby** / **Open in Audible**, `book-links.js` → link-out.js, app first; Libby falls back to libbyapp.com in Liv's own browser, not Safari). Liv plays only LibriVox (public domain — search shows an **Audiobooks · LibriVox** section; a book is added like a podcast feed, chapters in order, the first 50 for now) and DRM-free files the owner owns (Libro.fm / Downpour, step 3). The owner is starting a Libro.fm membership for new purchases. **Connecting Libby / Audible (owner, 2026-12-11):** exactly two ways, for both services — **share a book to Liv** (share sheet › Add to Books; `ShareTokenStore.bookAddAccount` → `LivAudiobooks.takeSharedBooks`) and **import the service's own export** (Libby: Timeline › Export Timeline › Data link; Audible: the account-data library CSV/ZIP). No sign-in, no reading their pages, no extra emails. A book's `sources` (`book-sources.js`) give its exact Open link; the Libby tab lists books with a Libby source, Audible lists Audible-source books plus audiobooks not from Libby.

- **(2026-12-13) "Next" from anywhere** goes through app.js `nowPlayingNext()` — Liv's
  `playback` next and the web Lock Screen / headphone next-track for podcasts. Same rule as
  the Now Playing window's Next (`nowPlayingEpisodeStep(1)`): the top of Up Next plays and the
  item left goes to the back of the line, not marked played; a song moves to the album's next
  track; radio has none.

## Shared infrastructure you steward (flag cross-domain effects)
`playback-engine.js`, `playback-coordinator.js`, `playback-speed.js` (one speed for
every player), `media-provider.js` and the rest of the media hub are used by **music**
and **Watch** too (CLAUDE.md lists them as shared infra). You may change them for
Listen work, but say in your report what music and Watch would see, and run their
tests. Apple Music owns its own playback (`CAP.OWNS_PLAYBACK`) — don't route it
through the engine.

## Domain landmines (do NOT change without flagging)
- **Now-playing and idle-play invariants are tested** (`media-nowplaying-invariant`,
  `media-idle-play`, `music-playback-races`, `media-coordinator`) — a failure there is
  a real regression, not a flaky test.
- **Queue merges are union + tombstones** (`media-sync-merge`, `media-queue-added`);
  don't turn them into newest-wins.
- TTS cache identity is content-addressed — changing what feeds the hash invalidates
  every cached clip (cost + egress). Flag before changing it.
- Podcasts play from a download on the iPhone (owner, 2026-11-11, "download then play"):
  `EpisodeDownload` + "Episode downloads" in `LivTtsPlugin.swift`. A downloaded file
  plays first (Caches/LivePodcasts; removed when the episode finishes, after 3 weeks
  unplayed, or over 2 GB). A new episode started from the beginning plays from its
  download as it arrives, so what is heard and what is kept are one fetch. An episode
  picked up part-way with no file streams as before while the download runs for next
  time. The next queued episode is fetched ahead on Wi-Fi only. Anything that goes wrong
  falls back to the stream at the same spot. Songs, radio and plain-http audio are
  untouched. No web-code change: the plugin decides. Why: hosts put ads in per request,
  so a stream that reconnects can continue in a different file (the jump back).
- An episode stuck short of its end (iPhone): the native player's stall watch
  (`checkAudioStall` in `LivTtsPlugin.swift`) treats a stall in the last stretch, with
  the network up, as finished, and reconnects a stall earlier in the episode (twice at
  most). Offline is never "finished". Play after a stall reopens the episode at the same
  spot (owner, 2026-11-11).
- A tap on the episode the iPhone is already playing never starts it again (owner,
  2026-11-11): it shows the episode, and resumes it if paused (`episodeTapAction` in
  `media-queue-order.js`, `keepNativeEpisodePlaying` in `app.js`). A start reopens at the
  last saved spot, up to 15 s back.
- Background audio, lock-screen controls and native TTS only behave on the phone;
  headless Chromium can't prove them.

## Verify
`npx vitest run` (the `media-*`, `playback-*`, `podcast-*`, `radio`, `tts-*`,
`voice-*` tests), `npm run check:boot`, and headless Chromium at phone width against
`npm run dev:local` (no real audio locally — seed state and check layout, queue order,
and controls). Say plainly what still needs the iPhone app.

## Out of scope — flag, don't touch silently
`app.js` is ONE shared file; other agents may be editing it now. Keep edits in the
Listen sections. The music tab is the **music** agent's; the reader and Saved view
are **News**'s; the Watch page is **watch**'s. Changes to **shared infrastructure** —
auth, state+sync (`STATE_SECTIONS`, `mergeStates`, tombstones), global nav /
`activeAppArea` routing, the shared boot/render scaffolding, notifications/push, the
settings framework, or `styles.css` tokens — must be **flagged with rationale, not
made silently.**
