// siri-link.js — the web side of "Siri, play … in Liv" and adding things by voice
// (SIRI_DESIGN.md; iOS: LivSiriPlugin.swift + LivSiriIntents.swift).
//
// Siri runs Liv's native code, often with the phone locked and this page asleep or
// not loaded at all. So:
//   • buildSiriSnapshot  what the native side needs to answer on its own — what to
//     resume, the queue behind it, and the names Siri can ask for. Written when the
//     app is left; read only by Liv's own native code on this phone.
//   • the inbox          things added by voice wait on the phone until this page
//     runs, then applySiriEntry files them with the same shapes the app writes.
//
// Pure: no DOM, no plugin calls, no app state.

import { weekStartFor } from "./week-shape.js";

export const SIRI_SNAPSHOT_VERSION = 1;
export const SIRI_LIMITS = Object.freeze({
  resume: 6, shows: 150, episodesPerShow: 6, stations: 60, books: 60, playlists: 60, songs: 60, textChars: 400_000,
});
export const SIRI_CALENDARS = Object.freeze({ personal: "Personal", household: "Household", business: "Business" });

const str = (v) => String(v ?? "").trim();
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const isUrl = (u) => /^(https?|file):\/\//i.test(str(u));

// A saved song (a recording or a provider's track) → what the phone looks up. The
// Apple Music id when it has one, else the title and artist to search for.
export function songSpec(song) {
  if (!song) return null;
  const title = str(song.title || song.workTitle);
  const ref = (song.providerRefs || []).find((r) => r?.provider === "applemusic" && r.externalId);
  const artist = str(song.artists?.[0]?.name || song.performers?.[0]?.name || song.composer?.name || song.composer);
  if (!ref && !title) return null;
  return { songId: ref ? str(ref.externalId) : "", title, artist, album: str(song.album) };
}

// The track the app's own music player expects, from what Siri started.
export function trackFromSiriSong(s) {
  const id = str(s?.songId);
  if (!id) return null;
  return {
    id: `applemusic:${id}`, title: str(s.title) || "Song", artists: s.artist ? [{ name: str(s.artist), role: "artist" }] : [],
    composer: null, album: str(s.album) || null, artworkUrl: str(s.artworkUrl) || null, provider: "applemusic",
    providerRefs: [{ provider: "applemusic", externalId: id }],
  };
}

export function episodeSpec(episode, show, progress = {}) {
  if (!episode?.id || !isUrl(episode.audioUrl)) return null;
  const p = progress[episode.id] || {};
  const pos = p.played ? 0 : num(p.position);
  return {
    id: String(episode.id), kind: "audio", url: str(episode.audioUrl), title: str(episode.title) || "Podcast",
    subtitle: str(show?.title) || "Podcast", startPosition: pos > 10 ? pos : 0,
  };
}

export function stationSpec(station) {
  const urls = (station?.streams || []).map((s) => str(s?.url || s)).filter(isUrl);
  if (!station?.id || !urls.length) return null;
  return { id: String(station.id), kind: "live", url: urls[0], urls, title: str(station.name) || "Radio", subtitle: str(station.category || station.programGroup) || "Live radio" };
}

// "Play <show>" picks up the episode under way (the one listened to last), else the
// newest unplayed, else the newest. "latest" is always the newest.
export function pickShowEpisode(episodes = [], progress = {}) {
  const newest = [...episodes].sort((a, b) => (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0));
  const started = newest
    .filter((e) => { const p = progress[e.id]; return p && !p.played && num(p.position) > 10; })
    .sort((a, b) => (Date.parse(progress[b.id].lastPlayedAt) || 0) - (Date.parse(progress[a.id].lastPlayedAt) || 0))[0];
  return { next: started || newest.find((e) => !progress[e.id]?.played) || newest[0] || null, latest: newest[0] || null, newest };
}

