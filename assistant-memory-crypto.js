// assistant-memory-crypto.js — Liv's Personal memory and synced chats, encrypted so
// only the person's own devices read them (AI_ASSISTANT_DESIGN.md decisions #15,
// #21, #22; memory step 4, decided 2026-12-05):
//   • the keys come from the person's Personal Safe (the owner: "From their Personal
//     Safe"), derived one-way from its vault key exactly as Passwords' logins key is
//     (documents/crypto/logins.js) — so the Safe's device grants, rotation and
//     printed recovery code carry them, with nothing new to manage;
//   • Personal FACTS are sealed boxes to the person's Liv box public key: the
//     server's background memory pass can ADD a fact but can never read one back;
//   • CHATS are sealed under a symmetric chat key that only devices have.
// The Household layer is not here: it's shared household data, stored like the rest
// of it (and the only memory Duet sees — the owner, 2026-12-05).
//
// KEYS, per Personal vault key version n:
//   box seed  = BLAKE2b-256(key = vault key, context("LiveDocs/liv-box-key/v1", vaultId, scope, n))
//   box pair  = X25519 from the seed (crypto_box_seed_keypair); the public half is published
//   chat key  = BLAKE2b-256(key = vault key, context("LiveDocs/liv-chat-key/v1", vaultId, scope, n))
//
// A sealed box carries no associated data, so a fact's plaintext names its own id,
// owner and key version, and opening checks them against the row — a server that
// moves a sealed fact onto another row or person gets a refusal, not a wrong fact.
//
// POST-QUANTUM (PQ_MIGRATION_DESIGN.md step 3, 2026-12-12). Each version also has an
// X-Wing key (ML-KEM-768 + X25519, documents/crypto/pq.js), derived the same one-way
// way and published in assistant_liv_kems. When the sealer has it, a fact (or an
// away reply) is sealed v2: MAGIC ‖ pqSeal(kemPub, padded body, context) — so a copy
// harvested today needs BOTH halves broken. Without it (a device that hasn't
// published yet) the classic v1 sealed box is used, and devices open both. A v1 box
// is random-looking bytes; one that happens to start with MAGIC just falls back.
//   kem seed = BLAKE2b-256(key = vault key, context("LiveDocs/liv-kem-key/v1", vaultId, scope, n))

import { sodium } from "./messaging/crypto/sodium.js";
import { utf8, fromUtf8, toB64, fromB64 } from "./messaging/crypto/bytes.js";
import { pad, unpad } from "./messaging/crypto/padding.js";
import { requireKey } from "./messaging/crypto/keys.js";
import { contextBytes, seal, open } from "./documents/crypto/wrap.js";
import { pqSeal, pqOpen, kemPubFromSeed, isKemPub } from "./documents/crypto/pq.js";

const PQ_MAGIC = Uint8Array.of(0x4c, 0x51); // "LQ": a v2 (hybrid) seal
const factCtx = (kind, { id, userId, keyVersion }) =>
  contextBytes(`LiveDocs/liv-${kind}-pq/v1`, [["id", id], ["userId", userId], ["keyVersion", keyVersion]]);
const isPqSealed = (b) => b.length > 2 && b[0] === PQ_MAGIC[0] && b[1] === PQ_MAGIC[1];
// The sealer's key: a box public key (v1), or { boxPub, kemPub } (v2 when kemPub is there).
const sealKeys = (k) => (k instanceof Uint8Array ? { boxPub: k, kemPub: null } : { boxPub: k?.boxPub, kemPub: isKemPub(k?.kemPub) ? k.kemPub : null });

function sealBody(keys, kind, ctx, bytes) {
  const { boxPub, kemPub } = sealKeys(keys);
  requireKey("Liv box public key", boxPub);
  if (kemPub) {
    const sealed = pqSeal(kemPub, bytes, factCtx(kind, ctx));
    const out = new Uint8Array(2 + sealed.length);
    out.set(PQ_MAGIC); out.set(sealed, 2);
    return out;
  }
  return sodium().crypto_box_seal(bytes, boxPub);
}

function openBody({ boxPub, boxPriv, kemSeed, kemPub }, kind, ctx, sealed) {
  if (isPqSealed(sealed) && kemSeed && kemPub) {
    try { return pqOpen(kemSeed, kemPub, sealed.subarray(2), factCtx(kind, ctx)); } catch { /* a v1 box that starts with the magic: try it as one */ }
  }
  return sodium().crypto_box_seal_open(sealed, boxPub, boxPriv);
}

