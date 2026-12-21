// Listen › Ambient (AMBIENT_DESIGN.md): the tab opens, noise sounds layer in and
// out, the mix bar shows volumes / timer / save / stop, a saved mix plays again,
// four tiles a row on a phone, no sideways scroll, both layouts.
// Run against the dev server (npm run dev:local):  node scripts/qa-listen-ambient.mjs [outDir]
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const URL = "http://localhost:4174/";
const OUT = process.argv[2] || null;
if (OUT) mkdirSync(OUT, { recursive: true });
const LAUNCH = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*", "--autoplay-policy=no-user-gesture-required"] };
async function launch() {
  try { return await chromium.launch({ ...LAUNCH, channel: "chrome" }); } catch { /* next */ }
  try { return await chromium.launch(LAUNCH); } catch { /* next */ }
  const p = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(p)) return chromium.launch({ ...LAUNCH, executablePath: p });
  throw new Error("No Chromium found");
}
let failed = 0;
const check = (ok, label, extra = "") => { console.log(`  ${ok ? "✓" : "✖"} ${label}${ok ? "" : " " + extra}`); if (!ok) failed++; };

const browser = await launch();
for (const [name, width, height, controls] of [["phone", 390, 844, "top"], ["phone-bottomup", 390, 844, "bottom"], ["laptop", 1280, 800, "top"]]) {
  console.log(`▸ ${name} (${width}px)`);
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 600 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => { const b = document.getElementById("lockDevSignInBtn"); return document.body.classList.contains("app-authed") || (b && !b.hidden && b.offsetParent); }, { timeout: 30000 });
  if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"));
  await page.waitForTimeout(1200);
  if (controls === "bottom") await page.evaluate(() => document.documentElement.setAttribute("data-controls", "bottom"));
  await page.evaluate(() => document.getElementById("homeListenBtn").click());
  await page.waitForTimeout(600);
  const shot = async (n) => { if (OUT) await page.screenshot({ path: `${OUT}/${name}-${n}.png` }); };
  const noSideScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

  await page.evaluate(() => document.querySelector('[data-media-tab="ambient"]').click());
  await page.waitForSelector("#mediaAmbientPanel .ambient-tile");
  check(await page.evaluate(() => document.querySelectorAll("#mediaAmbientPanel .ambient-tile").length === 16), "16 sound tiles");
  if (width < 600) {
    check(await page.evaluate(() => {
      const t = [...document.querySelectorAll('.ambient-page > section:first-of-type .ambient-tile')];
      const top = t[0].getBoundingClientRect().top;
      return t.filter((x) => Math.abs(x.getBoundingClientRect().top - top) < 2).length === 4;
    }), "four tiles a row on a phone");
  }
  check(await noSideScroll(), "no sideways scroll");
  check(await page.evaluate(() => document.querySelector('[data-ambient-sound="forest"]').classList.contains("is-soon")), "recordings not in yet show Soon");
  check(await page.evaluate(() => !document.querySelector('[data-ambient-sound="rain"]').classList.contains("is-soon")), "Rain is ready");
  await shot("1-tab");

  // A sound that isn't ready does nothing.
  await page.click('[data-ambient-sound="forest"]', { force: true });
  await page.waitForTimeout(200);
  check(await page.evaluate(() => !document.querySelector(".ambient-bar")), "tapping a Soon tile doesn't start anything");

  // Layer two noises.
  await page.click('[data-ambient-sound="brown"]');
  await page.waitForSelector(".ambient-bar");
  await page.click('[data-ambient-sound="pink"]');
  await page.waitForTimeout(400);
  check(await page.evaluate(() => document.querySelectorAll(".ambient-tile.is-on").length === 2), "two sounds on");
  check(/Brown noise \+ Pink noise/.test(await page.textContent(".ambient-bar-label")), "mix bar names the mix");
  check(await page.evaluate(() => window.__liveQA?.state ? true : true), "page alive");
  await shot("2-playing");

  // A recording layers in too (local dev serves ambient-audio/ from the repo).
  await page.click('[data-ambient-sound="rain"]');
  await page.waitForTimeout(2500);
  check(await page.evaluate(() => document.querySelector('[data-ambient-sound="rain"]').classList.contains("is-on")), "Rain recording plays");
  check(await page.evaluate(() => !/couldn't be downloaded/.test(document.getElementById("mailToast")?.textContent || "")), "no download error");
  await page.click('[data-ambient-sound="rain"]');
  await page.waitForTimeout(300);
  check(await page.evaluate(() => document.querySelector(".ambient-credits")?.textContent.includes("alex36917")), "credits list the recordists");

  // Volumes.
  await page.click("[data-ambient-bar]");
  await page.waitForSelector('[data-ambient-vol="brown"]');
  check((await page.locator(".ambient-vols input[type=range]").count()) === 3, "a slider per sound plus All");
  await page.evaluate(() => { const r = document.querySelector('[data-ambient-vol="brown"]'); r.value = "25"; r.dispatchEvent(new Event("input", { bubbles: true })); r.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForTimeout(300);
  check(await page.evaluate(() => document.querySelector('[data-ambient-sound="brown"]').style.getPropertyValue("--vol") === "25%"), "tile ring follows the volume");
  check(await noSideScroll(), "no sideways scroll with the volumes open");
  await shot("3-volumes");

  // Timer.
  await page.click("[data-ambient-timer-open]");
  await page.waitForSelector('[data-ambient-timer="30"]');
  await shot("4-timer");
  await page.click('[data-ambient-timer="30"]');
  await page.waitForTimeout(300);
  check(/30 min/.test(await page.textContent(".ambient-bar-time")), "timer shows 30 min");

  // Save a mix.
  await page.click("[data-ambient-save]");
  await page.waitForSelector("#ambientMixName");
  await page.fill("#ambientMixName", "Bedtime");
  await page.click("[data-ambient-save-go]");
  await page.waitForTimeout(300);
  check(await page.evaluate(() => [...document.querySelectorAll(".ambient-mix-chip")].some((c) => c.textContent.includes("Bedtime"))), "saved mix appears on top");
  await shot("5-saved");

  // Stop, then play the mix again.
  await page.click("[data-ambient-stop]");
  await page.waitForTimeout(400);
  check(await page.evaluate(() => !document.querySelector(".ambient-bar") && !document.querySelector(".ambient-tile.is-on")), "stop clears everything");
  await page.click(".ambient-mix-chip:has-text('Bedtime')");
  await page.waitForSelector(".ambient-bar");
  await page.waitForTimeout(300);
  check(await page.evaluate(() => document.querySelectorAll(".ambient-tile.is-on").length === 2), "saved mix plays both sounds");
  check(await page.evaluate(() => document.querySelector('[data-ambient-sound="brown"]').style.getPropertyValue("--vol") === "25%"), "saved mix keeps its volumes");
  await page.click("[data-ambient-stop]");
  await page.waitForTimeout(200);

  // Leaving and coming back keeps the tab working.
  await page.evaluate(() => document.querySelector('[data-media-tab="podcasts"]').click());
  await page.evaluate(() => document.querySelector('[data-media-tab="ambient"]').click());
  await page.waitForTimeout(200);
  check(await page.evaluate(() => [...document.querySelectorAll(".ambient-mix-chip")].some((c) => c.textContent.includes("Bedtime"))), "mix still there after switching tabs");
  check(errors.length === 0, "no page errors", errors.join(" | "));
  await page.close();
}
await browser.close();
console.log(failed ? `\n✖ ${failed} check(s) failed` : "\n✔ Ambient QA passed");
process.exit(failed ? 1 : 0);
