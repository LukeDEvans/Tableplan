// QA for the hidden paper sign-in's page script (news-auto-signin.js pageStep), in real
// headless Chrome against stand-in sign-in pages served at the papers' own addresses.
// Runs the step loop the way PaperSignInJob (ArticleReaderPlugin.swift) does: run the
// script with { creds, cfg, progress }, count what it did, run it again after the page
// settles. No network: every request is answered by page.route.
//
//   node scripts/qa-paper-signin.mjs          (the source module)
//   node scripts/qa-paper-signin.mjs --dist   (the script as built by `vite build`, minified)
//
// What it can't show: the real papers' pages, the Keychain, or WKWebView itself — those
// are checked on the phone.
import { chromium } from "playwright";
import { readFileSync, readdirSync } from "node:fs";
import { AUTO_SIGNIN_PAGE_SOURCE as SOURCE_FROM_MODULE, autoSignInConfig } from "../news-auto-signin.js";

// --dist: rebuild the script text from the built bundle's two minified functions, the
// way the app's own module does at load, so minification can't break it unseen.
function sourceFromDist() {
  const dir = new URL("../dist/assets/", import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const js = readFileSync(new URL(f, dir), "utf8");
    const m = js.match(/"return \("\+(\w+)\.toString\(\)\+"\)\(creds, cfg, progress, "\+(\w+)\.toString\(\)\+"\);"/);
    if (!m) continue;
    const fnText = (name) => {
      const start = js.indexOf(`function ${name}(`);
      if (start < 0) throw new Error(`${name} not found in ${f}`);
      let depth = 0;
      for (let i = js.indexOf("{", start); i < js.length; i++) {
        if (js[i] === "{") depth++;
        else if (js[i] === "}" && --depth === 0) return js.slice(start, i + 1);
      }
      throw new Error(`${name} not closed`);
    };
    return "return (" + fnText(m[1]) + ")(creds, cfg, progress, " + fnText(m[2]) + ");";
  }
  throw new Error("The built sign-in script wasn't found: run vite build first.");
}
const AUTO_SIGNIN_PAGE_SOURCE = process.argv.includes("--dist") ? sourceFromDist() : SOURCE_FROM_MODULE;

// A React-like form: the button reads the values the page saw through input events,
// not the DOM's value, so a fill that skips the events fails here as it would there.
const twoStep = (after) => `<!doctype html><meta name=viewport content="width=device-width">
<body><form id=f>
 <label>Email address <input id=e type=email name=email autocomplete=username></label>
 <button type=submit>Continue</button></form>
<script>
let seen = { email: "", password: "" };
document.addEventListener("input", (ev) => { seen[ev.target.name] = ev.target.value; });
document.getElementById("f").addEventListener("submit", (ev) => {
  ev.preventDefault();
  if (!seen.email) return;
  if (!document.getElementById("p")) {
    ev.target.innerHTML = '<input type=email name=email value="' + seen.email + '" readonly><input id=p type=password name=password autocomplete=current-password><button type=submit>Log in</button>';
    return;
  }
  ${after}
});
</script>`;

const PAGES = {
  ok: twoStep(`if (seen.password === "right") { document.cookie = "NYT-S=abc; path=/"; location.href = "https://www.nytimes.com/"; }
    else { const d = document.createElement("div"); d.setAttribute("role", "alert"); d.textContent = "Incorrect email or password."; document.body.append(d); }`),
  code: twoStep(`document.body.innerHTML = '<p>Enter the code we sent</p><input autocomplete="one-time-code" name="otp">';`),
  captcha: `<!doctype html><body><iframe src="https://geo.captcha-delivery.com/captcha/?x=1" width=300 height=300></iframe><input type=password></body>`,
  home: `<!doctype html><body><header><a href="https://myaccount.nytimes.com/auth/login">Log In</a></header><main>News</main>
    <form id=n><label>Get our newsletter <input type=email name=email></label><button type=submit>Sign up</button></form>
    <script>document.getElementById("n").addEventListener("submit", (e) => { e.preventDefault(); document.title = "SUBSCRIBED"; });</script></body>`,
};

