// assistant-memory-crypto.js — Liv's Personal memory and synced chats, encrypted so
// only the person's own devices read them (AI_ASSISTANT_DESIGN.md decisions #15,
// #21, #22; memory step 4, decided 2026-12-05):
//   • the keys come from the person's Personal Safe (Luke: "From their Personal
//     Safe"), derived one-way from its vault key exactly as Passwords' logins key is
//     (documents/crypto/logins.js) — so the Safe's device grants, rotation and
//     printed recovery code carry them, with nothing new to manage;
//   • Personal FACTS are sealed boxes to the person's Liv box public key: the
//     server's background memory pass can ADD a fact but can never read one back;
//   • CHATS are sealed under a symmetric chat key that only devices have.
// The Household layer is not here: it's shared household data, stored like the rest
// of it (and the only memory Duet sees — Luke, 2026-12-05).
//
// KEYS, per Personal vault key version n:
//   box seed  = BLAKE2b-256(key = vault key, context("LiveDocs/liv-box-key/v1", vaultId, scope, n))
//   box pair  = X25519 from the seed (crypto_box_seed_keypair); the public half is published
//   chat key  = BLAKE2b-256(key = vault key, context("LiveDocs/liv-chat-key/v1", vaultId, scope, n))
//
// A sealed box carries no associated data, so a fact's plaintext names its own id,
// owner and key version, and opening checks them against the row — a server that
// moves a sealed fact onto another row or person gets a refusal, not a wrong fact.

import { sodium } from "./messaging/crypto/sodium.js";
import { utf8, fromUtf8 } from "./messaging/crypto/bytes.js";
import { pad, unpad } from "./messaging/crypto/padding.js";
import { requireKey } from "./messaging/crypto/keys.js";
import { contextBytes, seal, open } from "./documents/crypto/wrap.js";

export const FACT_VERSION = 1;
export const FACT_AREAS = Object.freeze(["finance", "mail", "health"]); // #22: gated areas; null = everyday
export const FACT_LIMITS = Object.freeze({ text: 500, chatBytes: 512 * 1024 });
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const keyCtx = (label, { vaultId, scope, keyVersion }) =>
  contextBytes(label, [["vaultId", vaultId], ["scope", scope], ["keyVersion", keyVersion]]);
const chatCtx = ({ userId, chatId, keyVersion }) =>
  contextBytes("LiveDocs/liv-chat/v1", [["userId", userId], ["chatId", chatId], ["keyVersion", keyVersion]]);

// → { boxPub, boxPriv, chatKey } for one Personal vault key version.
export function deriveLivKeys(vaultKey, ctx) {
  requireKey("vault key", vaultKey);
  const s = sodium();
  const seed = s.crypto_generichash(32, keyCtx("LiveDocs/liv-box-key/v1", ctx), vaultKey);
  const kp = s.crypto_box_seed_keypair(seed);
  const chatKey = s.crypto_generichash(32, keyCtx("LiveDocs/liv-chat-key/v1", ctx), vaultKey);
  return { boxPub: kp.publicKey, boxPriv: kp.privateKey, chatKey };
}

