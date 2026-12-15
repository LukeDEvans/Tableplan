// Paper sign-in by email and password, kept signed in (PAPER_AUTO_SIGNIN_DESIGN.md).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  paperLoginGroup, papersInGroup, autoSignInConfig, decideSignInStep, AUTO_SIGNIN_PAGE_SOURCE,
  readAutoState, attemptDue, AUTO_RESIGN_EVERY_MS, createPaperAutoSignIn, issueText, LOGIN_PAGE_RE,
} from "../news-auto-signin.js";
import { SUBSCRIBER_PAPERS } from "../article-native-reader.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("logins and papers", () => {
  it("covers every subscriber paper", () => {
    for (const p of SUBSCRIBER_PAPERS) {
      expect(paperLoginGroup(p.key), p.key).toBeTruthy();
      const cfg = autoSignInConfig(p.key);
      expect(cfg.loginUrl).toMatch(/^https:\/\//);
      expect(cfg.cookieDomain).toBe(p.cookieDomain);
      // The start page is one of the paper's own hosts.
      const host = new URL(cfg.loginUrl).hostname;
      expect(cfg.hosts.some((h) => host === h || host.endsWith("." + h))).toBe(true);
    }
  });
  it("one Dow Jones login for WSJ, Barron's and MarketWatch", () => {
    expect(papersInGroup("dowjones").sort()).toEqual(["barrons", "marketwatch", "wsj"]);
    expect(paperLoginGroup("barrons").site).toBe("https://www.wsj.com");
  });
  it("has no secrets in the config and none pasted into the script", () => {
    const cfg = autoSignInConfig("nyt");
    expect(JSON.stringify(cfg)).not.toMatch(/password|email/i);
    // creds arrive only as an argument
    expect(AUTO_SIGNIN_PAGE_SOURCE).toMatch(/\)\(creds, cfg, progress, /);
    expect(() => new Function("creds", "cfg", "progress", AUTO_SIGNIN_PAGE_SOURCE)).not.toThrow();
  });
  it("knows a sign-in page", () => {
    expect(LOGIN_PAGE_RE.test("https://myaccount.nytimes.com/auth/login")).toBe(true);
    expect(LOGIN_PAGE_RE.test("https://sso.accounts.dowjones.com/login-page")).toBe(true);
    expect(LOGIN_PAGE_RE.test("https://www.wsj.com/")).toBe(false);
  });
});

describe("decideSignInStep", () => {
  const page = (o) => ({ allowed: true, password: false, email: false, code: false, captcha: false, error: false, signInLink: false, ...o });
  it("never types on another site", () => {
    expect(decideSignInStep(page({ allowed: false, password: true }), {}).action).toBe("person");
  });
  it("hands checks and codes to a person", () => {
    expect(decideSignInStep(page({ captcha: true, password: true }), {})).toEqual({ action: "person", why: "check" });
    expect(decideSignInStep(page({ code: true }), { passwordSent: 1 })).toEqual({ action: "person", why: "code" });
  });
  it("goes email, then password, then waits", () => {
    expect(decideSignInStep(page({ signInLink: true }), {}).action).toBe("link");
    expect(decideSignInStep(page({ email: true }), { linkClicks: 1 }).action).toBe("email");
    expect(decideSignInStep(page({ password: true }), { emailSent: 1 }).action).toBe("password");
    expect(decideSignInStep(page({}), { passwordSent: 1 }).action).toBe("after");
  });
  it("says a wrong password only after one went in", () => {
    expect(decideSignInStep(page({ error: true, email: true }), {}).action).toBe("email");
    expect(decideSignInStep(page({ error: true, password: true }), { passwordSent: 1 }).action).toBe("rejected");
  });
  it("doesn't loop on a form that won't move", () => {
    expect(decideSignInStep(page({ password: true }), { passwordSent: 2 })).toEqual({ action: "person", why: "stuck" });
    expect(decideSignInStep(page({ email: true }), { emailSent: 2 })).toEqual({ action: "person", why: "stuck" });
    expect(decideSignInStep(page({ signInLink: true }), { linkClicks: 2 }).action).toBe("idle");
  });
});

