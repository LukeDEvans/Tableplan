// news-auto-signin.js — sign in to a newspaper with email and password, and keep it
// signed in (PAPER_AUTO_SIGNIN_DESIGN.md, the owner 2026-12-15).
//
// Google and Apple sign-in refuse the app's embedded web view, so Liv asks for the
// paper's email and password and signs in by itself in a hidden web view on the phone
// (ArticleReader plugin → autoSignIn). Only when the site wants a person (a code, a
// "verify you're human" check, a page Liv doesn't recognise) does the paper's page
// slide up, already filled in.
//
// Decisions (owner, 2026-12-15):
//   1. Silent re-sign-in: the plugin keeps a copy of each login in the phone's Keychain
//      (this device only, readable after first unlock, no Face ID), used only to sign
//      back in to that paper. A password reused on other sites is flagged when saving.
//   2. A site that needs a person during a sign-in the owner started: the page slides up at
//      once. A background re-sign-in can't show a page, so the paper gets a red ! in
//      Sync Settings and News's own "sign-in expired" banner.
//   3. The login is saved to the Personal Safe's Passwords.
//
// The password never goes to Liv's server. A silent re-sign-in reads the Keychain copy
// on the native side, so the password doesn't even cross into the web view then.
//
// Pure parts (paperLoginGroup, autoSignInConfig, decideSignInStep, attemptDue,
// readAutoState) are unit-tested; createPaperAutoSignIn talks to the plugin, the Safe
// and the sign-in check, all injected.

const DAY_MS = 86_400_000;
// A silent re-sign-in is tried at most once a day per paper, so a recipe that a
// redesign broke can't hammer a site or lock the account.
export const AUTO_RESIGN_EVERY_MS = DAY_MS;

// Which login signs in to which paper. One Dow Jones account covers WSJ, Barron's and
// MarketWatch (each site keeps its own session); one NYT account covers The Athletic
// and Cooking too. `site` is the address saved in Passwords.
// `sites`: every address the one login belongs to (AutoFill later fills it on each).
export const PAPER_LOGIN_GROUPS = Object.freeze({
  nyt: { group: "nyt", name: "The New York Times", site: "https://www.nytimes.com", sites: ["https://www.nytimes.com"] },
  economist: { group: "economist", name: "The Economist", site: "https://www.economist.com", sites: ["https://www.economist.com"] },
  startribune: { group: "startribune", name: "Star Tribune", site: "https://www.startribune.com", sites: ["https://www.startribune.com"] },
  dowjones: {
    group: "dowjones", name: "Dow Jones (WSJ, Barron's, MarketWatch)", site: "https://www.wsj.com",
    sites: ["https://www.wsj.com", "https://www.barrons.com", "https://www.marketwatch.com", "https://sso.accounts.dowjones.com"],
  },
});
const PAPER_GROUP = { nyt: "nyt", economist: "economist", startribune: "startribune", wsj: "dowjones", barrons: "dowjones", marketwatch: "dowjones" };

export function paperLoginGroup(paperKey) {
  const g = PAPER_GROUP[paperKey];
  return g ? PAPER_LOGIN_GROUPS[g] : null;
}
export function papersInGroup(group) {
  return Object.keys(PAPER_GROUP).filter((k) => PAPER_GROUP[k] === group);
}

