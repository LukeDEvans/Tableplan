import { describe, it, expect, vi } from "vitest";
import { shouldPush, isRepeat, alertWords, placesOf, clean } from "../supabase/functions/weather-alerts/pick.js";
import { alertPlaces, createWeatherAlertsStore, placesSignature } from "../weather-alerts-sync.js";

const later = new Date(Date.now() + 6 * 3600000).toISOString();
const alert = (over = {}) => ({ id: "urn:a1", status: "Actual", messageType: "Alert", event: "Winter Storm Warning", severity: "Severe", ends: later, ...over });

describe("which alerts push", () => {
  it("pushes warnings by default, not advisories or statements", () => {
    expect(shouldPush(alert(), "warnings")).toBe(true);
    expect(shouldPush(alert({ event: "Wind Chill Warning" }), "warnings")).toBe(true);
    expect(shouldPush(alert({ event: "Winter Weather Advisory", severity: "Moderate" }), "warnings")).toBe(false);
    expect(shouldPush(alert({ event: "Winter Storm Watch", severity: "Moderate" }), "warnings")).toBe(false);
    expect(shouldPush(alert({ event: "Special Weather Statement" }), "all")).toBe(false);
  });
  it("pushes watches and advisories when asked for all", () => {
    expect(shouldPush(alert({ event: "Winter Storm Watch" }), "all")).toBe(true);
    expect(shouldPush(alert({ event: "Cold Weather Advisory" }), "all")).toBe(true);
  });
  it("pushes anything NWS rates Extreme", () => {
    expect(shouldPush(alert({ event: "Extreme Cold Something", severity: "Extreme" }), "warnings")).toBe(true);
  });
  it("never pushes tests, exercises, cancellations, ended alerts, or when off", () => {
    expect(shouldPush(alert({ status: "Test" }), "all")).toBe(false);
    expect(shouldPush(alert({ status: "Exercise" }), "all")).toBe(false);
    expect(shouldPush(alert({ messageType: "Cancel" }), "all")).toBe(false);
    expect(shouldPush(alert({ ends: new Date(Date.now() - 60000).toISOString() }), "all")).toBe(false);
    expect(shouldPush(alert(), "off")).toBe(false);
  });
  it("doesn't push an update of an alert already sent, unless it changes the event", () => {
    const sent = new Set(["urn:a1"]);
    const events = new Map([["urn:a1", "Winter Storm Warning"]]);
    expect(isRepeat(alert({ id: "urn:a2", messageType: "Update", references: [{ identifier: "urn:a1" }] }), sent, events)).toBe(true);
    expect(isRepeat(alert({ id: "urn:a2", event: "Blizzard Warning", references: [{ identifier: "urn:a1" }] }), sent, events)).toBe(false);
    expect(isRepeat(alert({ id: "urn:a3" }), sent, events)).toBe(false);
  });
});

describe("what the notification says", () => {
  it("names the event, place and end time", () => {
    const w = alertWords(alert({ ends: "2026-12-12T00:00:00Z" }), "Minneapolis", "America/Chicago");
    expect(w.title).toBe("Winter Storm Warning");
    expect(w.body).toBe("Minneapolis · until Fri 6 PM");
  });
  it("says when a future alert starts", () => {
    const onset = new Date(Date.now() + 5 * 3600000).toISOString();
    expect(alertWords(alert({ onset }), "Home", "America/Chicago").body).toMatch(/^Home · from \w{3} \d/);
  });
  it("keeps only plain characters", () => {
    expect(clean("Warning <script>\n", 40)).toBe("Warning script");
  });
  it("reads at most five valid places, rounded", () => {
    const row = { places: [{ lat: 44.98123, lon: -93.26789, label: "Home" }, { lat: "x", lon: 1 }, ...Array.from({ length: 6 }, (_, i) => ({ lat: 40 + i, lon: -90 }))] };
    const p = placesOf(row);
    expect(p).toHaveLength(5);
    expect(p[0]).toEqual({ lat: 44.98, lon: -93.27, label: "Home", tz: "" });
  });
});

describe("the places the app sends", () => {
  it("puts the shown place first, rounds, dedupes, caps at five, and hides the phone's place name", () => {
    const here = { id: "current", isCurrentLocation: true, label: "Current location", latitude: 44.97771, longitude: -93.26501, timezone: "America/Chicago" };
    const saved = [{ id: "s1", label: "Duluth, MN", latitude: 46.7867, longitude: -92.1005 }, { id: "s2", label: "Same", latitude: 44.9801, longitude: -93.2689 }];
    const p = alertPlaces(here, saved);
    expect(p).toEqual([
      { id: "here", label: "Your area", lat: 44.98, lon: -93.27, tz: "America/Chicago" },
      { id: "s1", label: "Duluth", lat: 46.79, lon: -92.1, tz: "" }
    ]);
  });

  it("writes only when the places change or a day passes", async () => {
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => [] }));
    let t = 1_000_000;
    const s = createWeatherAlertsStore({ config: () => ({ baseUrl: "https://x", headers: {}, userId: "u1" }), storage, fetchImpl, now: () => t });
    const places = alertPlaces({ id: "a", label: "A", latitude: 1, longitude: 2 });
    expect(await s.syncPlaces(places)).toBe(true);
    expect(await s.syncPlaces(places)).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://x/rest/v1/live_weather_alerts?on_conflict=user_id");
    expect(JSON.parse(init.body)).toMatchObject({ user_id: "u1", places });
    t += 25 * 3600000;
    expect(await s.syncPlaces(places)).toBe(true);
    expect(await s.syncPlaces(alertPlaces({ id: "b", label: "B", latitude: 3, longitude: 4 }))).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("sends nothing when signed out, and keeps the level with the places", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => [{ level: "all" }] }));
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    const off = createWeatherAlertsStore({ config: () => null, fetchImpl, storage });
    expect(await off.syncPlaces([{ lat: 1, lon: 2 }])).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    const s = createWeatherAlertsStore({ config: () => ({ baseUrl: "https://x", headers: {}, userId: "u1" }), fetchImpl, storage });
    expect(await s.getLevel()).toBe("all");
    await s.setLevel("off");
    expect(JSON.parse(fetchImpl.mock.calls.at(-1)[1].body).level).toBe("off");
    expect(await s.getLevel()).toBe("off");
    expect(placesSignature([{ lat: 1, lon: 2, label: "A" }])).toBe("1,2,A");
  });
});
