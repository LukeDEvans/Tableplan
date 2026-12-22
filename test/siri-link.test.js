import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildSiriSnapshot, siriSnapshotFingerprint, songSpec, trackFromSiriSong, pickShowEpisode, taskTarget, splitGroceries, normalizeSiriEntry, siriEvent, siriTask, stationSpec } from "../siri-link.js";
import { parseWidgetUrl } from "../calendar/widget-snapshot.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const ep = (id, pubDate, extra = {}) => ({ id, title: `Episode ${id}`, audioUrl: `https://x.test/${id}.mp3`, pubDate, ...extra });
const ID = "0F1E2D3C-aaaa-bbbb-cccc-000000000001";

describe("what Siri answers from", () => {
  const show = { id: "s1", title: "The Rest Is History", episodes: [ep("a", "2026-12-01"), ep("c", "2026-12-20"), ep("b", "2026-12-10"), { id: "d", title: "no audio", pubDate: "2026-12-21" }] };

  it("plays the episode under way, else the newest unplayed; 'latest' is the newest", () => {
    expect(pickShowEpisode(show.episodes.slice(0, 3), {}).next.id).toBe("c");
    const progress = { c: { played: true }, a: { position: 300, lastPlayedAt: "2026-12-20T10:00:00Z" } };
    const p = pickShowEpisode(show.episodes.slice(0, 3), progress);
    expect([p.next.id, p.latest.id]).toEqual(["a", "c"]);
    expect(pickShowEpisode(show.episodes.slice(0, 3), { c: { played: true } }).next.id).toBe("b");
  });

  it("keeps an old episode under way even when it's past the newest few", () => {
    const many = { id: "s", title: "Long", episodes: Array.from({ length: 20 }, (_, i) => ep(`e${i}`, `2026-11-${String(i + 1).padStart(2, "0")}`)) };
    const snap = buildSiriSnapshot({ uid: "u", shows: [many], progress: { e0: { position: 99 } } });
    expect(snap.shows[0].next).toBe("e0");
    expect(snap.shows[0].episodes.find((e) => e.id === "e0").startPosition).toBe(99);
    expect(snap.shows[0].episodes.length).toBe(7);
  });

  it("drops what can't play, keeps the queue's order, and lists only this person's calendars", () => {
    const snap = buildSiriSnapshot({
      uid: "u", views: ["household", "other", "personal"], shows: [show, { id: "empty", title: "None", episodes: [] }],
      stations: [{ id: "r", name: "MPR", streams: [{ url: "https://r.test/1" }] }, { id: "r", name: "dup", streams: [{ url: "https://r.test/2" }] }, { id: "x", streams: [] }],
      resume: { title: "A", items: [{ id: "1", kind: "audio" }, { id: "2", kind: "speech", text: "" }, { id: "3", kind: "audio" }] },
      playlists: [{ id: "p", name: "Mix", songs: [{ title: "Song", performers: [{ name: "Band" }] }] }, { id: "q", name: "Empty", songs: [] }],
    });
    expect(snap.calendars.map((c) => c.id)).toEqual(["personal", "household"]);
    expect(snap.shows.map((s) => s.id)).toEqual(["s1"]);
    expect(snap.shows[0].episodes.map((e) => e.id)).not.toContain("d");
    expect(snap.stations).toHaveLength(1);
    expect(snap.resume.items.map((i) => i.id)).toEqual(["1"]); // nothing after a gap
    expect(snap.playlists).toEqual([{ id: "p", name: "Mix", songs: [{ songId: "", title: "Song", artist: "Band", album: "" }] }]);
  });

  it("lets only the owner's phone skip the household-task question", () => {
    expect(buildSiriSnapshot({ uid: "u" }).tasksFree).toBe(false);
    expect(buildSiriSnapshot({ uid: "u", tasksFree: "yes" }).tasksFree).toBe(false);
    expect(buildSiriSnapshot({ uid: "u", tasksFree: true }).tasksFree).toBe(true);
    expect(read("ios/App/App/LivSiriIntents.swift")).toMatch(/target\.id == "household", \(lib\.snap\["tasksFree"\] as\? Bool\) != true/);
  });

  it("isn't rewritten when only the time changed", () => {
    expect(siriSnapshotFingerprint(buildSiriSnapshot({ uid: "u" }, new Date(1)))).toBe(siriSnapshotFingerprint(buildSiriSnapshot({ uid: "u" }, new Date(9))));
  });

  it("round-trips a song through the app's own track shape", () => {
    const t = trackFromSiriSong({ songId: "123", title: "T", artist: "A" });
    expect(songSpec(t)).toEqual({ songId: "123", title: "T", artist: "A", album: "" });
    expect(trackFromSiriSong({ title: "no id" })).toBe(null);
    expect(stationSpec({ id: "1", streams: ["ftp://x"] })).toBe(null);
  });
});