describe("record on the phone", () => {
  it("reads junk as empty", () => {
    expect(readAutoState("{")).toEqual({ attempts: {}, issues: {}, off: {} });
    expect(readAutoState('{"attempts":[1],"off":{"wsj":true}}')).toEqual({ attempts: {}, issues: {}, off: { wsj: true } });
  });
  it("tries at most once a day", () => {
    const t = Date.parse("2026-12-15T12:00:00Z");
    expect(attemptDue(null, t)).toBe(true);
    expect(attemptDue(new Date(t - 3600e3).toISOString(), t)).toBe(false);
    expect(attemptDue(new Date(t - AUTO_RESIGN_EVERY_MS).toISOString(), t)).toBe(true);
  });
  it("words every issue", () => {
    for (const w of ["wrong-login", "code", "check", "stuck", "whatever"]) expect(issueText(w)).toBeTruthy();
  });
});

function harness({ results = {}, found = {}, has = true, safeSave = { saved: "added", reusedOn: [] } } = {}) {
  const calls = { auto: [], store: [], forget: [], save: [], reports: 0, marked: [] };
  const mem = new Map();
  let t = Date.parse("2026-12-15T12:00:00Z");
  const plugin = {
    autoSignIn: async (a) => { calls.auto.push(a); const r = results[a.config.paper]; return typeof r === "function" ? r(a) : (r || { status: "signed-in" }); },
    hasPaperLogin: async () => ({ has }),
    storePaperLogin: async (a) => { calls.store.push(a); },
    forgetPaperLogin: async (a) => { calls.forget.push(a); },
  };
  const api = createPaperAutoSignIn({
    plugin: () => plugin, account: () => "u1",
    storage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) },
    markSignedIn: (k) => calls.marked.push(k),
    checkPapers: async (keys) => Object.fromEntries(keys.map((k) => [k, found[k] ?? null])),
    report: async () => { calls.reports++; },
    safe: { find: async () => [{ username: "luke@example.com", password: "pw1" }], save: async (x) => { calls.save.push(x); return safeSave; } },
    now: () => t,
  });
  return { api, calls, mem, advance: (ms) => { t += ms; } };
}

describe("signing in from the form", () => {
  it("signs in, keeps the Keychain copy, saves to Passwords and signs in the rest of Dow Jones", async () => {
    const h = harness({ safeSave: { saved: "added", reusedOn: ["example.org"] } });
    const r = await h.api.signInWithForm("wsj", { email: " luke@example.com ", password: "pw1" });
    expect(r).toMatchObject({ ok: true, saved: "added", reusedOn: ["example.org"] });
    expect(r.also.sort()).toEqual(["barrons", "marketwatch"]);
    expect(h.calls.auto[0]).toMatchObject({ email: "luke@example.com", password: "pw1", interactive: true });
    // the siblings use the Keychain copy, quietly
    expect(h.calls.auto.slice(1).every((a) => !("password" in a) && a.interactive === false)).toBe(true);
    expect(h.calls.store).toEqual([{ account: "u1", group: "dowjones", email: "luke@example.com", password: "pw1" }]);
    expect(h.calls.save[0]).toMatchObject({ username: "luke@example.com", password: "pw1" });
    expect(h.calls.save[0].sites).toContain("https://www.barrons.com");
    expect(h.calls.reports).toBe(1);
  });
  it("keeps nothing when the site says the password is wrong", async () => {
    const h = harness({ results: { nyt: { status: "rejected" } } });
    expect(await h.api.signInWithForm("nyt", { email: "a@b.c", password: "x" })).toEqual({ ok: false, why: "wrong-login" });
    expect(h.calls.store).toEqual([]);
    expect(h.calls.save).toEqual([]);
  });
  it("keeps nothing when the phone's check says it didn't work", async () => {
    const h = harness({ found: { nyt: "none" } });
    expect((await h.api.signInWithForm("nyt", { email: "a@b.c", password: "x" })).ok).toBe(false);
    expect(h.calls.store).toEqual([]);
  });
  it("asks for both fields", async () => {
    const h = harness();
    expect(await h.api.signInWithForm("nyt", { email: "a@b.c" })).toEqual({ ok: false, why: "missing" });
    expect(h.calls.auto).toEqual([]);
  });
  it("fills from the Personal Safe", async () => {
    expect(await harness().api.savedLogin("economist")).toEqual({ email: "luke@example.com", password: "pw1" });
  });
});

