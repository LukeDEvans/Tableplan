import { describe, it, expect } from "vitest";
import { shortTime, shortTimeRange } from "../calendar/time-label.js";

describe("compact event times for the month day list", () => {
  it("shows the whole range (Luke, 2026-12-02)", () => {
    expect(shortTimeRange("13:00", "17:00")).toBe("1–5p");
    expect(shortTimeRange("09:30", "11:00")).toBe("9:30–11a");
    expect(shortTimeRange("11:00", "13:30")).toBe("11a–1:30p");
    expect(shortTimeRange("19:00", "07:00")).toBe("7p–7a"); // overnight shift
    expect(shortTimeRange("00:00", "01:00")).toBe("12–1a");
  });
  it("falls back to the start alone", () => {
    expect(shortTimeRange("13:00", "")).toBe("1p");
    expect(shortTimeRange("13:00", "13:00")).toBe("1p");
    expect(shortTimeRange("", "17:00")).toBe("");
    expect(shortTime("12:15")).toBe("12:15p");
  });
});