describe("added by voice", () => {
  const now = new Date(2026, 11, 22, 9); // a Tuesday

  it("puts a task on its day of the right Saturday–Friday week, else in the backlog", () => {
    expect(taskTarget("2026-12-24", now)).toEqual({ backlog: false, weekKey: "2026-12-19", dayId: "thursday" });
    expect(taskTarget("2026-12-26", now)).toEqual({ backlog: false, weekKey: "2026-12-26", dayId: "saturday" });
    expect(taskTarget("", now).backlog).toBe(true);
    expect(taskTarget("2026-12-21", now).backlog).toBe(true);
  });

  it("splits groceries on commas only", () => {
    expect(splitGroceries("milk, eggs, and bread")).toEqual(["milk", "eggs", "bread"]);
    expect(splitGroceries("mac and cheese")).toEqual(["mac and cheese"]);
  });

  it("refuses what it can't file and never trusts a bad date, time or view", () => {
    expect(normalizeSiriEntry({ id: ID, type: "event", title: "Dentist" })).toBe(null); // no date
    expect(normalizeSiriEntry({ id: ID, type: "delete", title: "x" })).toBe(null);
    expect(normalizeSiriEntry({ id: "x", type: "task", title: "x" })).toBe(null);
    expect(normalizeSiriEntry({ id: ID, type: "task", title: "x", view: "toString", date: "soon", startTime: "25:00" })).toMatchObject({ view: "personal", date: "", time: "" });
    expect(normalizeSiriEntry({ id: ID, type: "grocery", title: "milk", view: "personal" }).view).toBe("household");
  });

  it("makes the same shapes the app saves, with ids that repeat safely", () => {
    const e = normalizeSiriEntry({ id: ID, type: "event", title: "Dentist", date: "2026-12-24", startTime: "14:00", endTime: "15:00", view: "household" });
    expect(siriEvent(e)).toMatchObject({ id: `plan-evt-siri-${ID}`, allDay: false, startTime: "14:00", endTime: "15:00", endDate: null, calendarId: null });
    expect(siriEvent(normalizeSiriEntry({ id: ID, type: "event", title: "Trip", date: "2026-12-24", endDate: "2026-12-26" }))).toMatchObject({ allDay: true, startTime: null, endDate: "2026-12-26" });
    expect(siriTask(normalizeSiriEntry({ id: ID, type: "task", title: "Call", startTime: "09:30" }))).toMatchObject({ time: "09:30", done: false });
  });
});

describe("the iPhone side", () => {
  const plugin = read("ios/App/App/LivSiriPlugin.swift");
  const intents = read("ios/App/App/LivSiriIntents.swift");
  const tts = read("ios/App/App/LivTtsPlugin.swift");

  it("registers every method the web code calls, on the shared players", () => {
    const registered = [...plugin.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((m) => m[1]).sort();
    expect(registered).toEqual(["ack", "adopted", "clear", "setSnapshot", "take"]);
    const vc = read("ios/App/App/MainViewController.swift");
    expect(vc).toMatch(/registerPluginInstance\(LivTtsPlugin\.shared\)/); // the one Siri plays on with no page loaded
    expect(vc).toMatch(/registerPluginInstance\(LivAmbientPlugin\.shared\)/);
    expect(vc).toMatch(/registerPluginInstance\(LivSiriPlugin\(\)\)/);
    const project = read("ios/App/App.xcodeproj/project.pbxproj");
    for (const f of ["LivSiriPlugin.swift", "LivSiriIntents.swift"]) expect(project.split(`${f} in Sources`).length).toBe(3);
  });

  it("keeps Siri's sound going while the page takes over", () => {
    for (const name of ["speak", "play", "stop"]) {
      const at = tts.indexOf(`@objc func ${name}(_ call`);
      expect(tts.slice(at, at + 1600)).toMatch(/siriHold/);
    }
  });

  it("asks before changing anything the household shares", () => {
    for (const name of ["LivCreateEventIntent", "LivCreateTaskIntent", "LivAddGroceriesIntent"]) {
      const at = intents.indexOf(`struct ${name}`);
      const body = intents.slice(at, intents.indexOf("\n}\n", at));
      expect(body, name).toMatch(/requestConfirmation/);
      expect(body, name).toMatch(/LivSiriSync\.add/);
      expect(body.indexOf("requestConfirmation"), name).toBeLessThan(body.indexOf("LivSiriSync.add"));
    }
  });

  it("sends an addition at once, and keeps it until the server says it's in", () => {
    const sync = plugin.slice(plugin.indexOf("enum LivSiriSync"), plugin.indexOf("// Songs Siri started on"));
    expect(sync.indexOf("LivSiriStore.add(entry)")).toBeLessThan(sync.indexOf("send(entry)")); // kept first
    expect(sync.indexOf("statusCode == 200")).toBeLessThan(sync.indexOf("LivSiriStore.ack([id])"));
    expect(sync).toMatch(/ShareTokenStore\.livAccount/);
  });

  it("opens a new email but never sends one", () => {
    expect(parseWidgetUrl("liv-widget://compose")).toMatchObject({ compose: true });
    expect(intents).not.toMatch(/sendDraft/);
  });
});
