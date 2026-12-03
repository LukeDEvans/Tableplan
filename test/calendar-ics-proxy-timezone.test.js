// The iPhone app (capacitor://localhost) takes icsProxyUrl's /api/ branch, which the
// native fetch shim sends on to the deployed function. That branch dropped the
// viewer's zone, so the UTC function returned AMiON shifts six hours late (a 1–5p
// shift showed 7–11p, 2026-12-02). Both branches must carry it.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePlanIcs } from "../calendar/ics.mjs";
import { nativeApiPath } from "../native-bridge.js";

const ICS = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nSUMMARY:Shift\nDTSTART:20261203T190000Z\nDTEND:20261203T230000Z\nEND:VEVENT\nEND:VCALENDAR";

describe("AMiON times on the iPhone", () => {
  it("both icsProxyUrl routes send the viewer's zone", () => {
    const src = readFileSync(join(__dirname, "..", "app.js"), "utf8");
    const fn = src.slice(src.indexOf("function icsProxyUrl("), src.indexOf("async function fetchOnePlanCalendar("));
    const returns = fn.match(/return `[^`]*ics-proxy[^`]*`/g) || [];
    expect(returns.length).toBe(2);
    for (const r of returns) expect(r).toContain("${tzParam}");
  });
  it("the native rewrite keeps the zone on the way to the function", () => {
    expect(nativeApiPath("/api/ics-proxy?url=x&tz=America%2FChicago")).toBe("/.netlify/functions/ics-proxy?url=x&tz=America%2FChicago");
  });
  it("with the zone, a 19:00Z shift reads 1–5p in Minneapolis", () => {
    const [e] = parsePlanIcs(ICS, { timeZone: "America/Chicago" });
    expect([e.startTime, e.endTime]).toEqual(["13:00", "17:00"]);
  });
});
