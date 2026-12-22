import { describe, it, expect } from "vitest";
import { eventDisplayColor, eventsWithoutCalendar, noCalendarSummary, moveEventsWithoutCalendar, showOnlyPatch, showAllPatch, anyRowOff } from "../calendar/sidebar.js";

const sources = [{ id: "ug", color: "#0b8043" }, { id: "jamie", color: "#4285f4" }];

describe("calendar sidebar (Alex, 2026-12-08)", () => {
  it("colours an event by its calendar, not the colour it was saved with", () => {
    expect(eventDisplayColor({ color: "#e91e63", calendarId: "ug" }, sources[0], "#000")).toBe("#0b8043");
    expect(eventDisplayColor({ color: "#e91e63" }, undefined, "#000")).toBe("#e91e63");
    expect(eventDisplayColor({}, undefined, "#000")).toBe("#000");
  });

  it("finds events whose calendar is gone or missing", () => {
    const events = [{ id: "a", calendarId: "ug" }, { id: "b", calendarId: "gone", color: "#e91e63" }, { id: "c", calendarId: null, color: "#e91e63" }, { id: "d", calendarId: "gone", color: "#4285f4" }];
    expect(eventsWithoutCalendar(events, sources).map((e) => e.id)).toEqual(["b", "c", "d"]);
    expect(noCalendarSummary(events, sources, "#000")).toEqual({ count: 3, color: "#e91e63", missing: 2 });
    expect(noCalendarSummary([{ id: "a", calendarId: "ug" }], sources, "#000")).toBeNull();
  });

  it("moves calendar-less events into a calendar, leaving the rest alone", () => {
    const events = [{ id: "a", calendarId: "ug", color: "#0b8043" }, { id: "b", calendarId: "gone", color: "#e91e63" }];
    const out = moveEventsWithoutCalendar(events, sources, { id: "jamie", color: "#4285f4" });
    expect(out[0]).toBe(events[0]);
    expect(out[1]).toMatchObject({ calendarId: "jamie", color: "#4285f4" });
  });

  it("show only one calendar turns every other row off", () => {
    const p = showOnlyPatch({ calendars: [{ id: "g", enabled: true }], planCalendars: [{ id: "ug", enabled: false }, { id: "jamie", enabled: true }], layers: ["household"] }, { kind: "calendar", id: "ug" });
    expect(p.calendars.map((c) => c.enabled)).toEqual([false]);
    expect(p.planCalendars.map((c) => c.enabled)).toEqual([true, false]);
    expect(Object.values(p.planHiddenSources).every(Boolean)).toBe(true);
    expect(p.layersOff).toEqual(["household"]);
  });

  it("show only an app row or a layer keeps just that one", () => {
    const o = showOnlyPatch({ planCalendars: [{ id: "ug", enabled: true }], layers: ["household"] }, { kind: "overlay", id: "birthday" });
    expect(o.planHiddenSources.birthday).toBe(false);
    expect(o.planHiddenSources.eat).toBe(true);
    expect(o.planCalendars[0].enabled).toBe(false);
    const l = showOnlyPatch({ planCalendars: [{ id: "ug" }], layers: ["household", "business"] }, { kind: "layer", id: "household" });
    expect(l.layersOn).toEqual(["household"]);
    expect(l.layersOff).toEqual(["business"]);
  });

  it("show all turns everything back on", () => {
    const state = { calendars: [{ id: "g", enabled: false }], planCalendars: [{ id: "ug", enabled: false }], planHiddenSources: { eat: true } };
    expect(anyRowOff(state)).toBe(true);
    const p = showAllPatch(state);
    expect(anyRowOff({ ...p })).toBe(false);
  });
});
