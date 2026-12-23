# Listen: one search bar, best result first, full artist pages — design & as built

> **2026-11-30:** the search now covers podcasts, episodes, radio and books as well as music, and the Best result is picked across all of them — see §5, which supersedes §2.2 ("music first") and the Best result part of §3.2.

Status: **Built on branch `claude/listen-one-search` (2026-11-20). Asked for by the owner, 2026-11-20.** Ships with a TestFlight build; the laptop web app follows in the next batched Netlify deploy. No database change, no Swift change, no `STATE_SCHEMA_VERSION` bump.

## 1. The problem (confirmed in code)

- **Two search bars.** Listen's top bar ("Search Listen") only filtered saved podcast episodes and books; music needed an extra tap on "Find podcasts, music and radio". The Apple Music search ("Artists, songs, albums, playlists") was a second bar inside Music → Discover.
- **Fixed order.** Apple Music `search()` returned songs, then albums, artists, playlists, so "Olivia Rodrigo" put her artist page after 25 songs and 25 albums.
- **Short artist pages.** An artist page fetched only `view/top-songs` (20), so Mumford & Sons showed only their most popular songs.

## 2. Decisions (owner, 2026-11-20)

1. One search bar at the top of Listen; it searches everything as you type.
2. Music results come before your own podcasts and books, on every tab.
3. A **Best result** sits above everything: what you most likely meant, not a fixed type order.
4. Artist pages give access to **all** of the artist's music, loading more as you scroll.

## 3. As built

### 3.1 One bar
- `#mediaSearchInput` → `runListenSearch(q)` (debounced 380 ms like Discover; Enter searches at once). While it holds text, `listenSearchActive` is true and the **Music panel** shows the search whatever tab is open (`.is-listen-search` hides Music's tab strip and its own bar). Its body renders through `listenSearchBodyHtml` → the existing `discoverResultsHtml`, so every result, open, play, favourite and add-to-playlist works as in Music.
- Under the results, `#listenSearchExtra` (drawn only when the query changes, so playback re-renders don't wipe it): **Your podcasts & books** (`listenLibraryMatches`), then **Find podcasts and radio** (`LISTEN_FIND_TYPES`; music is no longer in that row because it's above).
- Clearing the bar (or picking a sidebar tab) → `endListenSearch()` → back to the tab you were on.
- Music › Discover has **no** search bar; Saved, Library and playlists keep theirs as a filter of the list on screen. "Search all music for …" and a favourite work (`searchAllMusic`) fill the top bar.
- While searching, the results and the library section scroll as one page.

### 3.2 Best result
- The catalog search sends `with: "topResults"`; the provider marks Apple's first top hit `bestMatch: true` (adding it if it isn't among the typed results). The list order is unchanged.
- `music-search-best.js` `pickBestMusicResult`: the marked item, else an artist named like the query (case, accents, "&"/"and", a leading "The" ignored), else an album with that name, else the first song.
- `musicBestResultHtml`: one large card (round art for an artist) with **Play** (a song plays; an artist plays its top songs; an album plays). Tapping the card opens an artist or album, or plays a song. The best item isn't repeated below. Order below: Songs, Works (classical), Artists, Albums, Playlists.

### 3.3 Artist pages
- `getItem` for an artist also loads `view/full-albums` and `view/singles` (25 each, each call isolated) and returns `artistPage`.
- `musicArtistPageHtml`: **Top songs** (5, "See all" for the 20, ▶ Play), **Albums** and **Singles & EPs** as card rows ending in **More** while Apple has a `next` page, then **All songs**.
- **All songs** (`getArtistMore("songs")`): the next 10 of the artist's albums (`/artists/{id}/albums`), their tracks in one request (`/albums?ids=…&include=tracks`), newest album first within the page, only tracks credited to the artist, merged without repeats (`mergeArtistSongs`: ISRC, else title + artist). It loads when its button nears the screen (one `IntersectionObserver`, re-pointed after each redraw); the button also works by tap. After a failed page it stops loading by itself and shows **Try again**.
- Playing a song from All songs queues the rest of the loaded list; from Top songs, the rest of the top songs.
- Back walks `musicOpenStack`: an album opened from an artist page returns to the artist page, then to the results. A page still loading never goes on the stack.
- All Apple calls go from the device through MusicKit: no Supabase or Netlify traffic. Loaded pages stay in `musicItemCache` for the session.

## 4. Checks

- `test/music-search-best.test.js` (16): best pick and fallbacks, name matching, merge without repeats, `next` link parsing, the provider's `topResults` marking, artist page loading, isolated failures, album paging, All songs (order, the artist's own songs only, music videos left out), bad links.
- `test/music-playback-races.test.js` (+1): Back never returns to a half-loaded page.
- `npm run qa:listen-search` (headless Chrome at 390, 360 and 1280 px, Apple Music faked in the page): Best result first and not repeated; the order below; Music's bars hidden while searching; your podcasts & books and the Find row; artist page Top songs / See all / albums More / singles; All songs to the last song with a repeat shown once; a failed page stops and Try again resumes; Back from album → artist → results; clearing returns to Podcasts; Discover has no bar, Saved keeps its filter; "Search all music" fills the top bar; no sideways scroll; no page errors.
- Full suite, `npm run check:boot`, `qa:listen-grid`, `qa:listen-queue`, `qa:music-shows`.
- **Not verified:** the real Apple Music API (`results.top`, the artist views) and the iPhone build — see ISSUES.md.

