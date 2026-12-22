// assistant-memory.js — Liv's memory in the app (AI_ASSISTANT_DESIGN.md step 4:
// decisions #12–#15, #21, #22; the owner 2026-12-05: keys from the Personal Safe, Duet sees
// Household memory only, Face ID once per app session).
//
//   Personal facts   sealed boxes in assistant_memory_personal; opened here with
//                    Liv's keys (documents/liv-keys.js). Only this person's devices.
//   Household facts  plain rows in assistant_memory_household; every member reads,
//                    the household's admin adds / edits / deletes (#14).
//   Chat             the one running conversation, encrypted under the chat key in
//                    assistant_chats (one row per person), so it follows them across
//                    devices (#15). The device keeps its own copy too.
//
// Unlocking happens once per app session (the first chat asks for Face ID); if it's
// cancelled or the Safe isn't set up here, Liv carries on without Personal memory and
// the chat stays on this device. Everything that touches Supabase is injected (`rest`),
// and nothing here polls: reads happen when the chat opens or the Memory screen does.

import { sealFact, openFact, openAway, encryptChat, decryptChat, sealArchive, openArchive, wrapServerAccess, FACT_LIMITS } from "./assistant-memory-crypto.js";
import { recallText, archiveOf, cleanArchive } from "./assistant-memory-recall.js";
import { toB64, fromB64 } from "./messaging/crypto/bytes.js";

export { memoryBlock } from "./assistant-memory-recall.js";
export const FACTS_LOADED = 1500;    // rows read when memory opens (about 2 KB each)
export const ARCHIVE_SEARCHED = 120; // newest past chats a search opens
const IMPORT_BATCH = 50;

const SWAPPED = "The key Liv's memory is saved to doesn't match your Safe. New memories from chats are paused — ask Claude to look into it.";

