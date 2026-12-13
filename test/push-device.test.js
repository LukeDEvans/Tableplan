// push-device.js: tokens are uploaded only when they change, per person; the Mac
// never registers; permission is asked only when requested.

import { describe, it, expect } from "vitest";
import { createPushDevice, tokensToUpload } from "../push-device.js";

const A = "a".repeat(64), V = "b".repeat(64), V2 = "c".repeat(64);

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}
function setup({ tokens, request } = {}) {
  const calls = [];
  const storage = memStorage();
  let user = "u1";
  const plugin = {
    tokens: async () => ({ ...tokens }),
    requestAlerts: async () => { calls.push({ asked: true }); return request || { granted: true, alert: A }; },
  };
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body), auth: init.headers.authorization }); return { ok: true, json: async () => ({ ok: true }) }; };
  const dev = createPushDevice({ plugin, functionsUrl: () => "https://x/functions/v1", getToken: async () => "TOKEN", userId: () => user, storage, fetchImpl });
  return { dev, calls, setUser: (u) => { user = u; }, setTokens: (t) => { tokens = t; } };
}

describe("tokensToUpload", () => {
  it("skips missing, malformed and already-sent tokens", () => {
    expect(tokensToUpload({ alert: A, voip: "nope" }, {}, "u")).toEqual([{ platform: "apns", token: A }]);
    expect(tokensToUpload({ alert: A, voip: V }, { apns: `u:${A}` }, "u")).toEqual([{ platform: "apns-voip", token: V }]);
    expect(tokensToUpload({ alert: A }, { apns: `other:${A}` }, "u")).toEqual([{ platform: "apns", token: A }]);
  });
});

describe("createPushDevice", () => {
  it("uploads both tokens once, then nothing on the next launch", async () => {
    const { dev, calls } = setup({ tokens: { alert: A, voip: V, alertStatus: "authorized" } });
    expect((await dev.sync()).uploaded).toBe(2);
    const regs = calls.filter((c) => c.body?.op === "register");
    expect(regs.map((c) => c.body.platform).sort()).toEqual(["apns", "apns-voip"]);
    expect(regs.every((c) => c.auth === "Bearer TOKEN" && c.url === "https://x/functions/v1/push" && c.body.deviceId === dev.deviceId())).toBe(true);
    expect((await dev.sync()).uploaded).toBe(0);
  });

  it("re-uploads when a token changes or someone else signs in", async () => {
    const s = setup({ tokens: { voip: V, alertStatus: "denied" } });
    await s.dev.sync();
    s.setTokens({ voip: V2, alertStatus: "denied" });
    expect((await s.dev.sync()).uploaded).toBe(1);
    s.setUser("u2");
    expect((await s.dev.sync()).uploaded).toBe(1);
  });

  it("asks for alert permission only when told to", async () => {
    const s = setup({ tokens: { voip: V, alertStatus: "notDetermined" } });
    await s.dev.sync();
    expect(s.calls.some((c) => c.asked)).toBe(false);
    const r = await s.dev.sync({ ask: true });
    expect(s.calls.some((c) => c.asked)).toBe(true);
    expect(r.hasAlert).toBe(true);
  });

  it("never registers the Mac app", async () => {
    const { dev, calls } = setup({ tokens: { alert: A, voip: V, onMac: true } });
    expect((await dev.sync()).onMac).toBe(true);
    expect(calls.length).toBe(0);
  });

  it("forget removes this device's rows and the remembered tokens", async () => {
    const { dev, calls } = setup({ tokens: { voip: V } });
    await dev.sync();
    await dev.forget();
    expect(calls.at(-1).body).toEqual({ op: "unregister", deviceId: dev.deviceId() });
    expect((await dev.sync()).uploaded).toBe(1);
  });
});
