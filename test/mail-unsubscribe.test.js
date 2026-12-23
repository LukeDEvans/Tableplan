// Mail › Unsubscribe and Block sender (owner, 2026-12-20; _mail-unsubscribe.js).
// Covers: reading List-Unsubscribe, the one-click POST and its public-https
// guard, mailto requests, the Block filter's shape, and that Unblock only ever
// removes a filter Liv made.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const U = require("../netlify/functions/_mail-unsubscribe.js");
const gmail = require("../netlify/functions/gmail.js");

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const SUPA = "https://noyocjcltrenwdovqrql.supabase.co";
const jsonRes = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

describe("parsing", () => {
  it("finds the sender's address and name", () => {
    expect(U.senderAddress("github-actions[bot] <Notifications@GitHub.com>")).toBe("notifications@github.com");
    expect(U.senderAddress("a@b.co")).toBe("a@b.co");
    expect(U.senderAddress("No address here")).toBe("");
    expect(U.senderName("\"Alex\" <l@x.com>")).toBe("Alex");
    expect(U.senderName("l@x.com")).toBe("l@x.com");
  });

  it("picks one-click, then mailto, then the page", () => {
    const both = "<mailto:u@list.com?subject=stop>, <https://list.com/u?id=1>";
    expect(U.unsubscribePlan({ "list-unsubscribe": both, "list-unsubscribe-post": "List-Unsubscribe=One-Click" }))
      .toEqual({ method: "one-click", url: "https://list.com/u?id=1" });
    expect(U.unsubscribePlan({ "list-unsubscribe": both }).method).toBe("mailto");
    expect(U.unsubscribePlan({ "list-unsubscribe": "<https://list.com/u>" })).toEqual({ method: "page", url: "https://list.com/u" });
    expect(U.unsubscribePlan({ "list-unsubscribe": "<http://insecure.com/u>" }).method).toBe("none");
    expect(U.unsubscribePlan({}).method).toBe("none");
  });

  it("reads a mailto and strips header injection", () => {
    expect(U.parseMailto("mailto:u@list.com?subject=stop%0D%0ABcc:%20x@evil.com")).toEqual({ to: "u@list.com", subject: "stop Bcc: x@evil.com", body: "unsubscribe" });
    expect(U.parseMailto("mailto:not an address")).toBeNull();
    expect(U.parseMailto("mailto:a@b.com%0ABcc:c@d.com")).toBeNull();
  });
});

describe("the one-click POST only goes to public https", () => {
  it("refuses private, local and non-https addresses", async () => {
    for (const url of ["http://list.com/u", "https://127.0.0.1/u", "https://10.0.0.5/u", "https://[::1]/u",
      "https://localhost/u", "https://list.com:8443/u", "https://user:pw@list.com/u", "https://169.254.169.254/latest"]) {
      expect(await U.isSafePublicUrl(url, publicLookup), url).toBe(false);
    }
    expect(await U.isSafePublicUrl("https://list.com/u", async () => [{ address: "192.168.1.1", family: 4 }])).toBe(false);
    expect(await U.isSafePublicUrl("https://list.com/u", publicLookup)).toBe(true);
  });

  it("posts the RFC 8058 body without following redirects", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 200 }));
    const res = await U.oneClickUnsubscribe("https://list.com/u", { fetchImpl, lookup: publicLookup });
    expect(res.ok).toBe(true);
    const [, opts] = fetchImpl.mock.calls[0];
    expect(opts).toMatchObject({ method: "POST", body: "List-Unsubscribe=One-Click", redirect: "manual" });
    const redirected = await U.oneClickUnsubscribe("https://list.com/u", { fetchImpl: async () => new Response("", { status: 302 }), lookup: publicLookup });
    expect(redirected.ok).toBe(false);
  });
});

describe("Liv's block filters", () => {
  it("recognises only the exact shape Block sender makes", () => {
    const mine = { id: "f1", ...U.blockFilterBody("a@b.com", "Label_9") };
    expect(U.isLivBlockFilter(mine, "Label_9")).toBe(true);
    expect(U.isLivBlockFilter(mine, "Label_other")).toBe(false);
    expect(U.isLivBlockFilter({ criteria: { from: "a@b.com", subject: "x" }, action: mine.action }, "Label_9")).toBe(false);
    expect(U.isLivBlockFilter({ criteria: { from: "a@b.com" }, action: { ...mine.action, forward: "x@y.com" } }, "Label_9")).toBe(false);
    expect(U.isLivBlockFilter({ criteria: { query: "foo" }, action: mine.action }, "Label_9")).toBe(false);
  });
});