## 5. One search for everything (owner, 2026-11-30)

Status: **Built on branch `claude/listen-search-everything` (2026-11-30).** Client only: TestFlight, then the next batched Netlify deploy. No database change, no Swift change, no state key added.

### 5.1 What the owner asked for
1. Podcasts, Radio and Books lose their own search buttons; anything they did moves into the one **Search Listen** bar.
2. Results come from music, podcasts, radio stations and books, and the **Best result** is the best match among all of them. Typing "This American Life" showed only music, because only Apple Music was asked and the podcasts were one more tap away.

### 5.2 What moved into the bar
| Was | Now |
|---|---|
| Podcasts › 🔍 tab: shows (iTunes) with Subscribe, an Episodes mode (iTunes episodes) | **Podcasts** and **Episodes** sections; Subscribe on the row (a show you follow says Subscribed and opens it); episodes play like your own (`podcastTabEpisodeMap`) |
| Podcasts › "Add show" dialog: search + "Paste RSS URL" | The "Add show" card focuses the bar; a pasted feed link offers **Subscribe to this podcast feed**, then opens the show. The dialog is gone |
| Radio's "Search stations…" bar (MPR, your stations, Radio Browser) | **Radio stations** section (`getRadio().search`): play / pause, ★, remove your own station |
| Books › 🔍 (Open Library, adds as Want to Read, into the custom wishlist you were on) | **Books** section: Add (into the custom wishlist when you searched from one), or "In your books", which opens it |
| "Find podcasts and radio for …" row (a second step) | Gone; everything is asked at once |

### 5.3 How it works
- `runListenSearch` (debounced 380 ms; Enter searches at once) → `doListenSearch` asks five sources together, each capped at 6 s (music 9 s, `withTimeout`): Apple Music (`doMusicSearch`), `searchPodcastShows`, `searchPodcastEpisodes`, `searchBooks` (`listen-search-sources.js`, device → iTunes / Open Library, keyless) and the radio registry. Nothing is drawn until all have answered or timed out (the card area says "Searching…"); while you keep typing, the last results stay up. A source that fails is named once at the bottom ("Books unavailable — showing the rest").
- `rankListenSearch` (`listen-search-rank.js`) scores every result: **name match** (exact > starts with > contains > all words; case, accents, "&", a leading "The" and punctuation ignored; a title + its artist/show/author also counts) × **kind** (artist and podcast 1, station .95, book .88, album and song .85, episode .75, playlist .7) + **place in its own list** (.10 / .06 / .03) + **Apple's top hit** (.08) + **already yours** (followed show, favourite station, book you have: .10). The top score is the Best result (none below .3). Your own episodes and books are listed but never the Best result.
- Sections are ordered by their best score, music first on a tie: Best result, then e.g. Podcasts, Books, Episodes for "This American Life", or Songs/Artists/Albums first for "Olivia Rodrigo". The panel is a flex column while searching, `#listenSearchExtra` is `display: contents`, and each section gets `style.order`. The Best result item is not repeated in its section.
- Layout: `#listenSearchBest` (card) · `#musicModeBody` (music, drawn by the music code; `discoverResultsHtml` leaves out the Best item and its own provider note) · `#listenSearchExtra` sections. Artist and album pages hide the card and the sections, as before.
- A podcast or book Best result has a Subscribe / Add pill under its name (room for the title on a phone); a followed show, an episode or a station gets the round Play (a show plays its newest episode).

### 5.4 Checks
- `test/listen-search-rank.test.js` (23): name scoring; "This American Life" → podcast (also against an exact-title Apple top hit); "Olivia Rodrigo" → artist over a fan podcast; song + artist query → song; "The Current" → station; "Project Hail Mary" → book; music wins ties; yours wins ties; library never best; no best for junk; feed-link detection; the three fetchers' mapping, empty queries and failures; timeouts.
- `npm run qa:listen-search` (390 / 360 / 1280 px; Apple Music faked in the page; iTunes, Open Library, Radio Browser and fetch-podcast faked by routes): everything in §4, plus the podcast Best result and section order, subscribe from the card then Play, the show in Shows afterwards, station and book Best results, Add → "In your books", pasted feed link, and no search button / bar left on Podcasts, Radio or Books.
- Full suite (358 files), `npm run check:boot`, `qa:layouts`, `qa-listen-grid`, `qa:listen-queue`, `qa:music-shows`, `qa-podcast-upcoming`.
- **Not verified:** the real iTunes / Open Library / Radio Browser answers for real queries (the weights were tuned on the cases above), and the iPhone build.