describe("signing back in by itself", () => {
  it("signs back in to a lapsed paper once a day, from the Keychain copy", async () => {
    const h = harness();
    expect(await h.api.resignLapsed({ nyt: "none", economist: "signed-in" })).toEqual(["nyt"]);
    expect(h.calls.auto).toHaveLength(1);
    expect(h.calls.auto[0]).not.toHaveProperty("password");
    expect(await h.api.resignLapsed({ nyt: "none" })).toEqual([]); // same day: not again
    expect(h.calls.auto).toHaveLength(1);
    h.advance(AUTO_RESIGN_EVERY_MS);
    await h.api.resignLapsed({ nyt: "none" });
    expect(h.calls.auto).toHaveLength(2);
  });
  it("records why it couldn't, for the red !", async () => {
    const h = harness({ results: { economist: { status: "needs-person", why: "code" } } });
    await h.api.resignLapsed({ economist: "none" });
    expect(h.api.issue("economist")).toBe("code");
    expect(h.calls.reports).toBe(0);
  });
  it("does nothing without a saved login", async () => {
    const h = harness({ has: false });
    expect(await h.api.resignLapsed({ nyt: "none" })).toEqual([]);
    expect(h.calls.auto).toEqual([]);
  });
  it("re-signs a paper the phone can't check when an article came back cut off", async () => {
    const h = harness();
    expect(await h.api.onTeaser("startribune")).toBe(true);
    expect(h.calls.reports).toBe(1);
  });
  it("stays signed out after Sign out, and forgets the login once every paper of it is out", async () => {
    const h = harness();
    await h.api.signedOut("wsj");
    expect(await h.api.resignLapsed({ wsj: "none" })).toEqual([]);
    expect(h.calls.forget).toEqual([]);
    await h.api.signedOut("barrons");
    await h.api.signedOut("marketwatch");
    expect(h.calls.forget).toEqual([{ account: "u1", group: "dowjones" }]);
    // signing in again turns it back on
    await h.api.signInWithForm("wsj", { email: "a@b.c", password: "x" });
    h.advance(AUTO_RESIGN_EVERY_MS);
    expect(await h.api.resignLapsed({ wsj: "none" })).toEqual(["wsj"]);
  });
});

describe("ArticleReader plugin contract", () => {
  const swift = read("ios/App/App/ArticleReaderPlugin.swift");
  const registered = new Set([...swift.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((m) => m[1]));
  it("registers the sign-in methods this module calls", () => {
    for (const m of ["autoSignIn", "hasPaperLogin", "storePaperLogin", "forgetPaperLogin"]) expect(registered.has(m), m).toBe(true);
  });
  it("keeps the copy on this phone only, readable without Face ID", () => {
    expect(swift).toMatch(/kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly/);
    expect(swift).toMatch(/kSecAttrSynchronizable as String: false|kSecAttrSynchronizable as String: kCFBooleanFalse/);
  });
  it("passes the login to the page as arguments, in its own script world", () => {
    expect(swift).toMatch(/callAsyncJavaScript\(/);
    expect(swift).toMatch(/in: nil, in: \.defaultClient/);
  });
});