// Per paper: where the sign-in starts, the hosts Liv may type into (never any other
// site, and never a frame — the plugin runs the step in the main frame only), and the
// session cookies that prove it worked when they're known (news-device-signin.js).
// Where the exact sign-in address isn't confirmed, it starts at the home page and taps
// the page's own "Sign in" link.
const RECIPES = {
  nyt: { loginUrl: "https://myaccount.nytimes.com/auth/login", hosts: ["nytimes.com"], cookies: ["NYT-S"] },
  economist: { loginUrl: "https://myaccount.economist.com/s/login", hosts: ["economist.com"], cookies: ["blaize_session"] },
  startribune: { loginUrl: "https://www.startribune.com/", hosts: ["startribune.com"], cookies: [] },
  wsj: { loginUrl: "https://www.wsj.com/", hosts: ["wsj.com", "dowjones.com"], cookies: [] },
  barrons: { loginUrl: "https://www.barrons.com/", hosts: ["barrons.com", "dowjones.com"], cookies: [] },
  marketwatch: { loginUrl: "https://www.marketwatch.com/", hosts: ["marketwatch.com", "dowjones.com"], cookies: [] },
};
const COOKIE_DOMAIN = { nyt: "nytimes.com", economist: "economist.com", startribune: "startribune.com", wsj: "wsj.com", barrons: "barrons.com", marketwatch: "marketwatch.com" };
// A URL that is still a sign-in page (same idea as news-device-signin.js's).
export const LOGIN_PAGE_RE = /\/(?:login|signin|sign-in|auth\/login|s\/login)(?:[/?#]|$)|^https?:\/\/(?:myaccount|sso\.accounts|accounts)\./i;

// What the plugin's autoSignIn gets for a paper (no secrets in here).
export function autoSignInConfig(paperKey) {
  const r = RECIPES[paperKey];
  const g = paperLoginGroup(paperKey);
  if (!r || !g) return null;
  return {
    paper: paperKey, group: g.group, loginUrl: r.loginUrl, hosts: [...r.hosts],
    cookieDomain: COOKIE_DOMAIN[paperKey], cookies: [...r.cookies],
    loginPattern: LOGIN_PAGE_RE.source, loginFlags: LOGIN_PAGE_RE.flags,
    maxSeconds: 40,
  };
}

// ── The step inside the paper's page ──
// Decides what to do from what the page shows (`snap`, gathered by pageStep below) and
// what has been done already (`progress`: emailSent, passwordSent, linkClicks).
// Returns { action, why }:
//   "email" | "password" | "link" — type / tap, then the plugin looks again;
//   "person" — the site needs the owner (code, check, another site, stuck);
//   "rejected" — the site said the email or password is wrong;
//   "after" — the password went in and no form is left (the plugin checks cookies);
//   "idle" — nothing to do yet (still loading, or already signed in).
export function decideSignInStep(snap, progress) {
  const p = progress || {};
  if (!snap || typeof snap !== "object") return { action: "idle", why: "no-page" };
  if (!snap.allowed) return { action: "person", why: "other-site" };
  if (snap.captcha) return { action: "person", why: "check" };
  if (snap.code) return { action: "person", why: "code" };
  if ((p.passwordSent || 0) > 0 && snap.error) return { action: "rejected", why: "wrong-login" };
  if (snap.password) {
    if ((p.passwordSent || 0) >= 2) return { action: "person", why: "stuck" };
    return { action: "password", why: "" };
  }
  if (snap.email) {
    if ((p.emailSent || 0) >= 2) return { action: "person", why: "stuck" };
    return { action: "email", why: "" };
  }
  if ((p.passwordSent || 0) > 0) return { action: "after", why: "" };
  if (snap.signInLink && (p.linkClicks || 0) < 2) return { action: "link", why: "" };
  return { action: "idle", why: "" };
}

// Runs INSIDE the paper's page, in an isolated script world, main frame only. `creds`
// and `cfg` arrive as call arguments (never pasted into the script's text). Gathers a
// snapshot, asks `decide`, does the one action, and returns a JSON string
// { action, why, url }. Self-contained: the plugin gets it as text.
export function pageStep(creds, cfg, progress, decide) {
  var host = String(location.hostname || "").toLowerCase();
  var allowed = (cfg.hosts || []).some(function (h) { return host === h || host.slice(-(h.length + 1)) === "." + h; });
  function visible(el) {
    if (!el || el.disabled) return false;
    var r = el.getClientRects();
    if (!r || !r.length) return false;
    var s = window.getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity || 1) > 0.05;
  }
  function text(el) { return String((el && (el.innerText || el.value || el.getAttribute("aria-label"))) || "").replace(/\s+/g, " ").trim(); }
  function attrs(el) { return [el.name, el.id, el.getAttribute("autocomplete"), el.getAttribute("placeholder"), el.getAttribute("aria-label")].join(" ").toLowerCase(); }
  // Only a sign-in page's email box: never a newsletter sign-up on a home page.
  var onLoginPage = true;
  try { onLoginPage = !cfg.loginPattern || new RegExp(cfg.loginPattern, cfg.loginFlags || "").test(String(location.href || "")); } catch (e) { onLoginPage = true; }
  var inputs = Array.prototype.slice.call(document.querySelectorAll("input")).filter(visible);
  var pw = inputs.find(function (i) { return i.type === "password" && !/new-password/.test(attrs(i)); }) || null;
  var code = inputs.find(function (i) {
    var a = attrs(i);
    return /one-time-code/.test(a) || ((/\b(otp|passcode|verification|code)\b/.test(a)) && i.type !== "password" && i.type !== "email");
  }) || null;
  var email = inputs.find(function (i) {
    if (i.type === "password" || i.type === "hidden" || i.type === "checkbox" || i.type === "radio" || i.type === "submit") return false;
    var a = attrs(i);
    if (!(i.type === "email" || /\b(e-?mail|username|user|login)\b/.test(a))) return false;
    return !!pw || onLoginPage || /\busername\b/.test(String(i.getAttribute("autocomplete") || ""));
  }) || null;
  var captcha = !!document.querySelector("iframe[src*='captcha'], iframe[src*='challenges.cloudflare'], iframe[src*='arkoselabs'], iframe[src*='funcaptcha'], iframe[src*='captcha-delivery'], iframe[src*='px-cloud'], #px-captcha")
    || /verify (that )?you('| a)re (a )?human|press (&|and) hold/i.test(String((document.body && document.body.innerText) || "").slice(0, 5000));
  var errorEls = Array.prototype.slice.call(document.querySelectorAll("[role=alert], [aria-live], [class*=error], [class*=Error]")).filter(visible);
  var error = errorEls.some(function (e) { return /incorrect|invalid|wrong|didn.t match|doesn.t match|not recognized|couldn.t find|try again/i.test(text(e)); });
  var SIGN_IN = /^(log ?in|sign ?in)$/i;
  var clickables = Array.prototype.slice.call(document.querySelectorAll("a, button, [role=button]")).filter(visible);
  var link = clickables.find(function (b) { return SIGN_IN.test(text(b)); }) || null;
  var snap = { allowed: allowed, password: !!pw, email: !!email && !(pw && email.value), code: !!code, captcha: captcha, error: error, signInLink: !!link };
  var step = decide(snap, progress);
  function setVal(el, v) {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  var GO = /^(continue|next|log ?in|sign ?in|submit)\b/i;
  function submit(el) {
    var form = el.form;
    var btn = form && (form.querySelector("button[type=submit], input[type=submit]") || Array.prototype.slice.call(form.querySelectorAll("button")).find(function (b) { return visible(b) && GO.test(text(b)); }));
    if (!btn) btn = clickables.find(function (b) { return GO.test(text(b)); }) || null;
    if (btn && visible(btn)) { btn.click(); return; }
    if (form && form.requestSubmit) { form.requestSubmit(); return; }
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }
  if (step.action === "password") {
    if (email && !email.value) setVal(email, creds.email || "");
    setVal(pw, creds.password || "");
    submit(pw);
  } else if (step.action === "email") {
    setVal(email, creds.email || "");
    submit(email);
  } else if (step.action === "link") {
    link.click();
  }
  // `link`: a Sign in link is still showing (so "nothing to do" isn't "signed in").
  return JSON.stringify({ action: step.action, why: step.why || "", url: String(location.href || ""), link: snap.signInLink });
}

// The script the plugin runs with callAsyncJavaScript (arguments: creds, cfg, progress).
export const AUTO_SIGNIN_PAGE_SOURCE = "return (" + pageStep.toString() + ")(creds, cfg, progress, " + decideSignInStep.toString() + ");";

// ── Per-account record on this phone (localStorage) ──
// { attempts: { paper: iso }, issues: { paper: why }, off: { paper: true } }
export function readAutoState(raw) {
  let v = null;
  try { v = JSON.parse(raw || "null"); } catch { v = null; }
  const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
  return { attempts: { ...obj(v?.attempts) }, issues: { ...obj(v?.issues) }, off: { ...obj(v?.off) } };
}
export function attemptDue(lastIso, nowMs = Date.now()) {
  const at = Date.parse(lastIso || "");
  return Number.isNaN(at) || nowMs - at >= AUTO_RESIGN_EVERY_MS;
}

// What Sync Settings says under a paper Liv couldn't sign back in to.
export const ISSUE_TEXT = Object.freeze({
  "wrong-login": "The saved password didn't work",
  code: "Needs a code from you",
  check: "Needs a quick check from you",
  "other-site": "Needs you to finish signing in",
  stuck: "Needs you to finish signing in",
  timeout: "Couldn't finish signing in",
  failed: "Couldn't finish signing in",
});
export const issueText = (why) => ISSUE_TEXT[why] || ISSUE_TEXT.failed;

const isIn = (s) => s === "signed-in" || s === "unverified";

// deps: {
//   plugin()            → the ArticleReader plugin (autoSignIn, hasPaperLogin, storePaperLogin, forgetPaperLogin) or null
//   account()           → the Liv account id ("" when signed out)
//   storage             → localStorage-like
//   markSignedIn(key)   → the "went through this paper's sign-in on this phone" mark
//   checkPapers(keys)   → { key: "signed-in" | "unverified" | "none" } found on the phone
//   report()            → tell News's server what the phone now finds (verifyNewsSignIns)
//   safe: { find(sites) → [{ username, password }], save({ sites, title, username, password }) → { saved, reusedOn } }
//   now()               → ms
// }
export function createPaperAutoSignIn(deps) {
  const now = deps.now || (() => Date.now());
  const key = () => `liv-paper-auto:${deps.account() || "-"}`;
  const load = () => { try { return readAutoState(deps.storage?.getItem(key())); } catch { return readAutoState(null); } };
  const keep = (st) => { try { deps.storage?.setItem(key(), JSON.stringify(st)); } catch { /* storage full or off */ } };
  const edit = (fn) => { const st = load(); fn(st); keep(st); };
  let running = null; // one sign-in at a time (silent ones queue behind a form's)

  const plugin = () => {
    const p = deps.plugin?.();
    return p && typeof p.autoSignIn === "function" ? p : null;
  };
  const available = () => !!plugin() && !!deps.account();

  async function hasLogin(paperKey) {
    const p = plugin(); const g = paperLoginGroup(paperKey);
    if (!p || !g || typeof p.hasPaperLogin !== "function") return false;
    try { return !!(await p.hasPaperLogin({ account: deps.account(), group: g.group }))?.has; } catch { return false; }
  }

  // One run of the native sign-in. creds null = the Keychain copy.
  async function run(paperKey, creds, interactive) {
    const p = plugin(); const cfg = autoSignInConfig(paperKey);
    if (!p || !cfg) return { status: "failed", why: "unavailable" };
    const args = { account: deps.account(), config: cfg, script: AUTO_SIGNIN_PAGE_SOURCE, interactive: !!interactive, title: paperLoginGroup(paperKey).name };
    if (creds) { args.email = creds.email; args.password = creds.password; }
    let res = null;
    try { res = await p.autoSignIn(args); } catch (e) { return { status: "failed", why: e?.code === "NO_LOGIN" ? "no-login" : "failed", error: e?.message || "" }; }
    return { status: String(res?.status || "failed"), why: String(res?.why || "") };
  }

  // Did it work? The plugin's answer, then the phone's own check where a paper can be
  // checked (news-device-signin.js). "handed-over" = the owner finished on the page.
  async function confirm(paperKey, status) {
    if (status === "signed-in" || status === "handed-over") deps.markSignedIn?.(paperKey);
    let found = null;
    try { found = (await deps.checkPapers([paperKey]))?.[paperKey] || null; } catch { found = null; }
    if (found) return isIn(found);
    return status === "signed-in";
  }

  function serial(fn) {
    const prev = running || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    running = next.finally(() => { if (running === next) running = null; });
    return next;
  }

  // From Sync Settings' form. Returns { ok, why, saved, reusedOn, also: [paper keys signed in too] }.
  function signInWithForm(paperKey, { email, password } = {}) {
    return serial(async () => {
      const e = String(email || "").trim(); const pw = String(password || "");
      if (!e || !pw) return { ok: false, why: "missing" };
      const g = paperLoginGroup(paperKey);
      const res = await run(paperKey, { email: e, password: pw }, true);
      if (res.status === "rejected") return { ok: false, why: "wrong-login" };
      if (res.status === "failed" || res.status === "needs-person") return { ok: false, why: res.why || "failed" };
      const ok = await confirm(paperKey, res.status);
      if (!ok) return { ok: false, why: res.status === "handed-over" ? "not-finished" : "failed" };
      // Keep the Keychain copy for silent re-sign-in (decision 1) and clear old trouble.
      try { await plugin()?.storePaperLogin?.({ account: deps.account(), group: g.group, email: e, password: pw }); } catch { /* re-sign-in just won't be silent */ }
      edit((st) => { for (const k of papersInGroup(g.group)) { delete st.issues[k]; delete st.off[k]; } st.attempts[paperKey] = new Date(now()).toISOString(); });
      // The rest of the group (Dow Jones: Barron's and MarketWatch), quietly.
      const also = [];
      for (const k of papersInGroup(g.group)) {
        if (k === paperKey) continue;
        const r = await run(k, null, false);
        if ((r.status === "signed-in") && await confirm(k, r.status)) also.push(k);
      }
      // Personal Passwords (decision 3).
      let saved = null; let reusedOn = [];
      try {
        const s = await deps.safe?.save?.({ sites: [...g.sites], title: g.name, username: e, password: pw });
        saved = s?.saved || null; reusedOn = Array.isArray(s?.reusedOn) ? s.reusedOn : [];
      } catch { saved = null; }
      await deps.report?.();
      return { ok: true, why: "", saved, reusedOn, also };
    });
  }

  // "Fill from Passwords": the Personal Safe's login for the paper's site (Face ID).
  async function savedLogin(paperKey) {
    const g = paperLoginGroup(paperKey);
    if (!g || !deps.safe?.find) return null;
    const list = await deps.safe.find([...g.sites]);
    const l = (list || []).find((x) => x?.username && x?.password);
    return l ? { email: l.username, password: l.password } : null;
  }

  // Silent re-sign-in for one paper: only with a Keychain copy, not turned off by Sign
  // out, and at most once a day.
  async function resign(paperKey) {
    if (!available() || !autoSignInConfig(paperKey)) return null;
    const st = load();
    if (st.off[paperKey] || !attemptDue(st.attempts[paperKey], now())) return null;
    if (!(await hasLogin(paperKey))) return null;
    edit((s) => { s.attempts[paperKey] = new Date(now()).toISOString(); });
    const res = await run(paperKey, null, false);
    const ok = (res.status === "signed-in") && await confirm(paperKey, res.status);
    edit((s) => {
      if (ok) delete s.issues[paperKey];
      else s.issues[paperKey] = res.status === "rejected" ? "wrong-login" : (res.why || res.status || "failed");
    });
    return ok;
  }

  // After the phone's check: sign back in to every paper it found signed out.
  function resignLapsed(statuses) {
    const lapsed = Object.keys(PAPER_GROUP).filter((k) => statuses?.[k] === "none" || statuses?.[k] === "expired");
    if (!lapsed.length || !available()) return Promise.resolve([]);
    return serial(async () => {
      const back = [];
      for (const k of lapsed) if (await resign(k)) back.push(k);
      if (back.length) await deps.report?.();
      return back;
    });
  }

  // An article came back cut off while the phone thought it was signed in: the session
  // lapsed. Papers the phone can't check (Star Tribune, Dow Jones) learn it only here.
  function onTeaser(paperKey) {
    if (!available()) return Promise.resolve(false);
    return serial(async () => {
      const ok = await resign(paperKey);
      if (ok) await deps.report?.();
      return !!ok;
    });
  }

  // Sign out of a paper: no silent re-sign-in for it until the owner signs in again. When
  // every paper of the login is signed out, the Keychain copy goes too.
  async function signedOut(paperKey) {
    const g = paperLoginGroup(paperKey);
    if (!g) return;
    let st = load();
    st.off[paperKey] = true; delete st.issues[paperKey];
    keep(st);
    if (papersInGroup(g.group).every((k) => st.off[k])) {
      try { await plugin()?.forgetPaperLogin?.({ account: deps.account(), group: g.group }); } catch { /* nothing kept */ }
    }
  }

  const issue = (paperKey) => load().issues[paperKey] || null;

  return { available, hasLogin, signInWithForm, savedLogin, resignLapsed, onTeaser, signedOut, issue };
}
