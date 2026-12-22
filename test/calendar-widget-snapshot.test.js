import { describe, it, expect } from "vitest";
import { buildWidgetSnapshot, widgetItem, snapshotFingerprint, parseWidgetUrl, WIDGET_DAYS } from "../calendar/widget-snapshot.js";

const now = new Date(2026, 11, 3, 16, 30); // Thu Dec 3, local

describe("calendar widget snapshot", () => {
  it("covers today + 13 days and asks the calendar for that range", () => {
    let asked;
    const snap = buildWidgetSnapshot({ view: "personal", label: "Personal", now, eventsForRange: (s, e) => { asked = [s, e]; return []; } });
    expect(asked).toEqual(["2026-12-03", "2026-12-16"]);
    expect(snap.days).toHaveLength(WIDGET_DAYS);
    expect(snap.days[0]).toEqual({ d: "2026-12-03", items: [] });
    expect(snap.view).toBe("personal");
  });

  it("orders all-day first, then by start time, and keeps the range label", () => {
    const snap = buildWidgetSnapshot({
      view: "household", label: "Household", now,
      eventsForRange: () => [
        { id: "b", title: "Jamie shift", date: "2026-12-03", startTime: "13:00", endTime: "17:00", color: "#4285F4", source: "ical", calendarName: "Jamie Work" },
        { id: "a", title: "Robin swim", date: "2026-12-03", startTime: "09:30", endTime: "10:00", source: "personal" },
        { id: "c", title: "Holiday", date: "2026-12-03", allDay: true, source: "ical" },
      ],
    });
    const items = snap.days[0].items;
    expect(items.map((i) => i.t)).toEqual(["Holiday", "Robin swim", "Jamie shift"]);
    expect(items[2]).toMatchObject({ s: "13:00", e: "17:00", r: "1–5p", c: "#4285f4", k: "Jamie Work", a: false });
    expect(items[1].open).toBe(true);
    expect(items[2].open).toBeUndefined();
  });

  it("leaves meals, workouts, bills and finished tasks off", () => {
    expect(widgetItem({ title: "Tacos", source: "eat", date: "2026-12-03" })).toBeNull();
    expect(widgetItem({ title: "Run", source: "play" })).toBeNull();
    expect(widgetItem({ title: "Rent", source: "finance" })).toBeNull();
    expect(widgetItem({ title: "Call", source: "do", isTask: true, done: true })).toBeNull();
    expect(widgetItem({ title: "Call", source: "do", isTask: true, done: false, allDay: true })).toMatchObject({ task: true, a: true });
  });

  it("drops duplicates and days outside the window, and survives a throwing source", () => {
    const ev = { id: "x", title: "Dup", date: "2026-12-04", allDay: true, source: "personal" };
    const snap = buildWidgetSnapshot({ view: "p", now, eventsForRange: () => [ev, { ...ev }, { ...ev, date: "2027-01-01" }] });
    expect(snap.days[1].items).toHaveLength(1);
    const broken = buildWidgetSnapshot({ view: "p", now, eventsForRange: () => { throw new Error("no"); } });
    expect(broken.days.every((d) => d.items.length === 0)).toBe(true);
  });

  it("fingerprint ignores when it was made", () => {
    const a = buildWidgetSnapshot({ view: "p", now, eventsForRange: () => [] });
    const b = buildWidgetSnapshot({ view: "p", now: new Date(2026, 11, 3, 17, 0), eventsForRange: () => [] });
    expect(snapshotFingerprint(a)).toBe(snapshotFingerprint(b));
  });

  it("reads the widget's tap links", () => {
    expect(parseWidgetUrl("liv-widget://open?view=household&date=2026-12-03&event=abc")).toEqual({ view: "household", date: "2026-12-03", event: "abc" });
    expect(parseWidgetUrl("liv-widget://open?date=bad")).toEqual({ view: "", date: "", event: "" });
    expect(parseWidgetUrl("https://example.com")).toBeNull();
    expect(parseWidgetUrl("liv-widget://weather")).toEqual({ weather: true, view: "", date: "", event: "" });
    expect(parseWidgetUrl("liv-widget://clock")).toEqual({ clock: true, view: "", date: "", event: "" });
    expect(parseWidgetUrl("liv-widget://home")).toEqual({ home: true, view: "", date: "", event: "" });
    expect(parseWidgetUrl("liv-widget://liv")).toEqual({ liv: "chat", view: "", date: "", event: "" });
    expect(parseWidgetUrl("liv-widget://liv?mode=talk")).toEqual({ liv: "talk", view: "", date: "", event: "" });
  });
});