async function runLoop(page, creds, cfg, { maxSteps = 12 } = {}) {
  const progress = { emailSent: 0, passwordSent: 0, linkClicks: 0 };
  const log = [];
  for (let i = 0; i < maxSteps; i++) {
    await page.waitForLoadState("load").catch(() => {});
    let out;
    try {
      out = JSON.parse(await page.evaluate(({ src, creds, cfg, progress }) => {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        return new AsyncFunction("creds", "cfg", "progress", src)(creds, cfg, progress);
      }, { src: AUTO_SIGNIN_PAGE_SOURCE, creds, cfg, progress }));
    } catch { await page.waitForTimeout(300); continue; } // navigating
    log.push(out.action + (out.why ? `:${out.why}` : ""));
    if (out.action === "email") progress.emailSent++;
    else if (out.action === "password") progress.passwordSent++;
    else if (out.action === "link") progress.linkClicks++;
    else return { result: out.action, why: out.why, url: out.url, log };
    await page.waitForTimeout(400);
  }
  return { result: "timeout", log };
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const failures = [];
async function scenario(name, { start, route, creds = { email: "alex@example.com", password: "right" } }, expectFn) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.route("**/*", (r) => {
    const body = route(new URL(r.request().url()));
    return body == null ? r.fulfill({ status: 204, body: "" }) : r.fulfill({ status: 200, contentType: "text/html", body });
  });
  await page.goto(start);
  const c = autoSignInConfig("nyt");
  const cfg = { hosts: c.hosts, loginPattern: c.loginPattern, loginFlags: c.loginFlags };
  const res = await runLoop(page, creds, cfg);
  const cookies = (await ctx.cookies()).map((c) => c.name);
  try { expectFn(res, cookies); console.log(`✓ ${name}  [${res.log.join(" → ")}]`); }
  catch (e) { failures.push(name); console.log(`✗ ${name}: ${e.message}  [${res.log.join(" → ")}]`); }
  await ctx.close();
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); };
const nytRoute = (page) => (u) => (u.hostname === "myaccount.nytimes.com" ? PAGES[page] : u.hostname === "www.nytimes.com" ? "<!doctype html><body>Signed in</body>" : null);

await scenario("two-step sign-in, React-style form", { start: "https://myaccount.nytimes.com/auth/login", route: nytRoute("ok") }, (r, cookies) => {
  must(r.log.slice(0, 2).join(",") === "email,password", "should type the email, then the password");
  must(r.result === "idle" || r.result === "after", `ended ${r.result}`);
  must(cookies.includes("NYT-S"), "session cookie not set: the page never saw the typed values");
});
await scenario("wrong password", { start: "https://myaccount.nytimes.com/auth/login", route: nytRoute("ok"), creds: { email: "alex@example.com", password: "nope" } }, (r) => {
  must(r.result === "rejected", `ended ${r.result}`);
});
await scenario("code asked for → a person", { start: "https://myaccount.nytimes.com/auth/login", route: nytRoute("code") }, (r) => {
  must(r.result === "person" && r.why === "code", `ended ${r.result}:${r.why}`);
});
await scenario("bot check → a person, nothing typed", { start: "https://myaccount.nytimes.com/auth/login", route: nytRoute("captcha") }, (r) => {
  must(r.result === "person" && r.why === "check" && r.log.length === 1, `ended ${r.result}:${r.why}`);
});
await scenario("home page: taps Log In, then signs in", { start: "https://www.nytimes.com/", route: (u) => (u.hostname === "www.nytimes.com" && u.pathname === "/" && !u.search ? PAGES.home : nytRoute("ok")(u)) }, (r, cookies) => {
  must(r.log[0] === "link", "should tap the page's Log In, not the newsletter box");
  must(cookies.includes("NYT-S"), "not signed in");
});
await scenario("signed-in home page with a newsletter box: nothing typed", { start: "https://www.nytimes.com/", route: (u) => (u.hostname === "www.nytimes.com" ? PAGES.home.replace(/<header>.*?<\/header>/, "<header>My account</header>") : null) }, (r) => {
  must(r.result === "idle" && r.log.length === 1, `ended ${r.result} after ${r.log.join(",")}`);
});
await scenario("another site's sign-in page → a person, nothing typed", { start: "https://accounts.google.com/signin", route: () => PAGES.ok }, (r) => {
  must(r.result === "person" && r.why === "other-site", `ended ${r.result}:${r.why}`);
});

await browser.close();
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1); }
console.log("\nAll paper sign-in page checks passed.");
