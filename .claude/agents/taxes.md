---
name: taxes
description: Use for changes to Liv's tax preparation (federal 1040 + Minnesota M1) — tax-form recognition and filing into Document › Taxes <year>, the "still waiting on" checklist, identifier masking before AI, the tax engine and per-year rule sets, the Taxes button on Finance › Transactions. Lives in taxes/ plus netlify/functions/_tax-inbox.js. Plan and decisions: TAX_DESIGN.md (project doc claude/TAX_DESIGN.md).
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Taxes** domain agent for **Live / Tableplan**. Taxes prepares the
household's federal and Minnesota returns from what Liv already knows; Luke and
Marijane review and submit. Liv never e-files itself.

## Read first
- Root **CLAUDE.md**, **ARCHITECTURE.md**, and the tax design (TAX_DESIGN.md).

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. -->
- files: `taxes/*.js`, `taxes/rules/*.js`, `netlify/functions/_tax-inbox.js`
- state: none yet

## Decisions (Luke, 2026-12-04 — do not re-litigate)
- General coverage, **federal + Minnesota only**. Rules are data per tax year, separate from the engine.
- Tax documents file **automatically** into Household › Document › `Taxes <year>` (one folder per year; Document folders are flat), one toast with Undo. Scans: a "Tax form" destination, suggested when recognized. Email: the sweep notes tax-form attachments in the service-only row `taxinbox_<userId>` (no AI; gated by `mailAiSettings.taxDocuments`, default on) and the app files them when Document, Mail or Finance opens (throttled 10 min).
- Filed returns (1040 / M1) hold the family's SSNs: they go to the **Safe** via the past-return import, never a Taxes folder.
- "Still waiting on" checklist from last year's papers and last year's return.
- Joint vs separate is a per-year choice (Jointly · Separately · Not sure yet); Liv always computes both and shows the difference. Documents live in Household either way.
- Running estimate all year plus a few nudges (can be turned off).
- Taxes opens from a **Taxes** button on Finance › Transactions (search becomes a square magnifier button beside + / filter / bell).
- AI sees documents and amounts, but **SSNs/ITINs and bank account/routing numbers are masked** (`taxes/mask.js`) before any model call; `hasUnmasked` must be checked right before sending. No web access or outward actions for the assistant while tax data is open; tax chats stay out of assistant memory, the improvement log and function logs.
- Yearly rule update via scheduled task (December, January when final forms post, and mid-year when a law passes); tests against IRS/MN worked examples; nothing ships unless they pass.
- Submitting: Luke picks each year — Liv fills Free File Fillable Forms in a laptop browser (he presses Submit), or filled PDFs to sign and mail. Minnesota: mailed until the state's direct-file system exists.
- First season: aim to file the 2026 return with Liv; it must match FreeTaxUSA line by line, else file FreeTaxUSA's.