// input: { uid, views, tasksFree, playback: { voiceId, rate, speechSpeed }, resume: { title, items } | { title, songs, shuffle },
//          shows, progress, stations, books: [{ id, title, author, narrator, items }], ambient: [{ id, name, layer }],
//          playlists: [{ id, name, songs }] }
export function buildSiriSnapshot(input = {}, now = new Date()) {
  const L = SIRI_LIMITS;
  const progress = input.progress || {};
  let textLeft = L.textChars;
  const resumeItems = [];
  for (const it of (input.resume?.items || []).filter(Boolean).slice(0, L.resume)) {
    if (it.kind === "speech") {
      if (!it.text || it.text.length > textLeft) break; // keep the order: nothing after a gap
      textLeft -= it.text.length;
    }
    resumeItems.push(it);
  }
  const resumeSongs = (input.resume?.songs || []).map(songSpec).filter(Boolean).slice(0, L.songs);
  const shows = (input.shows || []).slice(0, L.shows).map((show) => {
    const { next, latest, newest } = pickShowEpisode((show.episodes || []).filter((e) => isUrl(e?.audioUrl)), progress);
    if (!next) return null;
    const keep = [...new Set([next, latest, ...newest.slice(0, L.episodesPerShow)])];
    return { id: String(show.id), title: str(show.title), next: String(next.id), latest: String(latest.id), episodes: keep.map((e) => episodeSpec(e, show, progress)) };
  }).filter((s) => s && s.title);
  const uniq = (list) => { const seen = new Set(); return list.filter((x) => x && !seen.has(x.id) && seen.add(x.id)); };
  return {
    v: SIRI_SNAPSHOT_VERSION,
    uid: str(input.uid),
    at: now.getTime(),
    // Personal first for whoever has it: the first is where things go when no calendar is named.
    calendars: Object.keys(SIRI_CALENDARS).filter((v) => (input.views || []).includes(v)).map((id) => ({ id, title: SIRI_CALENDARS[id] })),
    tasksFree: input.tasksFree === true, // household tasks: added without asking (the app owner's phone only)
    playback: { voiceId: str(input.playback?.voiceId), rate: num(input.playback?.rate) || 1, speechSpeed: num(input.playback?.speechSpeed) || 1 },
    resume: resumeItems.length ? { title: str(input.resume.title), items: resumeItems }
      : resumeSongs.length ? { title: str(input.resume.title), songs: resumeSongs } : null,
    shows,
    stations: uniq((input.stations || []).map(stationSpec)).slice(0, L.stations),
    books: (input.books || []).filter((b) => b?.id && b.items?.length).slice(0, L.books),
    ambient: (input.ambient || []).filter((a) => a?.id && a.layer),
    playlists: (input.playlists || []).map((p) => ({ id: str(p.id), name: str(p.name), songs: (p.songs || []).map(songSpec).filter(Boolean).slice(0, L.songs) }))
      .filter((p) => p.id && p.name && p.songs.length).slice(0, L.playlists),
  };
}

// Unchanged apart from when it was made → no need to write it again.
export const siriSnapshotFingerprint = (snap) => JSON.stringify({ ...snap, at: 0 });

// ── Added by voice ───────────────────────────────────────────────────────────

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_IDS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const dateKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Where a task due on `date` lives: its planner week and day; no date (or one gone
// by) → the backlog.
export function taskTarget(date, now = new Date()) {
  if (!DATE.test(str(date)) || date < dateKey(now)) return { backlog: true, weekKey: dateKey(weekStartFor(now)) };
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  return { backlog: false, weekKey: dateKey(weekStartFor(day)), dayId: DAY_IDS[day.getDay()] };
}

// "milk, eggs, and bread" → three items. Only commas split, so "mac and cheese" stays one.
export function splitGroceries(text) {
  const raw = str(text);
  if (!raw.includes(",")) return raw ? [raw] : [];
  return [...new Set(raw.split(",").map((s) => s.trim().replace(/^and\s+/i, "").trim()).filter(Boolean))];
}

// A clean inbox entry, or null when it can't be filed.
export function normalizeSiriEntry(e) {
  const id = str(e?.id);
  const type = str(e?.type);
  const title = str(e?.title).slice(0, 300);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id) || !title || !["event", "task", "grocery"].includes(type)) return null;
  const view = Object.hasOwn(SIRI_CALENDARS, str(e.view)) ? e.view : "personal";
  const base = { id, type, title, view, uid: str(e.uid) };
  if (type === "grocery") return { ...base, view: "household", items: splitGroceries(title) };
  const date = DATE.test(str(e.date)) ? str(e.date) : "";
  const time = TIME.test(str(e.startTime)) ? str(e.startTime) : "";
  const notes = str(e.notes).slice(0, 4000);
  if (type === "task") return { ...base, date, time, notes };
  if (!date) return null;
  const endDate = DATE.test(str(e.endDate)) && e.endDate > date ? str(e.endDate) : null;
  return { ...base, date, endDate, allDay: !time, startTime: time || null, endTime: time && TIME.test(str(e.endTime)) ? str(e.endTime) : null, location: str(e.location).slice(0, 500), notes };
}

export function siriEvent(entry, nowIso = new Date().toISOString()) {
  return {
    id: `plan-evt-siri-${entry.id}`, createdAt: nowIso, title: entry.title, date: entry.date, endDate: entry.endDate,
    allDay: entry.allDay, startTime: entry.startTime, endTime: entry.endTime, notes: entry.notes, location: entry.location,
    color: "#4285f4", calendarId: null,
  };
}

export function siriTask(entry, nowIso = new Date().toISOString()) {
  return { id: `task-siri-${entry.id}`, title: entry.title, notes: entry.notes, ...(entry.time ? { time: entry.time } : {}), done: false, createdAt: nowIso };
}