export function createLivMemory({ rest, userId, groupId = () => null, isHouseholdAdmin = () => false, unlockKeys, newId = () => crypto.randomUUID(), now = () => new Date() }) {
  let keysPromise = null; // once per app session (owner, 2026-12-05)
  let keys = null;
  let keyWarning = null;
  let cache = { personal: [], household: [], loaded: false };

  async function unlock({ prompt = true } = {}) {
    if (keys) return keys;
    if (!prompt) return null;
    keysPromise ||= (async () => {
      try {
        const k = await unlockKeys();
        keyWarning = await publishKey(k);
        keys = k;
        return k;
      } catch (e) {
        keysPromise = null; // a cancelled Face ID can be tried again later
        return null;
      }
    })();
    return keysPromise;
  }

  // The current version's public key is published once; if the newest published key
  // isn't ours, don't trust it (ISSUES.md: a swapped key) — Liv keeps working, the
  // server's memory pass just can't add facts until it's sorted.
  async function publishKey(k) {
    const cur = k.versions.get(k.current);
    const mine = toB64(cur.boxPub);
    const rows = await rest.get(`assistant_liv_keys?user_id=eq.${userId}&select=key_version,box_pub&order=key_version.desc&limit=1`);
    const top = rows?.[0];
    if (!top || top.key_version < k.current) {
      await rest.post("assistant_liv_keys", { user_id: userId, key_version: k.current, box_pub: mine });
      return publishKem(k);
    }
    const expected = k.versions.get(top.key_version);
    if (!expected || toB64(expected.boxPub) !== top.box_pub) return SWAPPED;
    return publishKem(k);
  }

  // The hybrid (post-quantum) half, PQ_MIGRATION_DESIGN.md step 3: published once per
  // version beside the box key; a different one already there is a swap, same as above.
  async function publishKem(k) {
    const cur = k.versions.get(k.current);
    if (!cur?.kemPub) return null;
    const mine = toB64(cur.kemPub);
    let rows;
    try { rows = await rest.get(`assistant_liv_kems?user_id=eq.${userId}&key_version=eq.${k.current}&select=kem_pub`); }
    catch { return null; } // table not there yet (older database): classic seals go on
    const row = rows?.[0];
    if (!row) { await rest.post("assistant_liv_kems", { user_id: userId, key_version: k.current, kem_pub: mine }).catch(() => {}); return null; }
    return row.kem_pub === mine ? null : SWAPPED;
  }

  function openRow(row) {
    const v = keys?.versions.get(row.key_version);
    if (!v) return null;
    try { return { id: row.id, ...openFact(v, fromB64(row.sealed), { factId: row.id, userId, keyVersion: row.key_version }) }; } catch { return null; }
  }

  async function load({ prompt = false } = {}) {
    await unlock({ prompt });
    const gid = groupId();
    const [p, h] = await Promise.all([
      keys ? rest.get(`assistant_memory_personal?user_id=eq.${userId}&deleted_at=is.null&select=id,key_version,sealed,created_at&order=created_at.desc&limit=${FACTS_LOADED}`) : [],
      gid ? rest.get(`assistant_memory_household?group_id=eq.${gid}&deleted_at=is.null&select=id,text,source,created_at,updated_at&order=created_at.asc&limit=500`) : [],
    ]);
    cache = {
      personal: (p || []).slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map(openRow).filter(Boolean),
      household: (h || []).map((r) => ({ id: r.id, text: r.text, source: r.source, at: r.updated_at || r.created_at })),
      loaded: true,
    };
    return cache;
  }

  async function addPersonal(text, { area = null, source = "told", topic = "", core = false, kind = null, due = null } = {}) {
    const k = await unlock();
    if (!k) return { ok: false, message: "Liv's memory is locked — unlock it with Face ID to save things about you." };
    const id = newId();
    const cur = k.versions.get(k.current);
    const sealed = sealFact(cur, { factId: id, userId, keyVersion: k.current }, { text, area, source, topic, core, kind, due, at: now().toISOString() });
    await rest.post("assistant_memory_personal", { id, user_id: userId, key_version: k.current, sealed: toB64(sealed) });
    const fact = openRow({ id, key_version: k.current, sealed: toB64(sealed) });
    if (fact) cache.personal.push(fact);
    return { ok: true, fact };
  }

  // Many at once (the import): [{ text, about, topic, core, area }] → how many were kept.
  async function addMany(items, { source = "import" } = {}) {
    const mine = items.filter((x) => x.about !== "household");
    const shared = items.filter((x) => x.about === "household");
    let saved = 0;
    if (mine.length) {
      const k = await unlock();
      if (!k) return { ok: false, saved: 0, message: "Liv's memory is locked — unlock it with Face ID to save things about you." };
      const cur = k.versions.get(k.current);
      for (let i = 0; i < mine.length; i += IMPORT_BATCH) {
        const rows = mine.slice(i, i + IMPORT_BATCH).map((x) => {
          const id = newId();
          const sealed = sealFact(cur, { factId: id, userId, keyVersion: k.current }, { text: x.text, area: x.area, topic: x.topic, core: x.core, source, at: now().toISOString() });
          return { id, user_id: userId, key_version: k.current, sealed: toB64(sealed) };
        });
        await rest.post("assistant_memory_personal", rows);
        cache.personal.push(...rows.map(openRow).filter(Boolean));
        saved += rows.length;
      }
    }
    if (shared.length) {
      const gid = groupId();
      if (!gid || !isHouseholdAdmin()) return { ok: false, saved, message: "Only your household's admin can add to Household memory." };
      const rows = await rest.post("assistant_memory_household?select=id,text,created_at", shared.map((x) => ({ group_id: gid, text: x.text.slice(0, FACT_LIMITS.text), source: "told", created_by: userId })));
      cache.household.push(...(rows || []).map((r) => ({ id: r.id, text: r.text, source: "told", at: r.created_at })));
      saved += shared.length;
    }
    return { ok: true, saved };
  }

  // An edit re-seals the fact under the same id (and the current key).
  async function editPersonal(id, text) {
    const k = await unlock();
    if (!k) return { ok: false, message: "Liv's memory is locked." };
    const old = cache.personal.find((f) => f.id === id);
    const sealed = sealFact(k.versions.get(k.current), { factId: id, userId, keyVersion: k.current }, { text, area: old?.area ?? null, topic: old?.topic, core: old?.core, kind: old?.kind, due: old?.due, source: "edited", at: now().toISOString() });
    await rest.patch(`assistant_memory_personal?id=eq.${id}&user_id=eq.${userId}`, { key_version: k.current, sealed: toB64(sealed) });
    if (old) Object.assign(old, { text: text.trim(), source: "edited" });
    return { ok: true };
  }

  async function forgetPersonal(id) {
    await rest.del(`assistant_memory_personal?id=eq.${id}&user_id=eq.${userId}`);
    cache.personal = cache.personal.filter((f) => f.id !== id);
    return { ok: true };
  }

  async function addHousehold(text, { source = "told" } = {}) {
    const gid = groupId();
    if (!gid) return { ok: false, message: "You're not in a household." };
    if (!isHouseholdAdmin()) return { ok: false, message: "Only your household's admin can add to Household memory." };
    const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, FACT_LIMITS.text);
    if (clean.length < 2) return { ok: false, message: "Nothing to remember." };
    const rows = await rest.post("assistant_memory_household?select=id,created_at", { group_id: gid, text: clean, source, created_by: userId });
    const row = rows?.[0];
    if (row) cache.household.push({ id: row.id, text: clean, source, at: row.created_at });
    return { ok: Boolean(row) };
  }

  async function editHousehold(id, text) {
    if (!isHouseholdAdmin()) return { ok: false, message: "Only your household's admin can edit Household memory." };
    const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, FACT_LIMITS.text);
    await rest.patch(`assistant_memory_household?id=eq.${id}`, { text: clean, source: "edited", updated_at: now().toISOString() });
    const f = cache.household.find((x) => x.id === id);
    if (f) Object.assign(f, { text: clean, source: "edited" });
    return { ok: true };
  }

  async function forgetHousehold(id) {
    if (!isHouseholdAdmin()) return { ok: false, message: "Only your household's admin can delete Household memory." };
    await rest.del(`assistant_memory_household?id=eq.${id}`);
    cache.household = cache.household.filter((f) => f.id !== id);
    return { ok: true };
  }

  // "Forget that …": the facts whose text matches best (both layers, but only the
  // household ones this person may delete).
  function matching(query) {
    const STOP = new Set(["the", "that", "this", "what", "about", "thing", "stuff", "forget", "remember", "said", "told", "you", "your", "and", "for", "with", "was", "were", "are", "his", "her", "our", "their"]);
    const words = String(query || "").toLowerCase().split(/\W+/).filter((w) => w.length > 2 && !STOP.has(w));
    if (!words.length) return [];
    const score = (t) => words.filter((w) => t.toLowerCase().includes(w)).length / words.length;
    return [
      ...cache.personal.map((f) => ({ layer: "personal", fact: f, score: score(f.text) })),
      ...(isHouseholdAdmin() ? cache.household.map((f) => ({ layer: "household", fact: f, score: score(f.text) })) : []),
    ].filter((x) => x.score >= 0.6).sort((a, b) => b.score - a.score);
  }

  // ── Chat sync (#15) ──
  async function saveChat(messages) {
    if (!keys) return false;
    const enc = encryptChat(keys.versions.get(keys.current).chatKey, { userId, chatId: userId, keyVersion: keys.current }, messages);
    await rest.upsert("assistant_chats", { id: userId, user_id: userId, key_version: keys.current, enc: toB64(enc), updated_at: now().toISOString() });
    return true;
  }

  async function loadChat() {
    if (!keys) return null;
    const rows = await rest.get(`assistant_chats?id=eq.${userId}&select=key_version,enc,updated_at`);
    const row = rows?.[0];
    const v = row && keys.versions.get(row.key_version);
    if (!v) return null;
    try { return { messages: decryptChat(v.chatKey, fromB64(row.enc), { userId, chatId: userId, keyVersion: row.key_version }), updatedAt: row.updated_at }; } catch { return null; }
  }

  // ── Past chats (the history layer) ──
  // The new turns of a chat, kept under the chat key when it's closed. Searched here;
  // on the server only if the person let Liv's server open their memory.
  let history = null;
  async function archiveChat(messages, { visible } = {}) {
    if (!keys) return false;
    const at = now().toISOString();
    const body = archiveOf(messages, { at, visible });
    if (!body) return false;
    const id = newId();
    const enc = sealArchive(keys.versions.get(keys.current).chatKey, { userId, chatId: id, keyVersion: keys.current }, body);
    await rest.post("assistant_chat_archive", { id, user_id: userId, key_version: keys.current, enc: toB64(enc) });
    history?.unshift(body);
    return true;
  }
  async function loadHistory() {
    if (history || !keys) return history || [];
    const rows = await rest.get(`assistant_chat_archive?user_id=eq.${userId}&select=id,key_version,enc,created_at&order=created_at.desc&limit=${ARCHIVE_SEARCHED}`);
    history = (rows || []).map((r) => {
      const v = keys.versions.get(r.key_version);
      try { return v ? cleanArchive(openArchive(v.chatKey, fromB64(r.enc), { userId, chatId: r.id, keyVersion: r.key_version })) : null; } catch { return null; }
    }).filter(Boolean);
    return history;
  }
  async function forgetHistory() {
    await rest.del(`assistant_chat_archive?user_id=eq.${userId}`);
    history = [];
    return { ok: true };
  }
  async function recall(about, { access = {}, past = true } = {}) {
    if (!cache.loaded || !keys) await load({ prompt: true });
    const chats = past ? await loadHistory().catch(() => []) : null;
    return recallText({ facts: cache, chats, about, access });
  }

  // ── Letting Liv's server open this memory (off unless turned on here) ──
  async function serverAccess() {
    const rows = await rest.get(`assistant_server_access?user_id=eq.${userId}&select=key_version,created_at&limit=1`);
    return rows?.[0] || null;
  }
  // serverPub: { boxPub, kemPub } bytes, from the liv-memory function.
  async function allowServer(serverPub) {
    const k = await unlock();
    if (!k) return { ok: false, message: "Unlock Liv's memory with Face ID first." };
    const wrapped = wrapServerAccess(serverPub, { userId, versions: k.versions });
    await rest.del(`assistant_server_access?user_id=eq.${userId}`);
    await rest.post("assistant_server_access", { user_id: userId, key_version: k.current, wrapped: toB64(wrapped) });
    return { ok: true };
  }
  async function stopServer() {
    await rest.del(`assistant_server_access?user_id=eq.${userId}`);
    return { ok: true };
  }

  // #29: a reply Liv finished while the app was away (an assistant_inbox row) →
  // its events, or null when locked / it doesn't open here.
  function openAwayReply(row) {
    const v = keys?.versions.get(row?.key_version);
    if (!v || typeof row?.sealed !== "string") return null;
    try { return openAway(v, fromB64(row.sealed), { awayId: row.ref, userId, keyVersion: row.key_version }); } catch { return null; }
  }

  return {
    openAwayReply,
    unlock, load, addPersonal, editPersonal, forgetPersonal, addHousehold, editHousehold, forgetHousehold,
    matching, saveChat, loadChat,
    addMany, archiveChat, loadHistory, forgetHistory, recall, serverAccess, allowServer, stopServer,
    get facts() { return cache; },
    get unlocked() { return Boolean(keys); },
    get warning() { return keyWarning; },
  };
}

// The memory tool specs live in assistant-memory-tools.js (no crypto imports, so the
// gateway bundle stays small).
export { MEMORY_TOOLS } from "./assistant-memory-tools.js";
