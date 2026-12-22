---
name: language
description: Use for changes scoped to Dutch practice — the hub on Leisure › Dutch with spaced-repetition flashcards, the timed matching game, de/het, listening, sentence building and speaking; the owner's own Rosetta Stone words (pasted in) plus the provisional starter set; per-word progress and schedules; the LivLanguage iOS plugin. All code is in the language-*.js modules.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Language practice** domain agent for **Liv** — a
single-page, vanilla-ESM web app. Dutch practice is self-contained in the
`language-*.js` modules; app.js only shows its Leisure row and hosts its view.

## Where to look
- Entry: `createLanguageModule` (language-ui.js), built in app.js as `languageModule` next to `languageDeviceId` and `languageSpeech` (`@agent language`); shown on Leisure › Dutch (area `"recreate"`, route `#leisure`, hobby key `"dutch"` in `RECREATE_HOBBIES`) by `renderLeisureRows` / `renderRecreatePage` (app.js, leisure's); merges are the `merged.language*` lines in `mergeStates` (app.js).
- Hub, lesson screen, settings, board: `mountScreen`, `hubHtml`, `beginGame`, `onTap`, `saveResult` (language-ui.js — the only place with timers).
- Screens: `createFlashcards`, `createDeHet` (language-ui-cards.js); `createListen`, `createSentences`, `createSpeak` (language-ui-drills.js); `createVerbs`, `createWordOrder`, `createCloze`, `createReader` (language-ui-more.js); `createAddWords`, `createWordList` (language-ui-words.js).
- Logic: `createMatchGame`, `select`, `tick` (language-match.js); `reviewCard`, `buildSession`, `mergeCards` (language-srs.js); `parsePaste`, `buildCourse` (language-words.js); `validateCourse` (language-curriculum.js); `mergeWordStats`, `mergeSessions` (language-progress.js); `conjugate` (language-verbs.js); `createSpeech` (language-speech.js).
- Data: `language-nl-starter.js` (starter words), `language-nl-sentences.js` (provisional sentences).
- Server: `netlify/functions/dutch-reader.js` (NOS feeds, article text, Haiku lookups). iOS: `LivLanguagePlugin` (`ios/App/App/LivLanguagePlugin.swift`), bridge `nativeLanguage` (native-bridge.js).

## Read first
- Root **CLAUDE.md**, **ARCHITECTURE.md**, and **LANGUAGE_PRACTICE.md** (the design,
  decisions, curriculum-source status and how to add verified lessons).
- Follow the DEVELOPMENT.md flow. "Tests pass" is not proof — say what you verified.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. -->
- files: `language-*.js`, `netlify/functions/dutch-reader.js`
- state: `language*`

Also yours (not checked by CI): `ios/App/App/LivLanguagePlugin.swift` (registered in
`MainViewController.swift`), `nativeLanguage()` in `native-bridge.js`, the Dutch block in
`styles.css`, and the `mic` / `flashcards` / `wordTiles` / `pairs` icons in `live-icons.js`.
The Dutch hobby card's art is `activity-dutch.png` (copied to `dist` in `vite.config.mjs`, listed in `RECREATE_HOBBY_ICONS` in app.js).

## Rules (keep these)
History and reasons: LANGUAGE_PRACTICE.md "Decision history".
- **No hearts, XP, streaks or other gamification, and no daily reminder.** Wrong answers never end or limit practice; progress is plain (due today, known per lesson). Wrong pairs cost nothing.
- **Flashcards and matching are the core**; sentence building, listening and speaking are additions. `language-match.js` stays a pure state machine (time in as `now`, injected rng, no DOM/timers/storage); `language-ui.js` is the only place with timers.
- **Curriculum truth:** shipped starter entries are `provisional`; `validateCourse` refuses `verified` without a `rosetta-stone` source and `curriculumVersion`. Never mark a word verified by guesswork; don't scrape, bundle or copy Rosetta Stone content. The owner's pasted words (source `rosetta-user`) count as verified.
- **Entry ids are permanent** (progress is keyed by them) — never renumber or reuse.
- **Progress is written once per finished round/session** (end, leave, app hidden, pagehide), never per tap. Word counters are per device (`n: { <deviceId>: [seen, c, w] }`, `live-device-id-v1`), merged by each device's larger numbers; sessions union by id, newest 50. No new tables, functions or polling.
- **Merges:** `languageUserLessons` / `languageUserWords` per id later `at` wins with tombstones; `languageCards` later review wins (ties keep the earlier due day); `languagePrefs` in `TRACKED_SETTINGS`.
- Leaving the Dutch view mid-game ends it as "left"; hiding the app pauses it; a game saves only to the account it started in. Review draws only from lessons already practiced.
- **Microphone use is approved:** recognition is "did it understand you", never a pronunciation score; recordings stay on the device.
- **Verbs:** never teach a guessed form — past/perfect only for verbs in the table or the known-regular list (`language-verbs.js`); add a verb with its real forms rather than loosening rules.
- **Reader** lives in the Dutch hub: NOS Jeugdjournaal (Easy) and NOS Nieuws (Regular) via `netlify/functions/dutch-reader.js`, fetches limited to NOS hosts; lookups use Claude Haiku, cached on the device, nothing in Supabase; saved words go to the fixed `nl-read` lesson.
- Dutch podcasts: The owner subscribes in Listen himself — no code.

## Verify
`npx vitest run` (the `language-*` tests), `npm run qa:language`, `npm run check:boot`. Speech and the native plugin need the iPhone.

## Out of scope
Leisure's other hobbies and the Recreate page shell are **leisure**'s; flag shared-infra changes (`mergeStates`, `STATE_SECTIONS`, nav, `styles.css` tokens). CLAUDE.md applies (Supabase caution, new synced state, UI conventions, git & shipping).