export const FACT_VERSION = 1;
export const FACT_AREAS = Object.freeze(["finance", "mail", "health"]); // #22: gated areas; null = everyday
export const FACT_LIMITS = Object.freeze({ text: 500, chatBytes: 512 * 1024 });
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const keyCtx = (label, { vaultId, scope, keyVersion }) =>
  contextBytes(label, [["vaultId", vaultId], ["scope", scope], ["keyVersion", keyVersion]]);
const chatCtx = ({ userId, chatId, keyVersion }) =>
  contextBytes("LiveDocs/liv-chat/v1", [["userId", userId], ["chatId", chatId], ["keyVersion", keyVersion]]);

// → { boxPub, boxPriv, chatKey, kemSeed, kemPub } for one Personal vault key version.
export function deriveLivKeys(vaultKey, ctx) {
  requireKey("vault key", vaultKey);
  const s = sodium();
  const seed = s.crypto_generichash(32, keyCtx("LiveDocs/liv-box-key/v1", ctx), vaultKey);
  const kp = s.crypto_box_seed_keypair(seed);
  const chatKey = s.crypto_generichash(32, keyCtx("LiveDocs/liv-chat-key/v1", ctx), vaultKey);
  const kemSeed = s.crypto_generichash(32, keyCtx("LiveDocs/liv-kem-key/v1", ctx), vaultKey);
  return { boxPub: kp.publicKey, boxPriv: kp.privateKey, chatKey, kemSeed, kemPub: kemPubFromSeed(kemSeed) };
}

