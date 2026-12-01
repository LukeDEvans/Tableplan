// Apple Push Notification service (APNs) — the pieces of the `push` function that
// don't need Deno or the database, so they're unit-tested in Node
// (test/push-apns.test.js). IOS_NOTIFICATIONS_DESIGN.md §6, CALLS_DESIGN.md §2.
//
// Token auth: an ES256 JWT signed with the team's .p8 key, good for up to an hour;
// Apple asks providers to reuse one for at least 20 minutes, so it's cached ~50 min.

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlText = (s: string) => b64url(enc.encode(s));

/** The DER bytes inside a PEM (or bare base64) PKCS#8 private key. */
export function pemToDer(pem: string): Uint8Array {
  const body = String(pem || "")
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\\n/g, "") // a secret pasted with literal "\n"s
    .replace(/\s+/g, "");
  if (!body || !/^[A-Za-z0-9+/=]+$/.test(body)) throw new Error("APNS_KEY_P8 isn't a PEM private key");
  const bin = atob(body);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** A provider token: header.claims.signature, ES256 (WebCrypto's ECDSA output is already r‖s). */
export async function makeProviderToken(p8: string, keyId: string, teamId: string, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await crypto.subtle.importKey("pkcs8", pemToDer(p8), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64urlText(JSON.stringify({ alg: "ES256", kid: keyId }));
  const claims = b64urlText(JSON.stringify({ iss: teamId, iat: nowSec }));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${claims}`)));
  return `${head}.${claims}.${b64url(sig)}`;
}

let cached: { token: string; at: number; keyId: string } | null = null;
export async function providerToken(p8: string, keyId: string, teamId: string, nowSec = Math.floor(Date.now() / 1000)) {
  if (cached && cached.keyId === keyId && nowSec - cached.at < 50 * 60) return cached.token;
  const token = await makeProviderToken(p8, keyId, teamId, nowSec);
  cached = { token, at: nowSec, keyId };
  return token;
}
export function forgetProviderToken() { cached = null; }

export const TOKEN_RE = /^[0-9a-f]{64,200}$/;

export type Kind = "alert" | "voip";
export function apnsRequest(kind: Kind, opts: { bundleId: string; env: "production" | "sandbox"; token: string; jwt: string; payload: unknown; collapseId?: string }) {
  const host = opts.env === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  const headers: Record<string, string> = {
    authorization: `bearer ${opts.jwt}`,
    "apns-topic": kind === "voip" ? `${opts.bundleId}.voip` : opts.bundleId,
    "apns-push-type": kind === "voip" ? "voip" : "alert",
    "apns-priority": "10",
    "content-type": "application/json",
  };
  // A ring that can't be delivered now is worthless later.
  if (kind === "voip") headers["apns-expiration"] = "0";
  if (opts.collapseId) headers["apns-collapse-id"] = opts.collapseId.slice(0, 64);
  return { url: `https://${host}/3/device/${opts.token}`, init: { method: "POST", headers, body: JSON.stringify(opts.payload) } };
}

/** Whether Apple says this token will never work again (so its row is deleted). */
export function isDeadToken(status: number, reason: string) {
  return status === 410 || ["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic"].includes(reason);
}

/** What a ring carries: opaque ids and a display name only — never message content. */
export function ringPayload(callId: string, from: string, video: boolean) {
  return { callId: String(callId).slice(0, 64), from: String(from || "Liv").slice(0, 60), video: !!video };
}
export function alertPayload(title: string, body: string, url = "") {
  return { aps: { alert: { title: String(title).slice(0, 100), body: String(body).slice(0, 200) }, sound: "default" }, ...(url ? { url: String(url).slice(0, 200) } : {}) };
}
