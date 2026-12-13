// The APNs pieces of supabase/functions/push (apns.ts): the ES256 provider token is
// checked against a real P-256 key, plus the request shape for alerts and VoIP rings.

import { describe, it, expect, beforeEach } from "vitest";
import { pemToDer, makeProviderToken, providerToken, forgetProviderToken, apnsRequest, isDeadToken, ringPayload, alertPayload, TOKEN_RE } from "../supabase/functions/push/apns.ts";

const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

async function newKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----\n`;
  return { pem, publicKey: pair.publicKey };
}

describe("APNs provider token", () => {
  beforeEach(() => forgetProviderToken());

  it("is an ES256 JWT with the key id and team, verifiable with the public key", async () => {
    const { pem, publicKey } = await newKey();
    const jwt = await makeProviderToken(pem, "35K4XVA33U", "6RTNUZR7K5", 1800000000);
    const [h, c, sig] = jwt.split(".");
    expect(JSON.parse(new TextDecoder().decode(fromB64url(h)))).toEqual({ alg: "ES256", kid: "35K4XVA33U" });
    expect(JSON.parse(new TextDecoder().decode(fromB64url(c)))).toEqual({ iss: "6RTNUZR7K5", iat: 1800000000 });
    expect(fromB64url(sig).length).toBe(64); // r‖s, not DER
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, fromB64url(sig), new TextEncoder().encode(`${h}.${c}`));
    expect(ok).toBe(true);
  });

  it("accepts the key pasted without line breaks or with literal \\n", async () => {
    const { pem } = await newKey();
    const flat = pem.replace(/\n/g, " ");
    const escaped = pem.replace(/\n/g, "\\n");
    expect(pemToDer(flat)).toEqual(pemToDer(pem));
    expect(pemToDer(escaped)).toEqual(pemToDer(pem));
    expect(() => pemToDer("not a key!")).toThrow();
  });

  it("reuses a token for 50 minutes, then makes a new one", async () => {
    const { pem } = await newKey();
    const a = await providerToken(pem, "K", "T", 1000);
    expect(await providerToken(pem, "K", "T", 1000 + 49 * 60)).toBe(a);
    expect(await providerToken(pem, "K", "T", 1000 + 51 * 60)).not.toBe(a);
  });
});

describe("APNs requests", () => {
  const token = "ab".repeat(32);
  it("rings go to the .voip topic, expire at once, production host by default", () => {
    const { url, init } = apnsRequest("voip", { bundleId: "com.mrlukedevans.live", env: "production", token, jwt: "J", payload: ringPayload("c1", "Call Test", true) });
    expect(url).toBe(`https://api.push.apple.com/3/device/${token}`);
    expect(init.headers["apns-topic"]).toBe("com.mrlukedevans.live.voip");
    expect(init.headers["apns-push-type"]).toBe("voip");
    expect(init.headers["apns-expiration"]).toBe("0");
    expect(init.headers.authorization).toBe("bearer J");
    expect(JSON.parse(init.body)).toEqual({ callId: "c1", from: "Call Test", video: true });
  });
  it("alerts use the app's own topic; sandbox uses the sandbox host", () => {
    const { url, init } = apnsRequest("alert", { bundleId: "com.mrlukedevans.live", env: "sandbox", token, jwt: "J", payload: alertPayload("Hi", "There") });
    expect(url.startsWith("https://api.sandbox.push.apple.com/")).toBe(true);
    expect(init.headers["apns-topic"]).toBe("com.mrlukedevans.live");
    expect(init.headers["apns-push-type"]).toBe("alert");
    expect(init.headers["apns-expiration"]).toBeUndefined();
    expect(JSON.parse(init.body).aps.alert).toEqual({ title: "Hi", body: "There" });
  });
  it("drops tokens Apple says are dead, keeps the rest", () => {
    expect(isDeadToken(410, "")).toBe(true);
    expect(isDeadToken(400, "BadDeviceToken")).toBe(true);
    expect(isDeadToken(400, "DeviceTokenNotForTopic")).toBe(true);
    expect(isDeadToken(403, "InvalidProviderToken")).toBe(false);
    expect(isDeadToken(500, "InternalServerError")).toBe(false);
  });
  it("accepts only hex device tokens", () => {
    expect(TOKEN_RE.test(token)).toBe(true);
    expect(TOKEN_RE.test("xyz")).toBe(false);
    expect(TOKEN_RE.test(token + "/../")).toBe(false);
  });
});
