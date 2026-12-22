#!/usr/bin/env node
// Headless QA for Settings › Assistant › Memory: topics, loose ends, the import's review
// and the server switch, with a made-up memory (nothing real is read).
//   node scripts/qa-liv-memory.mjs [url]   (needs `npm run dev:local`; QA_SHOT=/prefix saves pictures)
import { chromium } from "playwright";
const URL = process.argv[2] || "http://localhost:4174/";
const SHOT = process.env.QA_SHOT || "";
let failed = 0;
const check = (cond, name, detail = "") => { if (!cond) failed++; console.log(cond ? `  ✓ ${name}` : `  ✗ ${name} ${detail}`); };
const browser = await chromium.launch({ headless: true, channel: "chrome", args: ["--no-proxy-server", "--proxy-bypass-list=*"] });
try {
  for (const w of [390, 360]) {
    console.log(`${w} px`);
    const page = await (await browser.newContext({ viewport: { width: w, height: 844 } })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(URL, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1200);
    await page.evaluate(async () => {
      const { renderMemorySection } = await import("/assistant-memory-ui.js");
      const host = document.createElement("div");
      host.id = "qaMem";
      host.style.cssText = "position:fixed;inset:0;z-index:99999;overflow:auto;background:var(--surface);color:var(--ink);padding:14px";
      document.body.append(host);
      const personal = [{ id: "l", text: "Call the vet about Biscuit's shots", kind: "loose", due: "2026-12-28" }, { id: "c", text: "Luke lives in Minneapolis", core: true }];
      for (const [t, n] of [["food", 12], ["travel", 9], ["work", 4]]) for (let i = 0; i < n; i++) personal.push({ id: `${t}${i}`, text: `A ${t} note, number ${i}`, topic: t, area: t === "work" && !i ? "finance" : null });
      window.__mem = { facts: { personal, household: [{ id: "h", text: "Prep day is Friday" }] }, unlocked: true, load: async () => {}, saved: [], access: null,
        addMany: async (x) => { window.__mem.saved.push(...x); return { ok: true, saved: x.length }; },
        serverAccess: async () => window.__mem.access, stopServer: async () => { window.__mem.access = null; }, allowServer: async () => { window.__mem.access = { key_version: 1 }; return { ok: true }; }, forgetHistory: async () => {} };
      renderMemorySection(host, { memory: window.__mem, escapeHtml: (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]), infoHeading: ({ tag, title }) => `<${tag}>${title}</${tag}>`, isHouseholdAdmin: () => true, serverKey: async () => window.__key || null });
    });
    await page.waitForSelector(".liv-memory-topic");
    check((await page.locator(".liv-memory-topic").count()) === 3, "a large memory is folded into topics");
    check(await page.isVisible("text=Call the vet about"), "loose ends stay in sight");
    await page.click(".liv-memory-topic >> nth=0");
    check(await page.isVisible("text=A food note, number 11"), "a topic opens");
    if (SHOT) await page.screenshot({ path: `${SHOT}-mem-${w}.png`, fullPage: false });
    await page.click(".liv-memory-server");
    await page.waitForTimeout(150);
    check(/isn't set up/.test(await page.textContent("[data-server-status]")) && !(await page.isChecked(".liv-memory-server")), "the server switch says when it isn't set up");
    await page.evaluate(() => { window.__key = { box_pub: "AAAA", kem_pub: "AAAA" }; });
    await page.click(".liv-memory-server");
    await page.waitForTimeout(150);
    check(await page.isChecked(".liv-memory-server"), "and turns on when it is");
    await page.setInputFiles(".liv-memory-file", { name: "m.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ items: [{ text: "Learning Dutch with Rosetta Stone, a few evenings a week when time allows", topic: "dutch" }, { text: "Shopping day is Wednesday", about: "household", topic: "routines" }, { text: "Prep day is Friday" }, { text: "The PIN is 1234" }] })) });
    await page.waitForSelector(".liv-memory-review");
    check(/2 to bring in/.test(await page.textContent(".liv-memory-review")) && /2 left out/.test(await page.textContent(".liv-memory-review")), "the file is reviewed first");
    const wide = await page.evaluate(() => { const h = document.getElementById("qaMem"); return h.scrollWidth - h.clientWidth; });
    check(wide <= 0, "nothing runs off sideways", String(wide));
    if (SHOT) { await page.locator(".liv-memory-review").scrollIntoViewIfNeeded(); await page.screenshot({ path: `${SHOT}-import-${w}.png` }); }
    await page.uncheck("[data-import='0']");
    await page.click(".liv-memory-import-save");
    await page.waitForTimeout(150);
    check((await page.evaluate(() => window.__mem.saved.map((x) => `${x.about}:${x.text}`).join("|"))) === "household:Shopping day is Wednesday", "only what's ticked is saved, to the right place");
    check(!errors.length, "no page errors", errors.join(" | "));
    await page.close();
  }
} finally { await browser.close(); }
if (failed) { console.error(`${failed} failed`); process.exit(1); }