// The fact object, rebuilt from known fields only (both ways), so neither a hostile
// server nor a newer client can hand a device a surprise shape.
export function cleanFact(f) {
  if (!f || typeof f !== "object") throw new Error("fact: not an object");
  const text = String(f.text ?? "").normalize("NFC").replace(/[\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim();
  if (text.length < 2 || [...text].length > FACT_LIMITS.text) throw new Error("fact: text must be 2–500 characters");
  const area = f.area == null || f.area === "" ? null : String(f.area);
  if (area !== null && !FACT_AREAS.includes(area)) throw new Error("fact: unknown area");
  const source = ["auto", "told", "edited", "import"].includes(f.source) ? f.source : "auto";
  const at = typeof f.at === "string" && ISO_RE.test(f.at) ? f.at : null;
  if (!at) throw new Error("fact: at must be a UTC time");
  // The larger memory (owner, 2026-12-22): which topic note a fact belongs to, whether
  // it's core (always in front of Liv), and a loose end with its day. Left out when
  // empty, so an older app reads the fact as before.
  const topic = cleanTopic(f.topic);
  const loose = f.kind === "loose";
  const due = loose && DAY_RE.test(String(f.due || "")) ? f.due : null;
  return { text, area, source, at, ...(topic ? { topic } : {}), ...(f.core === true && !loose ? { core: true } : {}), ...(loose ? { kind: "loose" } : {}), ...(due ? { due } : {}) };
}
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export function cleanTopic(v) {
  return String(v || "").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 40).trim();
}

// Server side too (the memory pass): needs only the public key(s) — a box public key,
// or { boxPub, kemPub } to seal the hybrid way.
export function sealFact(pub, { factId, userId, keyVersion }, fact) {
  const body = { v: FACT_VERSION, id: String(factId), user: String(userId), kv: keyVersion, ...cleanFact(fact) };
  return sealBody(pub, "fact", { id: String(factId), userId: String(userId), keyVersion }, pad(utf8(JSON.stringify(body))));
}

// Device side: → the clean fact, or throws if it doesn't open or doesn't belong here.
export function openFact(keys, sealed, { factId, userId, keyVersion }) {
  requireKey("Liv box public key", keys?.boxPub);
  requireKey("Liv box private key", keys?.boxPriv);
  if (!(sealed instanceof Uint8Array)) throw new Error("fact: sealed must be bytes");
  let body;
  try { body = JSON.parse(fromUtf8(unpad(openBody(keys, "fact", { id: String(factId), userId: String(userId), keyVersion }, sealed)))); }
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

// One finished stretch of chat in the archive (assistant-memory-recall.js archiveOf):
// the chat key again, bound to its own row.
export function sealArchive(chatKey, ctx, body) {
  requireKey("Liv chat key", chatKey);
  const bytes = utf8(JSON.stringify(body));
  if (bytes.length > FACT_LIMITS.chatBytes) throw new Error("chat: too long");
  return seal(chatKey, pad(bytes), archiveCtx(ctx));
}
export function openArchive(chatKey, wrapped, ctx) {
  requireKey("Liv chat key", chatKey);
  return JSON.parse(fromUtf8(unpad(open(chatKey, wrapped, archiveCtx(ctx)))));
}
const archiveCtx = ({ userId, chatId, keyVersion }) =>
  contextBytes("LiveDocs/liv-chat-archive/v1", [["userId", userId], ["chatId", chatId], ["keyVersion", keyVersion]]);

// #29: a reply Liv finished while the app was away — the gateway's recorded events,
// sealed to the person's Liv key (server writes, only their devices read). Bound to
// the inbox row's ref, owner and key version, like a fact.
export const AWAY_SEAL_VERSION = 1;
export function sealAway(pub, { awayId, userId, keyVersion }, events) {
  const body = { v: AWAY_SEAL_VERSION, kind: "away", id: String(awayId), user: String(userId), kv: keyVersion, events: Array.isArray(events) ? events : [] };
  return sealBody(pub, "away", { id: String(awayId), userId: String(userId), keyVersion }, pad(utf8(JSON.stringify(body))));
}

export function openAway(keys, sealed, { awayId, userId, keyVersion }) {
  requireKey("Liv box public key", keys?.boxPub);
  requireKey("Liv box private key", keys?.boxPriv);
  if (!(sealed instanceof Uint8Array)) throw new Error("away: sealed must be bytes");
  let body;
  try { body = JSON.parse(fromUtf8(unpad(openBody(keys, "away", { id: String(awayId), userId: String(userId), keyVersion }, sealed)))); }
  catch { throw new Error("away: doesn't open"); }
  if (body?.v !== AWAY_SEAL_VERSION || body.kind !== "away" || body.id !== String(awayId) || body.user !== String(userId) || body.kv !== keyVersion) {
    throw new Error("away: belongs somewhere else");
  }
  // Only plain event objects with a known type come back.
  const TYPES = new Set(["text", "tool_ran", "transcript", "tool_calls", "notice", "error", "done", "usage", "meta"]);
  return (Array.isArray(body.events) ? body.events : []).filter((e) => e && typeof e === "object" && TYPES.has(e.type));
}

// ── Letting Liv's server open this person's memory (owner, 2026-12-22: option C) ──
// Off unless the person turns it on, on their own device after Face ID. The device
// wraps Liv's derived keys (never the vault key) to the server's public key; the
// server's half comes from a seed in Supabase Vault that only liv-memory reads.
// Turning it off deletes the wrapped copy, and the server can open nothing again.
export function deriveServerKeys(seed) {
  requireKey("server seed", seed);
  const s = sodium();
  const kp = s.crypto_box_seed_keypair(s.crypto_generichash(32, contextBytes("LiveDocs/liv-server-box/v1", []), seed));
  const kemSeed = s.crypto_generichash(32, contextBytes("LiveDocs/liv-server-kem/v1", []), seed);
  return { boxPub: kp.publicKey, boxPriv: kp.privateKey, kemSeed, kemPub: kemPubFromSeed(kemSeed) };
}
const accessCtx = (userId) => ({ id: "server-access", userId: String(userId), keyVersion: 1 });
export function wrapServerAccess(serverPub, { userId, versions }) {
  if (!isKemPub(serverPub?.kemPub)) throw new Error("server access: the server's key isn't usable");
  const keys = [...versions].map(([kv, k]) => ({ kv, boxPub: toB64(k.boxPub), boxPriv: toB64(k.boxPriv), chatKey: toB64(k.chatKey), kemSeed: toB64(k.kemSeed) }));
  return sealBody(serverPub, "access", accessCtx(userId), pad(utf8(JSON.stringify({ v: 1, kind: "access", user: String(userId), keys }))));
}
export function openServerAccess(serverKeys, wrapped, { userId }) {
  let body;
  try { body = JSON.parse(fromUtf8(unpad(openBody(serverKeys, "access", accessCtx(userId), wrapped)))); }
  catch { throw new Error("server access: doesn't open"); }
  if (body?.v !== 1 || body.kind !== "access" || body.user !== String(userId) || !Array.isArray(body.keys)) throw new Error("server access: belongs somewhere else");
  return new Map(body.keys.map((k) => {
    const kemSeed = fromB64(k.kemSeed);
    return [Number(k.kv), { boxPub: fromB64(k.boxPub), boxPriv: fromB64(k.boxPriv), chatKey: fromB64(k.chatKey), kemSeed, kemPub: kemPubFromSeed(kemSeed) }];
  }));
}

// #22 gating lives with the import-free recall helpers.
export { recallable } from "./assistant-memory-tools.js";
