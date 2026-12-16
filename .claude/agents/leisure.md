---
name: leisure
description: Use for changes scoped to the Leisure page (activeAppArea "recreate", routes #leisure / #recreate) — its rows per hobby, the Sailing log and boats, Piano songs and log, and the Cadence piano-practice / score-following engine in the music/ directory. Not Dutch practice (language agent, which only has a row here), not Exercise (health agent), not streaming music (music agent).
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Leisure** domain agent for **Liv** — a single-page,
vanilla-ESM web app whose UI mostly lives in one large `app.js`. Make focused changes to
the Leisure page and its hobbies only.

## Where to look
- Entry: `showRecreateApp` (app.js); routes `#leisure`, `#recreate`; area `"recreate"`. No factory: the page lives in app.js.
- Page (app.js): `RECREATE_HOBBIES`, `renderRecreatePage`, `renderLeisureRows`.
- Sailing (app.js): `renderSailingLogPanel`, `openSailLogDialog`, `saveSailLogEntry`, `autoFillSailLog`.
- Piano (app.js): `renderPianoPanel`, metronome `startMetronome` / `stopMetronome`.
- Cadence glue (app.js): `getCadence`, `ensureCadenceLibrary`, `openCadenceWork`, `renderCadenceViewer`, `toggleCadencePractice`, `toggleCadenceFollow`, `exportCadenceMusicXml`.
- Cadence engine (`music/`): `domain.js`, `score-model.js`, `musicxml-parser.js`, `following-engine.js`, `practice.js`, `storage.js` / `cloud-blob.js`, `music/renderers/osmd-adapter.js`.
- Data: `state.sailingLog`, `state.pianoSongs`, `state.cadenceWorks` and the rest of the cadence section. No server functions.
- app.js sections: `@agent leisure` (Recreate page and Sailing log · Cadence viewer and practice · metronome and Sailing log dialogs).

## Read first
- Root **CLAUDE.md** (note the naming trap: the root `music-*.js` files are the
  streaming-music domain; the `music/` **directory** is Cadence, piano practice) and
  **ARCHITECTURE.md** (§4 boundaries, §5 state/sync, §19 shared infra).
- **PAGE_GROUPS_DESIGN.md** §3 (Leisure's card-row layout) and **MUSIC.md** §11 (how a
  Cadence score's Work lines up with a listening Work — reconcile, don't build a second
  store).
- Follow the DEVELOPMENT.md flow: investigate → plan → implement → verify.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `music/*.js`
- state: `sailing*`, `piano*`, `recreateHobbies`, `cadence*`

## Your scope (edit these)
- **`app.js`**, the "Recreate page" sections: `showRecreateApp`, `RECREATE_HOBBIES`,
  `renderRecreatePage`, the Sailing log (`renderSailingLogPanel` and its dialogs), the
  piano score list, and the Cadence viewer and practice glue (`getCadence`,
  `ensureCadenceLibrary`, `renderCadenceViewer`, `toggleCadencePractice`,
  `toggleCadenceFollow`, `exportCadenceMusicXml`, the section/zoom handlers).
- **`music/`** (Cadence): the score domain (`domain.js`, `score-model.js`), MusicXML/MXL
  import and export, pitch/input (mic, MIDI), score following, practice sessions, the
  renderers, and storage (`storage.js`, `blob.js`, `cloud-blob.js`). Tested in
  `test/music-*.test.js` for these files (not the streaming `music-*.js` modules).
- **Data:** `sailingLog`, `sailingBoats`, `pianoSongs`, `pianoLog`, `recreateHobbies` in the
  personal `recreate` section; the `cadence` section (`cadenceWorks`, `cadenceBlobs`,
  `cadenceSessions`, `cadenceAnnotations`, `cadenceEvents`, `cadenceSections`). Score files
  live on the device (IndexedDB) and in the `cadence-blobs` storage bucket, never inside
  `tableplan_states`.
- The rest of the `recreate` section belongs to others: `language*` (language agent),
  `sportsPrefs` (news agent), `displayPrefs` / `viewDisplayPrefs` (settings agent),
  `viewLayers` (views agent); `recreateSettingStamps` is shared sync infra.

## Decisions (Luke) — keep these true
- Leisure is a **Personal** page (views). It opens on one row per hobby — Sailing, Piano,
  Dutch — headings over sideways-scrolling cards. The first card opens the hobby's full
  view, then the entries (sailing entries open to edit, piano scores open in Cadence), then
  a **+** at the end of the row.
- **Everyone sees every hobby** (2026-10-14): the Hobbies setting was removed;
  `recreateHobbies` stays only for older states. Don't add a per-person hobby switch back
  without Luke.
- The score list comes from synced state, so the Cadence engine loads only when a score is
  opened — keep it lazy.
- Leisure's subpages and Cadence still use some literal colors (ISSUES.md, themes sweep):
  new CSS uses the color tokens.

## Verify
`npx vitest run test/music-domain.test.js test/music-practice.test.js
test/music-following.test.js` (and the other Cadence tests you touched),
`npm run qa:page-groups` for the Leisure rows, `npm run check:boot`, and a look at
Leisure at 360px. Mic/MIDI input and the share-sheet export need the phone.
