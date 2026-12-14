// App control (decision 6) and quick commands (#35) — assistant-device-tools.js.
import { describe, it, expect } from "vitest";
import { parseQuickCommand, durationSeconds, alarmTime, pageFor, DEVICE_TOOLS } from "../assistant-device-tools.js";
import { classifyTool, agentToolSpecs } from "../assistant-tool-layer.js";
import { ASSISTANT_TOOLS } from "../assistant-tools.js";

describe("quick commands", () => {
  it("timers", () => {
    expect(parseQuickCommand("timer 10 minutes")).toEqual({ tool: "set_timer", input: { seconds: 600 } });
    expect(parseQuickCommand("Set a timer for 1 hour 30 minutes")).toEqual({ tool: "set_timer", input: { seconds: 5400 } });
    expect(parseQuickCommand("5 min timer for pasta")).toEqual({ tool: "set_timer", input: { seconds: 300, label: "Pasta" } });
    expect(parseQuickCommand("Hey Liv, timer 90 seconds please.")).toEqual({ tool: "set_timer", input: { seconds: 90 } });
  });
  it("alarms", () => {
    expect(parseQuickCommand("alarm 6:30am")).toEqual({ tool: "set_alarm", input: { time: "06:30" } });
    expect(parseQuickCommand("wake me up at 7")).toEqual({ tool: "set_alarm", input: { time: "07:00" } });
    expect(parseQuickCommand("set an alarm for 9:15 pm")).toEqual({ tool: "set_alarm", input: { time: "21:15" } });
  });
  it("pages, playback and the list", () => {
    expect(parseQuickCommand("open my receipts")).toEqual({ tool: "open_page", input: { page: "finance" } });
    expect(parseQuickCommand("show me the meal plan")).toEqual({ tool: "open_page", input: { page: "meal_plan" } });
    expect(parseQuickCommand("pause")).toEqual({ tool: "playback", input: { action: "pause" } });
    expect(parseQuickCommand("skip ahead")).toEqual({ tool: "playback", input: { action: "skip_forward" } });
    for (const t of ["next", "next episode", "play the next episode", "skip this one", "skip to the next one"]) expect(parseQuickCommand(t)).toEqual({ tool: "playback", input: { action: "next" } });
    expect(parseQuickCommand("skip")).toEqual({ tool: "playback", input: { action: "skip_forward" } });
    expect(parseQuickCommand("add milk and eggs to the list")).toEqual({ tool: "add_shopping_items", input: { items: ["milk", "eggs"] } });
  });
  it("leaves anything uncertain to Liv", () => {
    for (const t of ["what's for dinner", "plan next week", "open the pod bay doors", "timer", "alarm sometime", "pause the meal plan for a week", "add a dentist appointment"]) {
      expect(parseQuickCommand(t)).toBe(null);
    }
  });
});

describe("parsing helpers", () => {
  it("durations, alarm times and page words", () => {
    expect(durationSeconds("2h")).toBe(7200);
    expect(durationSeconds("1h30")).toBe(5400);
    expect(durationSeconds("soon")).toBe(0);
    expect(alarmTime("12am")).toBe("00:00");
    expect(alarmTime("12:05 pm")).toBe("12:05");
    expect(alarmTime("25:00")).toBe(null);
    expect(pageFor("the weather")).toBe("weather");
    expect(pageFor("narnia")).toBe(null);
  });
});

describe("app-control tools", () => {
  it("are device tools Liv can call, offered once", () => {
    const browseReads = ["browse_open", "browse_read", "browse_scroll", "browse_back", "browse_done"];
    for (const t of DEVICE_TOOLS) {
      if (t.name.startsWith("browse_")) {
        // Liv's own browser (step 6): only with the browser switch (iPhone + Settings).
        expect(classifyTool(t.name, {})).toBe("unknown");
        expect(classifyTool(t.name, {}, { browser: true })).toBe("device");
        expect(ASSISTANT_TOOLS.find((x) => x.name === t.name).access).toBe(browseReads.includes(t.name) ? "read" : "control");
        continue;
      }
      expect(classifyTool(t.name, {})).toBe("device");
      // home_status only reads the house (HOME_DESIGN.md); every other one acts.
      expect(ASSISTANT_TOOLS.find((x) => x.name === t.name).access).toBe(t.name === "home_status" ? "read" : "control");
    }
    expect(agentToolSpecs({}).some((t) => t.name.startsWith("browse_"))).toBe(false);
    expect(agentToolSpecs({ browser: true }).filter((t) => t.name.startsWith("browse_"))).toHaveLength(8);
    const names = agentToolSpecs({}).map((t) => t.name);
    expect(names.filter((n) => n === "set_timer")).toHaveLength(1);
  });
});
