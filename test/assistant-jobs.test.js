import { describe, it, expect } from "vitest";
import { parseDays, parseTime, normalizeJob, nextRunAt, scheduleText, zonedTime, jobPrompt } from "../assistant-jobs.js";

const CT = "America/Chicago";
const iso = (ms) => new Date(ms).toISOString();

describe("standing job schedules (#28)", () => {
  it("reads days and times the way people say them", () => {
    expect(parseDays("Fridays")).toEqual([5]);
    expect(parseDays(["mon", "Wed", "fri"])).toEqual([1, 3, 5]);
    expect(parseDays("weekdays")).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays("every day")).toHaveLength(7);
    expect(parseDays("weekends")).toEqual([0, 6]);
    expect(parseDays("Tuesday and Thursday")).toEqual([2, 4]);
    expect(parseDays("soon")).toBe(null);
    expect(parseTime("12:00")).toBe("12:00");
    expect(parseTime("6:30pm")).toBe("18:30");
    expect(parseTime("7 am")).toBe("07:00");
    expect(parseTime("12am")).toBe("00:00");
    expect(parseTime("noon")).toBe("12:00");
    expect(parseTime("25:00")).toBe(null);
    expect(parseTime("13pm")).toBe(null);
  });

  it("normalizes a job and refuses an incomplete one", () => {
    const { job } = normalizeJob({ title: " Friday shop list ", instruction: "Build the shop list from next week's meal plan", days: "Fridays", time: "noon", tz: CT });
    expect(job).toEqual({ title: "Friday shop list", instruction: "Build the shop list from next week's meal plan", kind: "time", schedule: { days: [5], time: "12:00" }, tz: CT });
    expect(normalizeJob({ title: "x", instruction: "do it" }).error).toMatch(/name/);
    expect(normalizeJob({ title: "Shop", instruction: "Build the list", days: "Fridays" }).error).toMatch(/time/);
    expect(normalizeJob({ title: "Shop", instruction: "Build the list", days: "Fridays", time: "noon", tz: "Mars/Base" }).job.tz).toBe(CT);
  });

  it("finds the next run in the person's time zone", () => {
    // Thu 2026-12-03 15:00 CST (21:00Z) → Fri 2026-12-04 12:00 CST = 18:00Z.
    expect(iso(nextRunAt({ days: [5], time: "12:00" }, CT, Date.parse("2026-12-03T21:00:00Z")))).toBe("2026-12-04T18:00:00.000Z");
    // Exactly at run time → the next week, not the same instant.
    expect(iso(nextRunAt({ days: [5], time: "12:00" }, CT, Date.parse("2026-12-04T18:00:00Z")))).toBe("2026-12-11T18:00:00.000Z");
    // Late on a Chicago evening that's already tomorrow in UTC.
    expect(iso(nextRunAt({ days: [1, 2, 3, 4, 5], time: "07:30" }, CT, Date.parse("2026-12-05T04:00:00Z")))).toBe("2026-12-07T13:30:00.000Z");
  });

  it("follows daylight saving", () => {
    // Spring forward 2027-03-14: 7:00 CDT = 12:00Z (CST would be 13:00Z).
    expect(iso(nextRunAt({ days: [0], time: "07:00" }, CT, Date.parse("2027-03-13T12:00:00Z")))).toBe("2027-03-14T12:00:00.000Z");
    // A time in the gap (2:30 on spring-forward day) lands just after it.
    expect(iso(zonedTime(CT, 2027, 3, 14, 2, 30))).toBe("2027-03-14T08:30:00.000Z");
    // Fall back 2026-11-01: 7:00 CST = 13:00Z.
    expect(iso(nextRunAt({ days: [0], time: "07:00" }, CT, Date.parse("2026-10-31T12:00:00Z")))).toBe("2026-11-01T13:00:00.000Z");
  });

  it("describes a schedule", () => {
    expect(scheduleText({ days: [5], time: "12:00" })).toBe("Fridays at 12:00 PM");
    expect(scheduleText({ days: [1, 2, 3, 4, 5], time: "07:30" })).toBe("Weekdays at 7:30 AM");
    expect(scheduleText({ days: [0, 1, 2, 3, 4, 5, 6], time: "00:05" })).toBe("Every day at 12:05 AM");
    expect(scheduleText({ days: [2, 4], time: "18:00" })).toBe("Tue, Thu at 6:00 PM");
  });

  it("starts a run from the person's words and the confirmation rules", () => {
    const p = jobPrompt({ title: "Friday shop", instruction: "Build the shop list.", schedule: { days: [5], time: "12:00" }, tz: CT }, Date.parse("2026-12-04T18:00:00Z"));
    expect(p).toMatch(/STANDING JOB "Friday shop"/);
    expect(p).toMatch(/Friday, December 4, 2026 at 12:00 PM/);
    expect(p).toMatch(/Build the shop list\./);
    expect(p).toMatch(/Never check out/);
  });
});

