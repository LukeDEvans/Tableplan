// qa-chat-doc-picker.mjs — Chat with Liv › + › From Document (assistant-doc-picker.js)
// in the real app at phone width, against a fake Document library (no network).
// Needs the dev server (npm run dev:local).
//   node scripts/qa-chat-doc-picker.mjs [url] [screenshotDir]
// Checks: the + menu lists "From Document"; the sheet lists only files Liv can read,
// switches pages, searches, fits a 360px phone; a picked file lands in the chat's tray.
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const URL = process.argv[2] || "http://localhost:4174/";
const SHOTS = process.argv[3] || "";
if (SHOTS && !existsSync(SHOTS)) mkdirSync(SHOTS, { recursive: true });
const ARGS = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };

async function launch() {
  try { return await chromium.launch({ ...ARGS, channel: "chrome" }); } catch {}
  try { return await chromium.launch(ARGS); } catch {}
  return chromium.launch({ ...ARGS, executablePath: `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium` });
}

let failures = 0;
const check = (ok, m) => { if (ok) console.log(`  ✓ ${m}`); else { failures++; console.log(`  ✖ ${m}`); } };

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, hasTouch: true });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.classList.contains("app-authed") || !document.getElementById("lockDevSignInBtn")?.hidden, { timeout: 20000 });
if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) {
  await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"));
}
await page.waitForTimeout(800);

// The menu item (shown only where a Document page exists; local dev has one).
await page.evaluate(() => document.getElementById("livBtn")?.click() || document.querySelector("[data-liv-open], .liv-btn")?.click());
await page.waitForTimeout(300);
const menuItem = await page.evaluate(() => { const b = document.getElementById("aiChatAttachDocument"); return b ? { text: b.textContent.trim(), hidden: b.hidden } : null; });
check(menuItem?.text === "From Document", `"From Document" is in the + menu (${menuItem ? (menuItem.hidden ? "hidden here" : "shown") : "missing"})`);

// The sheet against a fake library, through the real module and the real sheet.
await page.evaluate(async () => {
  const [{ openDocumentPicker }, { attachmentKind }, { openUtilitySheet }] = await Promise.all([
    import("/assistant-doc-picker.js"), import("/assistant-attachments.js"), import("/utilities-ui.js"),
  ]);
  const files = {
    house: [
      { id: "1", kind: "file", name: "Lease agreement with a rather long name for a narrow phone.pdf", mime: "application/pdf", tags: ["home"], createdAt: "2026-11-01T10:00:00Z", pages: 4 },
      { id: "2", kind: "doc", name: "Meeting notes", mime: "application/x-liv-doc" },
      { id: "3", kind: "file", name: "Receipt", mime: "text/plain", tags: ["receipt"], documentDate: "2026-12-01" },
    ],
    me: [{ id: "9", kind: "file", name: "Passport scan", mime: "image/png" }],
  };
  window.__picked = null;
  openDocumentPicker({
    openSheet: openUtilitySheet,
    pages: [{ scope: "house", label: "Household" }, { scope: "me", label: "Personal" }],
    library: async () => ({ files: async (s) => files[s], open: async (s, id) => ({ bytes: new TextEncoder().encode("Rent is $1,850 a month."), name: files[s].find((f) => f.id === id).name, mime: "text/plain" }) }),
    attachmentKind,
    esc: (x) => String(x).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])),
    onPick: (f) => { window.__picked = { name: f.name, type: f.type, size: f.size }; },
    toast: () => {},
  });
});
await page.waitForSelector(".chat-doc-picker .chat-doc-item");
const names = await page.$$eval(".chat-doc-name", (els) => els.map((e) => e.textContent));
check(names.length === 2 && !names.includes("Meeting notes"), `only readable files are listed (${names.length})`);
const fits = await page.evaluate(() => { const d = document.querySelector(".chat-doc-picker"); const b = d.querySelector(".utility-sheet-body"); return b.scrollWidth <= b.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth + 1; });
check(fits, "the sheet fits a 360px phone (no sideways scroll)");
if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-doc-picker.png` });
await page.fill(".chat-doc-search", "receipt");
const afterSearch = await page.$$eval(".chat-doc-name", (els) => els.map((e) => e.textContent));
check(afterSearch.length === 1 && afterSearch[0] === "Receipt", "search narrows the list (by tag)");
await page.fill(".chat-doc-search", "");
await page.click('[data-doc-scope="me"]');
await page.waitForFunction(() => document.querySelector(".chat-doc-name")?.textContent === "Passport scan");
check(true, "switching to Personal lists its files");
await page.click('[data-doc-scope="house"]');
await page.waitForFunction(() => document.querySelectorAll(".chat-doc-item").length === 2);
await page.click('[data-doc-id="3"]');
await page.waitForFunction(() => window.__picked);
const picked = await page.evaluate(() => window.__picked);
check(picked?.name === "Receipt.txt" && picked?.type === "text/plain", `the picked file is handed on (${picked?.name})`);
check(!(await page.$(".chat-doc-picker")), "the sheet closes after picking");
check(!errors.length, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);

await browser.close();
console.log(failures ? `\n✖ ${failures} failed` : "\n✔ Chat doc picker QA passed");
process.exit(failures ? 1 : 0);
