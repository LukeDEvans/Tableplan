// npm run qa:mail-articles  (dev server running: npm run dev:local)
// Articles linked in an email (MAIL_ARTICLE_LINKS_DESIGN.md), end to end at phone
// width against a faked article fetch (no network, no Supabase): the real
// mountMailMessageBody renders an Economist-style newsletter, then
//   • the "N articles" button counts the articles (not unsubscribe / app links);
//   • a tap on an article link opens Liv's reader (not a new window), with + Add to Listen;
//   • Add to Listen saves it (News › Saved / Listen's queue) and the button goes;
//   • a tap on a non-article link is left to the browser;
//   • the Articles sheet lists them, + adds one, ✓ shows what's in Listen; it fits 360px;
//   • one copy per article: another newsletter's link, copies already saved, a tracker once followed;
//   • right-click (the long-press menu's browser form) → Add to Listen adds straight away.
import { chromium } from "playwright";
import { existsSync } from "node:fs";
const URL = process.argv[2] || "http://localhost:4174/";
async function launch() {
  const args = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
  try { return await chromium.launch({ ...args, channel: "chrome" }); } catch { /* not here */ }
  try { return await chromium.launch(args); } catch { /* not here */ }
  const sandbox = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(sandbox)) return chromium.launch({ ...args, executablePath: sandbox });
  throw new Error("No Chromium found");
}
const results = [];
const check = (name, cond, extra = "") => results.push(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`);

const A1 = "https://www.economist.com/leaders/2026/12/04/the-tariff-trap";
const EMAIL = `<html><body>
  <p><a href="https://click.e.economist.com/?qs=view">View in browser</a></p>
  <h2><a href="${A1}">America is walking into a tariff trap</a></h2>
  <p>Some summary text. <a href="${A1}">Read more</a></p>
  <h2><a href="https://click.e.economist.com/?qs=2">Why the dollar still rules the world economy</a></h2>
  <p><a href="https://apps.apple.com/app/the-economist/id1">Get the app</a> · <a href="https://www.economist.com/unsubscribe?u=1">Unsubscribe</a></p>
</body></html>`;

const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(() => { window.open = (u) => { (window.__opened ||= []).push(String(u)); return null; }; });
await page.route(/\/app\.js(\?.*)?$/, async (route) => {
  const res = await route.fetch();
  const body = await res.text();
  await route.fulfill({ response: res, body: body + `
;window.__ma = { mountMailMessageBody,
  backToEmail: async (url) => {
    // Mail as it is with an email open (no Gmail here): the reader's close must come back to it.
    mailPageInitialized = true; mailGmailConnected = true;
    // A connected Gmail (the route below answers it), so a re-entry would reload the inbox as it does on the phone.
    mailStatusPromise = Promise.resolve({ connected: true, email: "qa@example.com" });
    try { localStorage.setItem(MESSAGE_TAB_KEY, "mail"); } catch {}
    hideAllPages(); activeAppArea = "mail"; elements.mailMainPage.hidden = false; applyMessageTab();
    elements.mailList.innerHTML = '<div class="mail-row" id="qaInboxRow">inbox row</div>';
    elements.mailThread.innerHTML = '<div id="qaOpenEmail">the open email</div>'; elements.mailThread.hidden = false; mailOpenThreadId = "qa-thread";
    openMailArticle({ url, title: "America is walking into a tariff trap" });
    const inReader = activeAppArea === "news" && openArticleId != null;
    closeArticleReader();
    await new Promise((r) => setTimeout(r, 1200));
    return { inReader, area: activeAppArea, mailShown: !elements.mailMainPage.hidden, emailShown: !elements.mailThread.hidden && !!document.getElementById("qaOpenEmail"),
      thread: mailOpenThreadId, listKept: !!document.getElementById("qaInboxRow") };
  }, dupes: () => ({ settle: settleSavedDuplicates, state, queue: () => getAllListenList().filter((i) => i.type === "article"), add: addMailArticleToListen, ask: addMailArticleAsking, read: markArticleRead, setOpen: (id) => { openArticleId = id; } }), saved: () => (state.savedArticles || []).map((a) => ({ id: a.id, url: a.url, title: a.title })), openId: () => openArticleId,
  markRead: (url, iso) => { const id = mailArticleId(url); state.readArticleIds = [...(state.readArticleIds || []), id]; state.articleReadDates = { ...(state.articleReadDates || {}), [id]: iso }; return id; } };
` });
});
await page.route("**/.netlify/functions/gmail**", (route) => route.fulfill({ status: 200, contentType: "application/json",
  body: JSON.stringify({ connected: true, labels: [], threads: [], suggestions: [], snoozes: [] }) }));
await page.route("**/.netlify/functions/fetch-article", (route) => route.fulfill({ status: 200, contentType: "application/json",
  body: JSON.stringify({ title: "America is walking into a tariff trap", text:
    '<figure class="article-photo"><img src="https://img.qa-liv.test/lead.png" alt="Lead"></figure>' +
    "<p>" + "Real article text that is long enough to read. ".repeat(40) + "</p>" +
    '<figure class="article-photo"><img src="https://img.qa-liv.test/missing.png" alt=""></figure>' }) }));
// The article's photos (2026-12-13): one that loads, one that doesn't.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
await page.route("https://img.qa-liv.test/**", (route) => route.request().url().endsWith("/lead.png")
  ? route.fulfill({ status: 200, contentType: "image/png", body: PNG }) : route.fulfill({ status: 404, body: "" }));

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.querySelector("#lockDevSignInBtn")?.offsetParent != null), null, { timeout: 60000 });
if (await page.isVisible("#lockDevSignInBtn")) await page.tap("#lockDevSignInBtn");
await page.waitForFunction(() => document.body.classList.contains("app-authed"));
await page.waitForTimeout(500);
check("hook installed", await page.evaluate(() => !!window.__ma));
const before = await page.evaluate(() => window.__ma.saved().length);

await page.evaluate((html) => {
  const host = document.createElement("div");
  host.id = "qaMailMsg";
  host.style.cssText = "position:fixed;inset:0;z-index:5;background:#fff;overflow:auto";
  document.body.appendChild(host);
  window.__ma.mountMailMessageBody(host, { id: "m1", from: "The Economist <newsletters@e.economist.com>", body: html, attachments: [] });
}, EMAIL);
await page.waitForSelector("#qaMailMsg .mail-articles-btn", { timeout: 5000 }).catch(() => {});
const label = await page.evaluate(() => document.querySelector("#qaMailMsg .mail-articles-btn")?.textContent || "");
check("the email shows an articles button counting 2 articles", label.trim() === "2 articles", label);

// Tap a non-article link: left alone (the browser / a new window takes it).
const frame = () => page.evaluate(() => document.querySelector("#qaMailMsg iframe")?.contentDocument);
await page.evaluate(() => {
  const doc = document.querySelector("#qaMailMsg iframe").contentDocument;
  const a = [...doc.querySelectorAll("a")].find((x) => x.textContent === "Get the app");
  const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
  a.dispatchEvent(ev);
  window.__appLinkPrevented = ev.defaultPrevented;
});
check("a non-article link isn't taken over", await page.evaluate(() => window.__appLinkPrevented === false));

// Tap the headline link: Liv's reader opens it, unsaved, with + Add to Listen.
await page.evaluate((href) => {
  const doc = document.querySelector("#qaMailMsg iframe").contentDocument;
  const a = [...doc.querySelectorAll("a")].find((x) => x.getAttribute("href") === href);
  const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
  a.dispatchEvent(ev);
  window.__articlePrevented = ev.defaultPrevented;
}, A1);
await page.evaluate(() => document.getElementById("qaMailMsg").style.display = "none");
await page.waitForTimeout(800);
const reader = await page.evaluate(() => ({
  prevented: window.__articlePrevented, opened: (window.__opened || []).length,
  panel: !document.getElementById("articleReaderPanel")?.hidden,
  title: document.getElementById("articleReaderTitle")?.textContent || "",
  add: !document.getElementById("articleAddToListenBtn")?.hidden,
  text: (document.getElementById("articleReaderText")?.textContent || "").length,
  photos: [...document.querySelectorAll("#articleReaderText img")].map((i) => ({ src: i.getAttribute("src"), lazy: i.loading, ref: i.referrerPolicy, w: Math.round(i.getBoundingClientRect().width), ok: i.complete && i.naturalWidth > 0 })),
  words: document.querySelectorAll("#articleReaderText .tts-word").length,
  barFits: [...document.querySelectorAll("#articleReaderPanel .article-reader-topbar button")].every((b) => b.getBoundingClientRect().right <= window.innerWidth)
}));
check("the reader's toolbar fits a 360px phone with the button showing", reader.barFits);
check("a tap on an article link opens Liv's reader, not a window", reader.prevented && reader.opened === 0 && reader.panel, JSON.stringify(reader));
check("the reader shows the article and + Add to Listen", /tariff trap/i.test(reader.title) && reader.add && reader.text > 200, JSON.stringify(reader));
check("the article's photo shows, full width, lazy, no referrer", reader.photos.length >= 1 && reader.photos[0].src.endsWith("/lead.png") && reader.photos[0].lazy === "lazy" && reader.photos[0].ref === "no-referrer" && reader.photos[0].ok && reader.photos[0].w > 250, JSON.stringify(reader.photos));
check("photos add no spoken words", reader.words === 9 * 40, JSON.stringify({ words: reader.words }));
await page.evaluate(() => document.querySelector("#articleReaderText figure:last-of-type")?.scrollIntoView());
await page.waitForTimeout(800);
const leftPhotos = await page.evaluate(() => [...document.querySelectorAll("#articleReaderText img")].map((i) => i.getAttribute("src")));
check("a photo that won't load is removed", leftPhotos.length === 1 && leftPhotos[0].endsWith("/lead.png"), JSON.stringify(leftPhotos));
check("opening doesn't save it", (await page.evaluate(() => window.__ma.saved().length)) === before);
if (process.env.QA_SHOT_DIR) await page.screenshot({ path: `${process.env.QA_SHOT_DIR}/mail-article-reader.png` });

await page.evaluate(() => document.getElementById("articleAddToListenBtn").click());
await page.waitForTimeout(300);
const afterAdd = await page.evaluate((u) => ({ saved: window.__ma.saved().some((a) => a.url === u), btn: !document.getElementById("articleAddToListenBtn").hidden }), A1);
check("Add to Listen saves it and the button goes", afterAdd.saved && !afterAdd.btn, JSON.stringify(afterAdd));

// The Articles sheet.
await page.evaluate(() => { document.getElementById("qaMailMsg").style.display = ""; document.querySelector("#qaMailMsg .mail-articles-btn").click(); });
await page.waitForTimeout(300);
const sheet = await page.evaluate(() => {
  const d = document.getElementById("mailArticlesDialog");
  const r = d?.getBoundingClientRect();
  return { open: !!d?.open, rows: [...(d?.querySelectorAll(".mail-articles-row") || [])].map((r) => r.querySelector(".mail-articles-title").textContent + "|" + r.querySelector(".mail-articles-add").textContent.trim()),
    fits: !!r && r.width <= window.innerWidth && r.left >= 0 };
});
check("the sheet lists both, the saved one ticked", sheet.open && sheet.rows.length === 2 && sheet.rows[0].endsWith("|✓") && sheet.rows[1].endsWith("|+"), JSON.stringify(sheet.rows));
check("the sheet fits a 360px phone", sheet.fits);
if (process.env.QA_SHOT_DIR) await page.screenshot({ path: `${process.env.QA_SHOT_DIR}/mail-articles-sheet.png` });
await page.evaluate(() => document.querySelector('#mailArticlesDialog [data-mail-article-add="1"]').click());
await page.waitForTimeout(300);
const after2 = await page.evaluate(() => ({ n: window.__ma.saved().filter((a) => /economist/.test(a.url)).length, tick: document.querySelector('#mailArticlesDialog [data-mail-article-add="1"]')?.textContent.trim() }));
check("+ adds the second to Listen and ticks it", after2.n === 2 && after2.tick === "✓", JSON.stringify(after2));
// Right-click a third, unsaved article link → the menu → Add to Listen, without opening it.
await page.evaluate(() => { document.getElementById("mailArticlesDialog")?.close(); });
const A3 = "https://www.economist.com/finance-and-economics/2026/12/04/a-third-story-about-banks";
await page.evaluate((href) => {
  const doc = document.querySelector("#qaMailMsg iframe").contentDocument;
  const a = doc.createElement("a"); a.href = href; a.textContent = "A third story about the banks and their loans";
  doc.body.appendChild(a);
}, A3);
await page.evaluate((m) => window.__ma.mountMailMessageBody(document.getElementById("qaMailMsg"), m), { id: "m1", from: "The Economist <newsletters@e.economist.com>", body: EMAIL.replace("</body>", `<a href="${A3}">A third story about the banks and their loans</a></body>`), attachments: [] });
await page.waitForTimeout(800);
await page.evaluate((href) => {
  const frames = document.querySelectorAll("#qaMailMsg iframe");
  const doc = frames[frames.length - 1].contentDocument;
  const a = [...doc.querySelectorAll("a")].find((x) => x.getAttribute("href") === href);
  a.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
}, A3);
await page.waitForTimeout(200);
const menuItems = await page.evaluate(() => [...document.querySelectorAll("#mailArticleMenu button")].map((b) => b.textContent.trim()));
check("right-click on an article link shows Save to News · Add to Listen · Open in Liv · Open in browser", menuItems.join("|") === "Save to News|Add to Listen|Open in Liv|Open in browser", menuItems.join("|"));
await page.evaluate(() => document.querySelector('#mailArticleMenu [data-mail-article-act="listen"]').click());
await page.waitForTimeout(300);
const r3 = await page.evaluate((u) => ({ saved: window.__ma.saved().some((a) => a.url === u), menu: !!document.getElementById("mailArticleMenu"), readerOpenId: window.__ma.openId() }), A3);
check("Add to Listen from the menu saves it without opening it", r3.saved && !r3.menu, JSON.stringify(r3));
await page.waitForTimeout(600);
const toast3 = await page.evaluate(() => document.getElementById("mailToast")?.textContent || "");
check("an article never read gets the plain toast, no question", toast3 === "Added to Listen", toast3);

// One copy per article (owner, 2026-12-21): the same story from two newsletters.
const D = "https://www.economist.com/united-states/2026/12/15/seized-tankers-are-costly";
const dup = await page.evaluate(async (u) => {
  const d = window.__ma.dupes();
  const mine = () => d.state.savedArticles.filter((a) => (a.url || "").startsWith(u)).map((a) => a.id);
  const rows = () => d.queue().filter((a) => (a.url || "").startsWith(u)).map((a) => a.id);
  const out = {};
  out.first = !!d.add({ url: `${u}?etear=nl_today_2&utm_campaign=a`, title: "Seized tankers are absurdly costly" });
  out.second = d.add({ url: `${u}?etear=nl_candb_6&utm_campaign=b`, title: "Seized tankers are absurdly costly" });
  out.savedOnce = mine().length;
  const keep = mine()[0];
  // Copies already saved by an older build.
  const copy = (id, extra = {}) => d.state.savedArticles.unshift({ id, url: `${u}?etear=nl_x_9`, title: "copy", publication: "economist", savedAt: new Date(Date.now() + 60000).toISOString(), text: "<p>x</p>", ...extra });
  copy("dup-1", { narrationUrl: "https://www.economist.com/a.mp3" });
  out.queueOneRow = rows().join() === keep;
  out.settled = d.settle(); out.left = mine().join() === keep;
  out.narrationKept = d.state.savedArticles.find((a) => a.id === keep).narrationUrl === "https://www.economist.com/a.mp3";
  out.tombstone = JSON.stringify(d.state.tombstones || {}).includes("dup-1");
  // One open in the reader stays; finishing either marks both.
  copy("dup-2"); d.setOpen("dup-2"); out.inUseKept = d.settle() === 0 && mine().length === 2; d.setOpen(null);
  d.read("dup-2"); out.readBoth = mine().length === 0 && rows().length === 0;
  return out;
}, D);
check("a story from a second newsletter isn't added again", dup.first && dup.second === false && dup.savedOnce === 1, JSON.stringify(dup));
check("copies already saved: one queue row, then tidied to the oldest, keeping the narration", dup.queueOneRow && dup.settled === 1 && dup.left && dup.narrationKept && dup.tombstone, JSON.stringify(dup));
check("a copy in use is left alone, and finishing it finishes both", dup.inUseKept && dup.readBoth, JSON.stringify(dup));
// A click-tracker that turns out to be a saved story, once followed.
await page.route("**/.netlify/functions/fetch-article", (route) => !/qs=zzz/.test(route.request().postData() || "") ? route.fallback() : route.fulfill({ status: 200, contentType: "application/json",
  body: JSON.stringify({ title: "Tracked", finalUrl: "https://www.economist.com/leaders/2026/12/15/tracked-story?etear=b", text: "<p>" + "Tracked text for reading. ".repeat(60) + "</p>" }) }));
const tracked = await page.evaluate(async () => {
  const d = window.__ma.dupes();
  d.add({ url: "https://www.economist.com/leaders/2026/12/15/tracked-story?etear=a", title: "Tracked" });
  const id = d.add({ url: "https://click.e.economist.com/u/?qs=zzz", title: "Tracked story from a tracker link" });
  const other = d.add({ url: "https://www.economist.com/leaders/2026/12/15/another-story-here", title: "Another" });
  await new Promise((r) => setTimeout(r, 1500));
  return { added: !!id, left: d.state.savedArticles.filter((a) => /tracked-story|qs=zzz/.test(a.url)).length, otherKept: d.state.savedArticles.some((a) => a.id === other) };
});
check("a tracker that leads to a saved story is tidied once followed", tracked.added && tracked.left === 1 && tracked.otherKept, JSON.stringify(tracked));

// Already read (owner, 2026-12-13): a link read three days ago → asked first (2026-12-30), naming the day.
const A4 = "https://www.economist.com/united-states/2026/12/04/a-fourth-story-already-read";
const readIso = new Date(Date.now() - 3 * 86400000).toISOString();
const oldId = await page.evaluate(([u, iso]) => window.__ma.markRead(u, iso), [A4, readIso]);
await page.evaluate((m) => window.__ma.mountMailMessageBody(document.getElementById("qaMailMsg"), m), { id: "m2", from: "The Economist <newsletters@e.economist.com>", body: EMAIL.replace("</body>", `<a href="${A4}">A fourth story that was already read</a></body>`), attachments: [] });
await page.waitForTimeout(800);
await page.evaluate((href) => {
  const frames = document.querySelectorAll("#qaMailMsg iframe");
  const doc = frames[frames.length - 1].contentDocument;
  const a = [...doc.querySelectorAll("a")].find((x) => x.getAttribute("href") === href);
  a.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
}, A4);
await page.waitForTimeout(200);
await page.evaluate(() => document.querySelector('#mailArticleMenu [data-mail-article-act="listen"]').click());
await page.waitForTimeout(800);
const toastFit = await page.evaluate(() => { const r = document.getElementById("mailToast")?.getBoundingClientRect(); return r ? { left: Math.round(r.left), right: Math.round(r.right), vw: innerWidth } : null; });
check("the already-read toast fits a 360px phone", !!toastFit && toastFit.left >= 0 && toastFit.right <= toastFit.vw, JSON.stringify(toastFit));
const toastNow = () => page.evaluate(() => { const t = document.getElementById("mailToast"); return { text: t?.querySelector("span")?.textContent || "", btn: t?.querySelector(".mail-toast-undo")?.textContent || "" }; });
const savedAt = (u) => page.evaluate((x) => window.__ma.saved().filter((a) => a.url.startsWith(x)).map((a) => a.id), u);
const answer = async () => {
  const there = await page.waitForSelector("#mailToast .mail-toast-undo", { timeout: 5000 }).catch(() => null);
  if (!there) { console.log(results.slice(-4).join("\n"), "\nno question up:", JSON.stringify(await toastNow())); }
  await page.evaluate(() => document.querySelector("#mailToast .mail-toast-undo")?.click());
  await page.waitForTimeout(200);
};
const r4 = { ...(await toastNow()), saved: await savedAt(A4) };
const readLabel = new Date(readIso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
check("a read article isn't added: it asks, with the day it was read", r4.text.startsWith("You read “") && r4.text.endsWith(`on ${readLabel}`) && r4.btn === "Add again" && r4.saved.length === 0, JSON.stringify(r4));
await answer();
const again = await savedAt(A4);
check("Add again adds it, under its own id so the old read mark doesn't hide it", again.length === 1 && again[0].startsWith(`${oldId}-r`) && (await toastNow()).text === "Added to Listen", JSON.stringify(again));

// Already in the queue, reached through a click-tracker (owner, 2026-12-30: it said "Added to Listen").
await page.waitForTimeout(400);
await page.evaluate(() => window.__ma.dupes().ask({ url: "https://click.e.economist.com/u/?qs=zzz&n=2", title: "Tracked story from a tracker link" }));
const t1 = { ...(await toastNow()), n: (await savedAt("https://www.economist.com/leaders/2026/12/15/tracked-story")).length };
check("a tracker to a queued article never says Added: it says it's already in Listen", t1.text.startsWith("Already in Listen: “") && t1.btn === "Move to end" && t1.n === 1, JSON.stringify(t1));
if (process.env.QA_SHOT_DIR) { await page.evaluate(() => { document.getElementById("qaMailMsg").style.display = ""; }); await page.screenshot({ path: `${process.env.QA_SHOT_DIR}/mail-article-ask.png` }); }
// A second question waits for the first; a plain add doesn't cover it.
await page.evaluate(() => window.__ma.dupes().ask({ url: "https://www.economist.com/leaders/2026/12/15/another-story-here", title: "Another" }));
await page.evaluate(() => window.__ma.dupes().ask({ url: "https://www.economist.com/leaders/2026/12/16/a-brand-new-story", title: "New" }));
const t2 = await toastNow();
check("an unanswered question stays up while others are added", t2.text === t1.text && (await savedAt("https://www.economist.com/leaders/2026/12/16/a-brand-new-story")).length === 1, JSON.stringify(t2));
await answer();
const moved = await page.evaluate(() => { const q = window.__ma.dupes().queue().map((a) => a.url); return { last: q[q.length - 1], n: q.filter((u) => /tracked-story/.test(u)).length }; });
check("Move to end puts the one copy last", /tracked-story/.test(moved.last) && moved.n === 1 && (await toastNow()).text === "Moved to the end of your queue", JSON.stringify(moved));
await page.waitForTimeout(1700);
const t3 = await toastNow();
check("then the next question shows", t3.text === "Already in Listen: “Another”" || /^Already in Listen: /.test(t3.text) && t3.btn === "Move to end", JSON.stringify(t3));
await answer();
// Finished, then met again through another newsletter's tracker.
const read = await page.evaluate(async () => {
  const d = window.__ma.dupes(), s = "https://www.economist.com/leaders/2026/12/15/tracked-story";
  const mine = () => d.state.savedArticles.filter((a) => a.url.startsWith(s) || /qs=zzz/.test(a.url)).map((a) => a.id);
  d.read(mine()[0]);
  await d.ask({ url: "https://click.e.economist.com/u/?qs=zzz&n=3", title: "Tracked story from a tracker link" });
  return mine().length;
});
const t4 = await toastNow();
check("a tracker to an article already heard asks first, and isn't left in the queue", read === 0 && /^You read “.*” today$/.test(t4.text) && t4.btn === "Add again", JSON.stringify({ read, t4 }));
await answer();
const re = await page.evaluate(() => { const d = window.__ma.dupes(); const a = d.state.savedArticles.filter((x) => /tracked-story/.test(x.url)); return { n: a.length, dead: (d.state.tombstones?.savedArticles || []).includes(a[0]?.id), queued: d.queue().some((x) => /tracked-story/.test(x.url)) }; });
check("Add again puts it back in the queue under an id with no deletion record", re.n === 1 && !re.dead && re.queued, JSON.stringify(re));
check("no page errors", errors.length === 0, errors.join(" | "));

// Closing the reader returns to the email it was opened from, not the inbox (owner, 2026-12-20).
const back = await page.evaluate((u) => window.__ma.backToEmail(u), A1);
check("closing an email's article returns to that email, not the inbox", back.inReader && back.area === "mail" && back.mailShown && back.emailShown && back.thread === "qa-thread" && back.listKept, JSON.stringify(back));

await browser.close();
console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(failed ? `\n✘ ${failed} failed` : `\n✔ all ${results.length} passed`);
process.exit(failed ? 1 : 0);
