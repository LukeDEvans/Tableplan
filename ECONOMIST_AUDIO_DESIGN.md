# The Economist's own audio in Listen — design & as built

Status: **Step 1 built on branch `claude/economist-narration` (2026-12-07). Asked for by the owner, 2026-12-07**
("bring their audio into the app … prevent the need to open their app, save the article, then go to the
right part of the app to listen to it"; went ahead with the plan the same day). Step 1 needs only a
**TestFlight build** (no Netlify deploy, no migration). Step 2 waits on one decision (§4).

## 1. The problem

The Economist has every article in the weekly edition read by a human narrator. Liv instead reads Economist
articles with its own voice (Apple's, or Emily at a cost), and an Economist article reaches Listen only
when the owner bookmarks it in The Economist's app (`sync-saved-articles.js` reads `/for-you/bookmarks`). So
Economist stories pile up unheard while other papers keep themselves current.

## 2. Findings (from code, 2026-12-07)

- Liv already has every Economist story: the hourly `news-feeds` job reads all its section feeds
  (`_news-feeds.js` `econ(...)`) into `news_articles`.
- On the iPhone, subscriber articles are read **on the phone, signed in as the owner**: `ArticleReaderPlugin`
  loads the page in an invisible web view and runs `ARTICLE_DOM_EXTRACTOR_SOURCE` in it
  (`article-native-reader.js`). The server fetch is anonymous and gets a teaser. Only the phone can see
  the subscriber-only parts of the page, the narration among them.
- Listen's native player (`LivTtsPlugin`) already plays an article as an **audio file** (`kind: "audio"`,
  Emily's path, `articleAudioItem`): read marks, lock screen and the queue's look-ahead all work for it.
- **Not checked:** an Economist article page itself. economist.com is blocked for the build sandbox's web
  tools, and Claude in Chrome wasn't connected. So the narration's exact place in the page, and whether its
  file plays without the site's cookies, are unverified. Step 1 is written not to depend on either (§3).

## 3. Step 1 — play the narration (built)

| Piece | Where |
|---|---|
| The extractor also returns every audio-file URL on the page: `<audio>` / `<source>` first, then any `.mp3` / `.m4a` / `.aac` URL in the page's embedded JSON (`__NEXT_DATA__`, `application/json`, `ld+json`; escaped slashes handled) | `articleDomExtractor` (`audioCandidates`) |
| Picks the narration: https, an audio file, not a podcast or ad host (a related-podcast embed isn't the article), economist.com first | `pickNarrationUrl` → `parseNativeExtractResult().audioUrl` |
| Stored on the saved article as `narrationUrl` when its body is fetched; kept even when the server's body is longer | `applyFetchedArticleBody`, `fetchArticleBodyLive` (app.js) |
| Play: an article with `narrationUrl` in the iPhone app plays that file on the native player, **whatever voice is picked**; others are unchanged | `articleNarrationItem`, `startListenNativeArticleAudio`, `startListen` |
| Queue: narrated articles go into the native look-ahead as audio, so they play on with the phone locked even when the chosen voice is a web one | `nativeUpcomingItems`, `queueNativeUpcoming` |
| Fallback: a narration that won't start, or fails to load, is forgotten (`narrationUrl` removed) and the article is read by Liv's voice — at once when started by hand, next time when it came up in the queue | `startListenNativeArticleAudio` catch, `markNativeItemDone` |

- Nothing new on the server, no new state section, no egress beyond one URL per article in the `media` row.
- Generic on purpose: an NYT or Star Tribune page with its own narration would be picked up the same way.
- The web app and laptop are unchanged (they never fetch the subscriber page).

## 4. Step 2 — fill the queue on its own (declined for now)

**The owner, 2026-12-07: not for now** — no articles go to Listen automatically. Instead, an article linked in
any email opens in Liv and goes to Listen in a tap (MAIL_ARTICLE_LINKS_DESIGN.md). The plan below is kept
in case it comes back.

Economist stories should join Listen without a bookmark, the way other papers keep current. Plan:
on boot / resume (at most every few hours, never a poll), the iPhone app takes new Economist stories from
the News feed it already loads, adds the ones that pass the owner's rule to Listen (marked `autoListen`, so
they don't appear in News's Saved list), and prefetches each body on the phone, which also finds its
narration. Unplayed auto-added stories drop off after the issue they belong to is a week old, so the
backlog can't grow without end.

**Open question — which stories?** Recommendation: **chosen sections** (e.g. Leaders, Briefing, United
States, Finance & economics), set in News › gear › The Economist. Alternatives: the top N from For you
(learns, but less predictable), or the whole weekly issue (~80 articles, too many).

## 6. NYT too (owner, 2026-12-08)

Checked on a real NYT article in the owner's Chrome (signed in), 2026-12-08: the page's inline
`window.__preloadedData` script holds `featuredAudio.asset` with `audioContentType: "SYNTHETIC_NARRATION"`
and `fileUrl: https://static.nytimes.com/narrated-articles/synthetic/article-<uuid>-job-<n>.mp3` (no
query string, no token; NYT's own `<audio>` element plays the same file; 627 s for that article).
Most NYT articles have this automated voice; some are read by a person (Reporter Reads, magazine).

**The owner: NYT's audio, either kind, beats Liv's voice.** So:
- the extractor also reads untyped inline scripts that mention `narrated-articles` (`__preloadedData`);
- `pickNarrationUrl` prefers NYT's `narrated-articles` files: a person's reading (path without
  `/synthetic/`) over the automated one, then The Economist's, then anything else;
- everything else (saving `narrationUrl`, playing it natively, the fallback) is §3 unchanged.

Not checked: a human-read NYT article's exact path (assumed to be under `narrated-articles/` without
`synthetic/`; if it isn't, the automated file still plays). An anonymous request for the file from
another site was refused by the browser's cross-origin rule, which says nothing about the phone's
player; the first TestFlight check is to play an NYT article.

## 7. Any publisher: a catch-all, Liv's voice as the fallback (owner, 2026-12-08)

"A general catch all for articles from irregular publications that may have audio available … keep Liv
as a fall back narrator." Three parts:

1. **The phone looks at every site.** Before this, only NYT / Economist / Star Tribune pages were loaded
   on the phone (signed in); everything else went only through the anonymous server fetch, which never
   looks for audio. Now, in the iPhone app, any other article's page is also loaded in the phone's hidden
   reader, alongside the server fetch (`fetchArticleBodyLive`, at most ~15 s, never delays the text past
   that). Its narration is kept; its text is used if longer than the server's. No Netlify change.
2. **Wider search on each page** (`articleDomExtractor`): `<audio>`/`<source>` → `og:audio` /
   `twitter:player:stream` / enclosure links → JSON blocks (JSON-LD AudioObject, `__NEXT_DATA__`) → inline
   scripts where the 160 characters before the file name it (narration / listen / audio / speech / tts /
   voice / read-aloud) → audio files the page's own player already loaded (`performance` entries). The page
   returns its audio even when its text couldn't be read there (`{ text: "", audioCandidates }`,
   `parseNativeAudio`). Picker order: NYT's narration → The Economist's → a narration service's file
   (BeyondWords, Trinity Audio, Instaread, ElevenLabs, Ad Auris, SpeechKit, Curio, Noa, Audm, Wondercraft)
   → a file whose address says narration / tts / listen → any other audio file. Podcast hosts and audio-ad
   services are never picked.
3. **A length check catches the wrong file** (`narrationLengthFits`, `checkNarrationLength`): as soon as
   the player knows a narration file's length, it's compared with the article (~160 words a minute). Under
   35% or over 3× the expected time (or under 20 s) means it's an ad, a promo or a whole podcast: Liv
   forgets it, says "That audio didn't match the article, so Liv is reading it", and reads the article from
   the top. Articles shorter than ~100 words, or with no length yet, aren't judged.

Fallbacks, all ending in Liv's voice: no audio found; a file that won't load (§3); a file of the wrong length.

**Not verified:** against real sites with narration players (Claude in Chrome wasn't connected); a player
that only fetches its file after a tap (BeyondWords and similar often do) won't be found — the page shows
only its settings, and many give the file only through the vendor's API. Watch which sites the owner listens to
and add a vendor lookup where it's worth it.

## 8. Fix: Listen stalling between items (owner, 2026-12-10)

"The listen queue seems to be struggling to consistently play the next piece of audio after an article
(maybe podcast too) finishes." Two causes, the first from §7:

1. **Fetching an article's text waited for the page's audio search** (up to 16 s) on any site other than
   the three papers. When Listen reached an article whose text wasn't loaded yet, the app had to fetch it
   before playing; with the screen locked, iOS can suspend the app once nothing is playing, so that wait
   could stall and the next item never started. Now `fetchArticleBodyLive` returns the server's text at
   once and attaches the page's narration whenever it arrives; the page isn't loaded at all while the app
   is in the background.
2. **The phone's own queue stops in front of an article with no text yet** (`queueNativeUpcoming`), so the
   hand-off to it — and to everything after it, podcasts included — depended on the app being awake. Now
   such an article is fetched ahead of time while the current item plays (`prefetchQueuedArticle`, one at
   a time, no retry of a failure in that session), and the upcoming list is rebuilt so it plays on natively.

Checks: `test/media-listen-handoff.test.js` (7, real app.js functions). Against the code before the fix,
the first test times out (the fetch waited on the page) and the rest fail. Not verified on the phone.

## 5. Checks

- `test/media-article-native-reader.test.js` (+5): the picker (own host first, podcast hosts / http / junk
  refused, none → ""), `audioUrl` through `parseNativeExtractResult`, candidates from `<audio>` and escaped
  JSON through the real script string. Full suite (421 files, 5,183 tests), `vite build` and the browser
  boot check pass.
- **Not verified:** a real Economist page on the phone (that the narration URL is found, and that AVPlayer
  plays it without the site's cookies). First TestFlight check: open an Economist article in Listen and
  press play — Economist narrator = working; Liv's voice = no narration found or it wouldn't load.