// The fact object, rebuilt from known fields only (both ways), so neither a hostile
// server nor a newer client can hand a device a surprise shape.
export function cleanFact(f) {
  if (!f || typeof f !== "object") throw new Error("fact: not an object");
  const text = String(f.text ?? "").normalize("NFC").replace(/[\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim();
  if (text.length < 2 || [...text].length > FACT_LIMITS.text) throw new Error("fact: text must be 2–500 characters");
  const area = f.area == null || f.area === "" ? null : String(f.area);
  if (area !== null && !FACT_AREAS.includes(area)) throw new Error("fact: unknown area");
  const source = ["auto", "told", "edited"].includes(f.source) ? f.source : "auto";
  const at = typeof f.at === "string" && ISO_RE.test(f.at) ? f.at : null;
  if (!at) throw new Error("fact: at must be a UTC time");
  return { text, area, source, at };
}

// Server side too (the memory pass): needs only the public key.
export function sealFact(boxPub, { factId, userId, keyVersion }, fact) {
  requireKey("Liv box public key", boxPub);
  const body = { v: FACT_VERSION, id: String(factId), user: String(userId), kv: keyVersion, ...cleanFact(fact) };
  return sodium().crypto_box_seal(pad(utf8(JSON.stringify(body))), boxPub);
}

// Device side: → the clean fact, or throws if it doesn't open or doesn't belong here.
export function openFact({ boxPub, boxPriv }, sealed, { factId, userId, keyVersion }) {
  requireKey("Liv box public key", boxPub);
  requireKey("Liv box private key", boxPriv);
  if (!(sealed instanceof Uint8Array)) throw new Error("fact: sealed must be bytes");
  let body;
  try { body = JSON.parse(fromUtf8(unpad(sodium().crypto_box_seal_open(sealed, boxPub, boxPriv)))); }
  catch { throw new Error("fact: doesn't open"); }
  if (body?.v !== FACT_VERSION || body.id !== String(factId) || body.user !== String(userId) || body.kv !== keyVersion) {
    throw new Error("fact: belongs somewhere else");
  }
  return cleanFact(body);
}

// A chat transcript (the person's own devices write and read it).
export function encryptChat(chatKey, ctx, messages) {
  requireKey("Liv chat key", chatKey);
  const bytes = utf8(JSON.stringify({ v: 1, messages: Array.isArray(messages) ? messages : [] }));
  if (bytes.length > FACT_LIMITS.chatBytes) throw new Error("chat: too long");
  return seal(chatKey, pad(bytes), chatCtx(ctx));
}

export function decryptChat(chatKey, wrapped, ctx) {
  requireKey("Liv chat key", chatKey);
  const body = JSON.parse(fromUtf8(unpad(open(chatKey, wrapped, chatCtx(ctx)))));
  if (body?.v !== 1 || !Array.isArray(body.messages)) throw new Error("chat: bad shape");
  // Only role + content survive; roles limited to the two the model takes.
  return body.messages
    .filter((m) => m && (m.role === "user" || m.role === "assistant"))
    .map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content : "" }));
}

// #29: a reply Liv finished while the app was away — the gateway's recorded events,
// sealed to the person's Liv key (server writes, only their devices read). Bound to
// the inbox row's ref, owner and key version, like a fact.
export const AWAY_SEAL_VERSION = 1;
export function sealAway(boxPub, { awayId, userId, keyVersion }, events) {
  requireKey("Liv box public key", boxPub);
  const body = { v: AWAY_SEAL_VERSION, kind: "away", id: String(awayId), user: String(userId), kv: keyVersion, events: Array.isArray(events) ? events : [] };
  return sodium().crypto_box_seal(pad(utf8(JSON.stringify(body))), boxPub);
}

export function openAway({ boxPub, boxPriv }, sealed, { awayId, userId, keyVersion }) {
  requireKey("Liv box public key", boxPub);
  requireKey("Liv box private key", boxPriv);
  if (!(sealed instanceof Uint8Array)) throw new Error("away: sealed must be bytes");
  let body;
  try { body = JSON.parse(fromUtf8(unpad(sodium().crypto_box_seal_open(sealed, boxPub, boxPriv)))); }
  catch { throw new Error("away: doesn't open"); }
  if (body?.v !== AWAY_SEAL_VERSION || body.kind !== "away" || body.id !== String(awayId) || body.user !== String(userId) || body.kv !== keyVersion) {
    throw new Error("away: belongs somewhere else");
  }
  // Only plain event objects with a known type come back.
  const TYPES = new Set(["text", "tool_ran", "transcript", "tool_calls", "notice", "error", "done", "usage", "meta"]);
  return (Array.isArray(body.events) ? body.events : []).filter((e) => e && typeof e === "object" && TYPES.has(e.type));
}

// #22 gating lives with the import-free recall helpers.
export { recallable } from "./assistant-memory-tools.js";