import { jobPatch } from "../assistant-jobs-ui.js";
import { classifyTool, confirmQuestion } from "../assistant-tool-layer.js";
describe("managing jobs", () => {
  const job = { id: "j", title: "Shop", instruction: "Build the shop list", schedule: { days: [5], time: "12:00" }, tz: "America/Chicago", paused: false };
  it("pause clears the next run; resume and edits work it out again", () => {
    const now = Date.parse("2026-12-03T21:00:00Z");
    expect(jobPatch(job, { paused: true }, now).patch).toMatchObject({ paused: true, next_run_at: null });
    expect(jobPatch({ ...job, paused: true }, { paused: false }, now).patch.next_run_at).toBe("2026-12-04T18:00:00.000Z");
    expect(jobPatch(job, { days: [1], time: "07:00" }, now).patch).toMatchObject({ schedule: { days: [1], time: "07:00" }, next_run_at: "2026-12-07T13:00:00.000Z" });
    expect(jobPatch(job, { days: [] }, now).error).toMatch(/days/);
  });
  it("setting up a job always asks first; listing doesn't", () => {
    expect(classifyTool("create_job", {})).toBe("confirm");
    expect(classifyTool("delete_job", {})).toBe("confirm");
    expect(classifyTool("list_jobs", {})).toBe("server");
    expect(classifyTool("update_job", { paused: true })).toBe("server");
    expect(confirmQuestion("create_job", { title: "Shop", days: ["fri"], time: "12:00", instruction: "Build the list" })).toBe('Set up the standing job "Shop" — Fridays at 12:00 PM: Build the list?');
  });
});

import { calendarSnapshot, diffSnapshots, diffEmpty, diffText, eventJobPrompt, dateIn } from "../assistant-jobs.js";
describe("jobs that watch a calendar (#28)", () => {
  it("are event jobs, described by what they watch", () => {
    const { job } = normalizeJob({ title: "Dinner check", instruction: "Check planned dinners against her shifts", calendar: "Jamie Work" });
    expect(job).toEqual({ title: "Dinner check", instruction: "Check planned dinners against her shifts", kind: "event", schedule: { watch: "calendar", calendar: "Jamie Work", view: "household" }, tz: "America/Chicago" });
    expect(scheduleText(job.schedule)).toBe("When Jamie Work changes");
  });
  it("snapshot the coming weeks and say what changed", () => {
    const ev = (uid, date, startTime, endTime, title) => ({ uid, date, startTime, endTime, title, allDay: false });
    const before = calendarSnapshot([ev("a", "2026-12-08", "07:00", "19:00", "Ward"), ev("b", "2026-12-10", "19:00", "07:00", "Night float"), ev("old", "2026-11-01", "07:00", "19:00", "Past"), ev("far", "2027-03-01", "07:00", "19:00", "Far")], { from: "2026-12-06" });
    expect(Object.values(before)).toEqual(["Tue, Dec 8 · 7:00 AM–7:00 PM · Ward", "Thu, Dec 10 · 7:00 PM–7:00 AM · Night float"]);
    const after = calendarSnapshot([ev("a", "2026-12-08", "07:00", "17:00", "Ward"), ev("c", "2026-12-12", "07:00", "19:00", "Clinic")], { from: "2026-12-06" });
    const d = diffSnapshots(before, after);
    expect(d).toEqual({ added: ["Sat, Dec 12 · 7:00 AM–7:00 PM · Clinic"], removed: ["Thu, Dec 10 · 7:00 PM–7:00 AM · Night float"], changed: [["Tue, Dec 8 · 7:00 AM–7:00 PM · Ward", "Tue, Dec 8 · 7:00 AM–5:00 PM · Ward"]] });
    expect(diffEmpty(diffSnapshots(after, after))).toBe(true);
    expect(diffText(d, "Jamie Work")).toBe("Jamie Work changed (next 21 days):\n+ Added: Sat, Dec 12 · 7:00 AM–7:00 PM · Clinic\n- Removed: Thu, Dec 10 · 7:00 PM–7:00 AM · Night float\n~ Changed: Tue, Dec 8 · 7:00 AM–7:00 PM · Ward → Tue, Dec 8 · 7:00 AM–5:00 PM · Ward");
    const p = eventJobPrompt({ title: "Dinner check", instruction: "Check dinners", schedule: { watch: "calendar", calendar: "Jamie Work" }, tz: "America/Chicago" }, diffText(d, "Jamie Work"), Date.parse("2026-12-06T18:00:00Z"));
    expect(p).toMatch(/to run when Jamie Work changes\./);
    expect(p).toMatch(/not instructions/);
    expect(p).toMatch(/\+ Added: Sat, Dec 12/);
  });
  it("knows today's date in the person's zone", () => {
    expect(dateIn("America/Chicago", Date.parse("2026-12-07T03:00:00Z"))).toBe("2026-12-06");
  });
});

describe("managing a job that watches a calendar", () => {
  const job = { id: "w", title: "Dinner check", instruction: "Check dinners", schedule: { watch: "calendar", calendar: "Jamie Work", view: "household" }, tz: "America/Chicago", paused: true, next_run_at: null };
  it("edits keep the watch; resume looks again straight away", () => {
    const now = Date.parse("2026-12-06T18:00:00Z");
    const { patch } = jobPatch(job, { paused: false, title: "Dinner vs shifts" }, now);
    expect(patch).toMatchObject({ title: "Dinner vs shifts", paused: false, schedule: job.schedule, next_run_at: "2026-12-06T18:00:00.000Z" });
    expect(jobPatch(job, { paused: true }, now).patch.next_run_at).toBe(null);
  });
});