describe("gmail.js actions", () => {
  let calls;
  let realFetch;
  beforeEach(() => { calls = []; realFetch = global.fetch; });
  afterEach(() => { global.fetch = realFetch; vi.restoreAllMocks(); });
  const event = (body) => ({ httpMethod: "POST", headers: { authorization: "Bearer user" }, body: JSON.stringify(body) });
  function mockGmail(extra) {
    global.fetch = vi.fn(async (u, opts = {}) => {
      const url = String(u);
      calls.push({ url, method: opts.method || "GET", body: opts.body });
      if (url.startsWith(`${SUPA}/auth/v1/user`)) return jsonRes({ id: "u1" });
      if (url.startsWith(`${SUPA}/rest/v1/tableplan_states`)) return jsonRes([{ state: { refreshToken: "r", accessToken: "tok", expiresAt: Date.now() + 3600e3, email: "me@example.com" } }]);
      const hit = extra(url, opts);
      return hit || jsonRes({});
    });
  }
  const msg = (headers) => jsonRes({ id: "msg123456", payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) } });

  it("blockSender files under a new Filtered label and moves inbox mail", async () => {
    mockGmail((url, opts) => {
      if (url.startsWith(`${GMAIL}/messages/msg123456`)) return msg({ From: "GitHub <notifications@github.com>" });
      if (url === `${GMAIL}/labels` && (opts.method || "GET") === "GET") return jsonRes({ labels: [{ id: "INBOX", name: "INBOX" }] });
      if (url === `${GMAIL}/labels`) return jsonRes({ id: "Label_F", name: "Filtered" });
      if (url === `${GMAIL}/settings/filters`) return jsonRes({ id: "filter1" });
      if (url.startsWith(`${GMAIL}/messages?`)) return jsonRes({ messages: [{ id: "a" }, { id: "b" }] });
      return null;
    });
    const res = await gmail.handler(event({ action: "blockSender", messageId: "msg123456" }));
    const data = JSON.parse(res.body);
    expect(data).toMatchObject({ ok: true, address: "notifications@github.com", filterId: "filter1", labelId: "Label_F", moved: 2 });
    const filt = calls.find((c) => c.url === `${GMAIL}/settings/filters`);
    expect(JSON.parse(filt.body)).toEqual({ criteria: { from: "notifications@github.com" }, action: { addLabelIds: ["Label_F"], removeLabelIds: ["INBOX"] } });
    const batch = calls.find((c) => c.url === `${GMAIL}/messages/batchModify`);
    expect(JSON.parse(batch.body)).toEqual({ ids: ["a", "b"], addLabelIds: ["Label_F"], removeLabelIds: ["INBOX"] });
  });

  it("unsubscribe sends a mailto request from the user's address", async () => {
    mockGmail((url) => {
      if (url.startsWith(`${GMAIL}/messages/msg123456`)) return msg({ From: "Shop <news@shop.com>", "List-Unsubscribe": "<mailto:leave@shop.com?subject=unsubscribe>" });
      if (url === `${GMAIL}/messages/send`) return jsonRes({ id: "sent" });
      return null;
    });
    const data = JSON.parse((await gmail.handler(event({ action: "unsubscribe", messageId: "msg123456" }))).body);
    expect(data).toMatchObject({ done: true, method: "mailto", address: "news@shop.com" });
    const sent = calls.find((c) => c.url === `${GMAIL}/messages/send`);
    const raw = Buffer.from(JSON.parse(sent.body).raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString();
    expect(raw).toMatch(/^From: me@example\.com\r\nTo: leave@shop\.com\r\n/);
  });

  it("unsubscribe with only a page hands it back; none says so", async () => {
    mockGmail((url) => url.startsWith(`${GMAIL}/messages/`) ? msg({ From: "a@b.com", "List-Unsubscribe": "<https://b.com/u>" }) : null);
    expect(JSON.parse((await gmail.handler(event({ action: "unsubscribe", messageId: "msg123456" }))).body)).toMatchObject({ done: false, method: "page", url: "https://b.com/u" });
    mockGmail((url) => url.startsWith(`${GMAIL}/messages/`) ? msg({ From: "a@b.com" }) : null);
    expect(JSON.parse((await gmail.handler(event({ action: "unsubscribe", messageId: "msg123456" }))).body)).toMatchObject({ done: false, method: "none" });
  });

  it("unblockSender never deletes a filter Liv didn't make", async () => {
    mockGmail((url, opts) => {
      if (url === `${GMAIL}/labels`) return jsonRes({ labels: [{ id: "Label_F", name: "Filtered" }] });
      if (url === `${GMAIL}/settings/filters/theirs` && (opts.method || "GET") === "GET") return jsonRes({ id: "theirs", criteria: { from: "boss@work.com" }, action: { addLabelIds: ["Label_Work"] } });
      if (url === `${GMAIL}/settings/filters/mine` && (opts.method || "GET") === "GET") return jsonRes({ id: "mine", ...U.blockFilterBody("a@b.com", "Label_F") });
      return null;
    });
    const refused = await gmail.handler(event({ action: "unblockSender", filterId: "theirs" }));
    expect(refused.statusCode).toBe(400);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const ok = await gmail.handler(event({ action: "unblockSender", filterId: "mine" }));
    expect(JSON.parse(ok.body)).toEqual({ ok: true });
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual([`${GMAIL}/settings/filters/mine`]);
  });
});
