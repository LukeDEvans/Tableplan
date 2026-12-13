// qa-theme-sweep.mjs — find colours no theme reaches (ISSUES P2 "Themes: hard-coded
// colors"). Opens every page the local-dev view reaches, at phone width, in dark mode
// with Classic and with Halloween, and lists visible elements that
//   • paint a light background in dark mode (a literal #fff / light grey left behind), or
//   • have text under 3:1 against what's behind it.
// Each finding names the element's classes so the CSS rule can be found. Elements
// that are meant to keep their own colours (photos, swatches, logos, team colours,
// the house toggle's knob, maps) are skipped by class.
// Needs the dev server (npm run dev:local).
//   node scripts/qa-theme-sweep.mjs [url] [screenshotDir] [--strict]
// --strict: exit 1 when anything is found (for CI-style use once the sweep is done).
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const args = process.argv.slice(2);
const STRICT = args.includes("--strict");
const [URL = "http://localhost:4174/", SHOTS = ""] = args.filter((a) => !a.startsWith("--"));
const LAUNCH = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
async function launch() {
  try { return await chromium.launch({ ...LAUNCH, channel: "chrome" }); } catch {}
  try { return await chromium.launch(LAUNCH); } catch {}
  return chromium.launch({ ...LAUNCH, executablePath: `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium` });
}

const PAGES = [["meal", "titleMealPlanBtn"], ["calendar", "titlePlanBtn"], ["news", "titleNewsBtn"], ["finance", "titleFinanceBtn"], ["shop", "titleShopBtn"], ["watch", "titleWatchBtn"], ["listen", "titleListenBtn"],
  ["message", "titleMailBtn"], ["document", "titleDocumentsBtn"], ["explore", "titleExploreBtn"], ["exercise", "titleExerciseBtn"], ["leisure", "titleLeisureBtn"]];
const PALETTES = ["classic", "halloween"];

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.getElementById("lockDevSignInBtn") && !document.getElementById("lockDevSignInBtn").hidden), { timeout: 20000 });
if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
await page.waitForFunction(() => document.body.classList.contains("app-authed"), { timeout: 10000 });
await page.waitForTimeout(1200);

const setLook = (palette) => page.evaluate((palette) => {
  for (const el of [document.documentElement, document.body]) {
    el.dataset.theme = "dark";
    if (palette === "classic") delete el.dataset.palette; else el.dataset.palette = palette;
  }
}, palette);

// Runs in the page: findings for what's on screen now.
const scan = () => page.evaluate(() => {
  const SKIP = /(photo|thumb|poster|artwork|cover|avatar|swatch|logo|team|flag|map|leaflet|radar|knob|color-dot|colour-dot|chip-color|calendar-color|cal-dot|-art\b|weather-art|wx-art|album|qr|barcode|score-crest|crest|emoji|icon-img|canvas)/i;
  const rgba = (s) => { const m = String(s).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const mix = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const bgOf = (el) => {
    const stack = [];
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== "none" && !/gradient/.test(cs.backgroundImage)) return null; // over an image: can't judge
      const c = rgba(cs.backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 0.99) break; }
    }
    let out = { r: 0, g: 0, b: 0, a: 1 };
    const base = rgba(getComputedStyle(document.body).backgroundColor) || out;
    out = base.a > 0 ? { ...base, a: 1 } : out;
    for (const c of stack.reverse()) out = mix(c, out);
    return out;
  };
  const name = (el) => {
    const cls = [...el.classList].filter((c) => !/^is-/.test(c)).slice(0, 3).join(".");
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${cls ? `.${cls}` : ""}`;
  };
  const path = (el) => { const parts = []; for (let e = el; e && e !== document.body && parts.length < 4; e = e.parentElement) parts.unshift(name(e)); return parts.join(" > "); };
  const seen = new Set();
  const found = [];
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) return false; const cs = getComputedStyle(el); return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.2; };
  for (const el of document.querySelectorAll("body *")) {
    if (["SCRIPT", "STYLE", "IMG", "SVG", "PATH", "VIDEO", "CANVAS", "IFRAME", "OPTION"].includes(el.tagName.toUpperCase())) continue;
    if (el.closest("svg, [hidden], dialog:not([open])")) continue;
    if (!vis(el)) continue;
    const anc = path(el);
    if (SKIP.test(anc) || SKIP.test(el.className?.baseVal ?? el.className ?? "")) continue;
    const cs = getComputedStyle(el);
    const bg = rgba(cs.backgroundColor);
    const r = el.getBoundingClientRect();
    if (bg && bg.a > 0.6 && lum(bg) > 0.6 && r.width * r.height > 400) {
      const key = `bg|${name(el)}`;
      if (!seen.has(key)) { seen.add(key); found.push({ kind: "light background", where: anc, color: cs.backgroundColor }); }
    }
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (own) {
      const fg = rgba(cs.color); const under = bgOf(el);
      if (fg && under) {
        const fgc = fg.a < 1 ? mix(fg, under) : fg;
        const cr = ratio(fgc, under);
        if (cr < 3) {
          const key = `fg|${name(el)}`;
          if (!seen.has(key)) { seen.add(key); found.push({ kind: `text ${cr.toFixed(2)}:1`, where: anc, color: `${cs.color} on rgb(${Math.round(under.r)},${Math.round(under.g)},${Math.round(under.b)})`, text: el.textContent.trim().slice(0, 30) }); }
        }
      }
    }
  }
  return found;
});

let total = 0;
for (const palette of PALETTES) {
  await setLook(palette);
  for (const [pg, btn] of PAGES) {
    await page.evaluate((id) => document.getElementById(id)?.click(), btn);
    await page.waitForTimeout(900);
    await setLook(palette); // a page switch may re-apply the person's look
    await page.waitForTimeout(150);
    const f = await scan();
    if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/${palette}-${pg}.png` }); }
    total += f.length;
    console.log(`\n▸ ${palette} dark · ${pg}: ${f.length ? `${f.length} finding(s)` : "clean"}`);
    for (const x of f) console.log(`  · ${x.kind} — ${x.where}  [${x.color}]${x.text ? ` "${x.text}"` : ""}`);
  }
}
await browser.close();
if (errors.length) console.log(`\npage errors: ${errors.join(" | ")}`);
console.log(`\n${total ? `${total} finding(s)` : "✔ nothing found"}`);
process.exit(STRICT && total ? 1 : 0);