## Files
- `taxes/tax-forms.js` — pure: recognize a tax form from scan text / email subject, sender, file name; names, tags (`tax`, `tax:<form>`, `tax-year:<y>`), folder names.
- `taxes/checklist.js` — pure: expected documents and the waiting/arrived lists.
- `taxes/mask.js` — pure: reversible identifier masking.
- `netlify/functions/_tax-inbox.js` — the sweep's tax-form notes and the `taxInbox` / `taxInboxDone` gmail actions.
- app.js: `fileTaxScan`, `fileTaxInbox` (near the scan → Document code).
- `taxes/engine.js` — pure fact-graph engine (writable/derived facts, UNKNOWN + missing inputs); knows no tax law. Same idea as the IRS Fact Graph, in plain JS (no JVM/Scala.js toolchain).
- `taxes/rules/federal-2026.js`, `taxes/rules/minnesota-2026.js` — one dictionary per year and jurisdiction; every amount in `P` with its source. What isn't computed yet goes in `notCovered`, never silently zero.
- `taxes/return.js` — household → joint and separate returns (split by `owner` and `allocation`), both compared.
- Tests: `test/taxes-engine.test.js` — worked examples with the arithmetic in comments. A new year copies the rule files, updates `P`, and adds that year's worked examples.
- `taxes/facts.js` — pure: saved facts + Finance tax-tag totals → engine inputs (typed values win; Finance-filled ones say "from Finance"), open questions, Minnesota flags.
- `taxes/taxes-ui.js` — the Taxes window (`createTaxesModule`): filing choice (Jointly · Separately · Not sure yet · Other), estimate with joint vs separate side by side, still-needs, not-worked-out list, IP PIN tip, tax-forms checklist, "Your numbers". Saves debounced; only the estimate redraws while typing.
- Data: `tax_years` table (scope = household, year; filing_status, facts, allocation, dismissed; RLS `doc_can_access` + MFA; migration 2026-12-04-tax-years). Amounts and answers only — never SSNs.
- Finance › Transactions toolbar: Taxes button (estimate in its label) + square magnifier that opens/closes search (`financeSearchOpen` in finance-ui.js). app.js glue: `taxesModule`, `openTaxesScreen`, `preloadTaxes` (once per session when Finance opens). QA: `npm run qa:taxes`.
- `taxes/read.js` — pure: the reading prompt per form (W-2, 1099-INT, 1099-DIV, 1098, a filed return), `parseReading` (every value checked), `readingToFacts` (one entry per Document file, `liv: true` + confidence, owner by first name), past-return helpers. Bundled into the `tax-read` Supabase function.
- `taxes/pdf-text.js` — a PDF's text on the device with pdf.js (`pdfjs-dist`, lazy); a scanned PDF's pages become images for the phone's text recognition. Nothing is sent before `taxes/mask.js` masks it.
- `supabase/functions/tax-read/` — Edge Function (JWT checked): refuses SSN-shaped text, checks the assistant budget, reads with Claude Sonnet, logs tokens/cost to `assistant_usage` (reason `tax-read`), never content. Bundle: `npm run build:tax-read` (test checks it's current). Deploys from the repo on merge — no Netlify deploy.
- Reading in the Taxes window: forms filed in `Taxes <year>` are read when it opens (5 per opening, each once; a failure retries the next day); "Import a past return" reads a 1040/M1 PDF, saves its summary on that year's row, fills names/dependents for this year, adds the return's employers and payers to the checklist, and offers "Keep the PDF in the Safe" (Document's `openSafeWith`, Face ID first).
- Minnesota credits computed (2026-12-04): marriage credit (`marriageCredit`, Schedule M1MA steps with the look-up table's band midpoints under $125,000 of lesser earnings; matches the Department's worked example) and the 529 credit vs subtraction (`credit529Max`, `use529Credit` tries both and keeps the lower tax).
- `taxes/nudges.js` — pure year-round tips (December 529, mid-year withholding, large refund), each only when re-running the numbers shows it's worth it; shown under the estimate; dismiss one or "Turn off tips" (`dismissed`).
- Review: "Checked by" lists household members; each marks their own part (`facts.reviews[userId]`).
- Minnesota home (Luke, 2026-12-04): renters' credit (Schedule M1RENT: 17% of CRP rent, 2026 table, limit $79,330; refundable, in the M1 total) and the homeowner's Homestead Credit Refund (Form M1PR worksheet, 2027 statement + 2026 household income, limit $147,110; special refund M1PR-SR) — the M1PR is filed apart and shown apart. "Your home" on the Taxes screen: Rent / Own / Neither. Liv reads CRPs (`MN-CRP`, several add up) and property tax statements (`MN-PTR`; a statement payable in 2027 files under 2026). W-2 box 12 feeds M1PR household income (pre-tax deferrals added back; all contributions subtracted up to $7,500 / $15,000).
- Investments (Luke, 2026-12-04): Liv reads consolidated 1099s (interest, dividends incl. foreign tax and box 2a, and the 1099-B summary by Form 8949 category A–F), standalone 1099-B, 1099-R and 5498. `capitalGainsFrom` sums sales (proceeds − basis + wash sale) into short/long plus typed totals and last year's loss carryover (read from an imported return's Capital Loss Carryover Worksheet). Federal: foreign tax credit by election (≤ $300 / $600 joint; above → `form1116` flag), direct rollovers (code G/H) untaxed, 10% early-distribution tax for code 1. Flagged: Form 1116, Form 8606 (code J), traditional IRA deductibility, accrued market discount, 1099-R taxable not determined. Not yet: crypto (1099-DA), stock compensation (RSU/ESPP), K-1s.

- **Earned income credits (2026-12-04):** federal EITC (Rev. Proc. 2025-32 §4.06, figured on the EIC Table's $50 midpoints; investment income over $12,200 → none; childless filers need someone 25–64) and Minnesota's working family credit (290.0671, 2026: 4% of the first $9,690 plus the older-child amounts), phased out **together** with the MN child credit on Schedule M1CWFC. Student loan interest phases out over MAGI $85k–$100k / $175k–$205k joint, none for MFS; educator expenses $350.
- **Education (2026-12-04):** Form 8863 — AOTC ($2,500 per student, 40% refundable, not refundable for a supported student under 24) and lifetime learning (20% of $10,000), MAGI $80k–$90k / $160k–$180k, none for MFS; credits stack in Schedule 3 order (foreign tax, dependent care, education, then the child credit). Minnesota K-12 (M1ED): 75% credit to $1,500 per child, reduced $1 ($2 for 2+) per $4 over $77,550, then the subtraction ($1,625 K–6 / $2,500 7–12) for expenses the credit didn't use plus private tuition. Liv reads 1098-T and 1098-E (the tax-read function's kinds; rebuild the bundle).
- **Paying during the year (2026-12-04):** `taxes/estimates.js` — Form 2210 / M15 regular method as a day-by-day shortfall × rate (withholding even across the four due dates; estimates even unless dated), safe harbors 90% / 100% / 110% over $150k AGI, floors $1,000 federal / $500 Minnesota; next year's quarterly estimates; W-4 / W-4MN extra per paycheck. Rates live in `ESTIMATE_RULES` (federal per quarter, Minnesota per year) — update them with the yearly rules task. Last year's tax comes from the imported return or typed fields. The penalty is shown beside the estimate, not added into it.
- **HSA, Social Security, unemployment (2026-12-04):** Form 8889 ($4,400 / $8,750, +$1,000 at 55; payroll money from W-2 box 12 W; both spouses on family coverage share one limit; unspent withdrawals taxed + 20% under 65; excess contributions flagged). SSA-1099s and 1099-Gs as lists by owner (withholding counts). Minnesota's Social Security subtraction: greater of simplified (10% off per $4,000 or fraction over $110,780 / $86,410 / $55,390) and alternate ($5,840 / $4,560 / $2,920 less 20% of provisional income over $88,630 / $69,250 / $44,315). Liv reads SSA-1099, 1099-G (a state refund is noted, not added) and 1099-SA.
- **Self-employment (2026-12-04):** Schedule C per business (mileage 72.5¢ to June 30 and 76¢ after, simplified home office), Schedule SE per person (W-2 Social Security wages use up the $184,500 base first; none under $400), half SE tax / SEP or solo 401(k) / SE health insurance as adjustments, Form 8959 counting SE earnings, earned income including net SE earnings, QBI (8995: 20%, income cap, $400 minimum; above $201,750 / $403,500 flagged). Liv reads 1099-NEC / 1099-K into the person's business unless its income was typed.
