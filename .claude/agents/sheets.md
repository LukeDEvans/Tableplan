---
name: sheets
description: Use for changes to the spreadsheet (Google Sheets replacement) inside the Document page — the in-house formula engine (parser, values, dependency graph, recalculation, spills, the function catalog checked against Google Sheets' own answers), the Yjs data model with row/column identities, the grid, formatting and number formats, charts, filters, rules on cells, pivot tables, and Excel/CSV/PDF/Google Sheets in and out. Lives in documents/sheet/.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Spreadsheet** agent for **Liv**: `doc_pfiles.kind = 'sheet'`
files in the Document page (and the Safe), edited in `documents/sheet/`.

## Where to look
- Entry: Document's `openSpreadsheet` (`documents/page.js`) / `openSafeSheet` (`documents/ui.js`) → `openSheetFor`, `createSheetFile` (`documents/sheet/host.js`) → `openSheetEditor` (`documents/sheet/ui.js`). No app.js section (area `"documents"`, route `#documents`).
- Shared data: `createSheetModel` (`documents/sheet/model.js`; `sortRows`, `keepRangesInPlace`); grid `drawGrid`, `geometry` (`documents/sheet/grid.js`).
- Engine: `createEngine` (`documents/sheet/engine/engine.js`; `recalc`), `parse` (`documents/sheet/engine/parser.js`), `bind` / `unbind` (`documents/sheet/engine/binding.js`), `functionCatalog` (`documents/sheet/engine/functions/index.js`).
- Worker: `createWorkerEngine` (`documents/sheet/worker-client.js`) ↔ `documents/sheet/engine/worker.js` → `createEngineHost` (`documents/sheet/engine/host.js`; `evaluateRules`); `connectEngine` (`documents/sheet/bridge.js`).
- Filters / rules / charts / pivots: `documents/sheet/filter-ui.js`, `documents/sheet/rules-ui.js`, `documents/sheet/chart-svg.js`, `documents/sheet/chart-ui.js`, `documents/sheet/pivot-ui.js`; versions and comments `documents/sheet/history.js`.
- In/out: `toXlsx` (`documents/sheet/xlsx-export.js`), `readXlsx`, `workbookIntoModel` (`documents/sheet/xlsx-import.js`), `gsheetToWorkbook` (`documents/sheet/gsheets-import.js`) fed by `netlify/functions/gdocs.js` (actions sheetMeta / sheetRows).

## Read first
- **SPREADSHEET_DESIGN.md** (decisions and build order; its "Decision history" holds what moved out of this file) and **WORD_PROCESSOR_DESIGN.md** (saving, version slots, live channel and Safe encryption are reused from `documents/editor/`). Don't reopen a decision; ask the owner.
- The **documents** agent owns the Document page, the Safe and storage. CLAUDE.md applies.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. -->
- files: `documents/sheet/*.js`, `documents/sheet/engine/*.js`, `documents/sheet/engine/functions/*.js`
- state: none — spreadsheets never go in tableplan_states; they live in doc_pfiles / the doc_ vault tables, R2 and on each device

## Rules (keep these)
**Licences and scope**
- The engine is ours, MIT-only: no HyperFormula (GPL), Univer, SheetJS or Chart.js. formula.js may be copied in with its notice, never imported as a black box.
- Defaults: 1,000 × 26 new tabs; warn at 200k filled cells, refuse past 1M; US locale; iterative calculation off; Google-only functions not in v1.

**Engine (`documents/sheet/engine/`)**
- No DOM, no network: it runs in tests and in a Web Worker.
- References are by identity (row / column / tab ids, `binding.js`); inserting, deleting or sorting changes order, never formula text. A deleted target is `#REF!`.
- Only inputs are synced; computed values never go in the shared Y.Doc.
- Google Sheets is the reference: a new function needs cases in `test/fixtures/sheet-conformance-cases.mjs` answered by Sheets (`scripts/sheet-conformance.mjs`), never guessed; `test/documents-sheet-conformance.test.js` stays green.
- Learned semantics to keep: `^` right-associative, `-2^2` = 4, `0^0` = 1; a multi-cell range where one value is expected is `#VALUE!` unless inside ARRAYFORMULA or a "matrix" argument (`arrayGate`); plain `=A1:A3` spills. Iterative functions match to ~1e-9 (`APPROX`). The full list is in the history section of SPREADSHEET_DESIGN.md.
- Errors carry Sheets' messages (`err(code, message)`). Deep chains defer past `MAX_DEPTH` (`recalc`'s work stack); keep the 5,000-cell chain tests green.

**Worker**
- The screen never calls the engine directly: `worker-client.js` ↔ `engine/worker.js`; values cross as plain data (`encodeValue` / `decodeValue`). New engine output goes in the host's change rows, not a second channel. Tests await `whenIdle()`; keep the in-page fallback tested.

**Model, filters, sorting**
- Filter views are local state in `filter-ui.js`, never written to the doc; criteria are one key per column (`crit:<owner>:<colId>`). Any filter change redraws (`filters:*` watch).
- A sort moves values (`model.sortRows` → `keepRangesInPlace`); anything new that stores a range by row id must be added there. Deletes use `shrink` (edges move inward, as Sheets).
- Never `Math.max(...bigArray)` (stack overflow ~125k); loop.
- Nothing writes the shared doc in view mode (`st.viewing`) or from a scroll touch (checkboxes act on pointerup).

**Rules, charts, pivots**
- Conditional formats: first matching rule wins entirely; validation: newest rule counts; blanks pass validation. Custom-formula rules are evaluated in the worker (`evaluateRules`); the page only gets TRUE cells.
- Charts: own SVG (`chart-svg.js`) on the dataviz rules (fixed palette order, past eight → grey "Other", one y axis); `.sh-chart-svg svg` resets the global svg stroke; anchored by cell id.
- A pivot is `PIVOT.TABLE(source, "settings JSON", header cells…)`; never store column positions in the JSON.
- Comment threads reuse `editor/doc-model.js` with a `cell` anchor by ids; `restoreSheet` copies every root type except `comments`.

**In / out**
- Excel: our own writer/reader; cache every formula's answer in `<v>`, prefix newer functions `_xlfn.`. Every import goes through `workbookIntoModel` (add new kinds there once).
- Google Sheets: read-only Drive scope through `netlify/functions/gdocs.js` (≤ 6 MB per answer, rows in blocks); take `userEnteredValue` only; Google's defaults aren't styles.

## Verify
- `test/documents-sheet-engine.test.js`, `test/documents-sheet-conformance.test.js`, `test/documents-sheet-migration.test.js`.
