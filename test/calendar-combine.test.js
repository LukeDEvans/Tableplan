import { describe, it, expect } from "vitest";
import { combineFeedEvents, uncombineEvent, linkState, defaultLinkLabel, hasFutureEvents } from "../calendar/combine.js";

const ev = (uid, date, s, e, title = "Peds Hospitalist") => ({ uid, title, date, startTime: s, endTime: e, allDay: false });

describe("combined calendars (Luke, 2026-12-02)", () => {
  it("shows a shift found in two links once", () => {
    const out = combineFeedEvents([
      { linkId: "a", label: "AMiON 7.1500", events: [ev("x1", "2026-12-03", "13:00", "17:00")] },
      { linkId: "b", label: "AMiON 7.1260", events: [ev("y9", "2026-12-03", "13:00", "17:00", "  peds  hospitalist ")] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].conflict).toBeUndefined();
    expect(out[0].uid).toBe("a~x1");
  });
  it("keeps both copies when the links disagree, marked and named", () => {
    const out = combineFeedEvents([
      { linkId: "a", label: "AMiON 7.1500", events: [ev("x1", "2026-12-04", "13:00", "17:00")] },
      { linkId: "b", label: "AMiON 7.1260", events: [ev("y1", "2026-12-04", "13:00", "18:00")] },
    ]);
    expect(out).toHaveLength(2);
    expect(out.every((e) => e.conflict)).toBe(true);
    expect(out[0].notes).toContain("also 1–6p (AMiON 7.1260)");
    expect(out[1].notes).toContain("from AMiON 7.1260");
    expect(out[0].title).toBe("⚠ Peds Hospitalist");
    // Re-combining from the cache gives the same result, not doubled marks.
    const back = out.map(uncombineEvent);
    expect(back[0]).toMatchObject({ uid: "x1", title: "Peds Hospitalist", notes: "" });
    const again = combineFeedEvents([{ linkId: "a", label: "AMiON 7.1500", events: [back[0]] }, { linkId: "b", label: "AMiON 7.1260", events: [back[1]] }]);
    expect(again.map((e) => [e.uid, e.title, e.notes])).toEqual(out.map((e) => [e.uid, e.title, e.notes]));
  });
  it("leaves different shifts alone", () => {
    const out = combineFeedEvents([
      { linkId: "a", label: "A", events: [ev("1", "2026-12-05", "07:00", "11:00"), ev("2", "2026-12-05", "13:00", "17:00")] },
      { linkId: "b", label: "B", events: [ev("3", "2026-12-06", "13:00", "17:00")] },
    ]);
    expect(out).toHaveLength(3);
    expect(out.some((e) => e.conflict)).toBe(false);
  });
  it("marks a link Ended after 3 failing days or with nothing ahead", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(linkState({ failingSince: now - 2 * 86400000 }, { now })).toBe("failing");
    expect(linkState({ failingSince: now - 3 * 86400000 }, { now })).toBe("ended");
    expect(linkState({ okAt: now, lastEvents: [ev("1", "2026-12-01", "13:00", "17:00")] }, { now, today: "2026-12-10" })).toBe("ended");
    expect(linkState({ okAt: now, lastEvents: [ev("1", "2026-12-12", "13:00", "17:00")] }, { now, today: "2026-12-10" })).toBe("ok");
    expect(hasFutureEvents([], "2026-12-10")).toBe(false);
  });
  it("names links readably", () => {
    expect(defaultLinkLabel("https://www.amion.com/cgi-bin/ocs?Vcal=7.1500&Lo=x")).toBe("AMiON 7.1500");
    expect(defaultLinkLabel("https://calendar.school.org/feed.ics")).toBe("calendar.school.org");
    expect(defaultLinkLabel("nope", 2)).toBe("Link 3");
  });
});
