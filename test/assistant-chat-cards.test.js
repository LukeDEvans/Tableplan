// Step 6a: app cards, Approve / Edit, typed answers, feedback, traces (assistant-chat-cards.js).
import { describe, it, expect } from "vitest";
import { splitCards, stripCards, editableFields, applyEdits, typedAnswer, feedbackRow, createTrace, traceLines } from "../assistant-chat-cards.js";

describe("app cards (#32)", () => {
  it("splits a reply into text and cards, dropping repeats", () => {
    const parts = splitCards("Here are two:\n[[recipe:r1]]\n[[recipe:r2]]\n[[recipe:r1]]\nEnjoy!");
    expect(parts.map((p) => p.kind === "card" ? `${p.type}:${p.id}` : p.text.trim())).toEqual(["Here are two:", "recipe:r1", "recipe:r2", "Enjoy!"]);
    expect(splitCards("plain text")).toEqual([{ kind: "text", text: "plain text" }]);
    expect(splitCards("[[nope:x]] stays")).toEqual([{ kind: "text", text: "[[nope:x]] stays" }]);
  });
  it("strips markers for speech and plain text", () => {
    expect(stripCards("Try this:\n[[recipe:r1]]\n\n\nIt's quick.")).toBe("Try this:\n\nIt's quick.");
  });
});

describe("Approve / Edit (#32)", () => {
  const input = { title: "Dentist", date: "2026-12-10", start_time: "9:00", view: "household", items: ["milk", "eggs"], event_id: "e1", servings: 4 };
  it("offers only the fields a person should change", () => {
    expect(editableFields(input).map((f) => [f.key, f.kind])).toEqual([["title", "text"], ["date", "date"], ["start_time", "time"], ["items", "list"], ["servings", "number"]]);
  });
  it("puts edits back with the same types", () => {
    expect(applyEdits(input, { title: "Dentist (Sophia)", items: "milk, oat milk", servings: "6", date: "" })).toEqual({ ...input, title: "Dentist (Sophia)", items: ["milk", "oat milk"], servings: 6 });
  });
  it("hears yes and no", () => {
    for (const t of ["yes", "Yep!", "go ahead", "OK."]) expect(typedAnswer(t)).toBe("yes");
    for (const t of ["no", "Cancel", "never mind"]) expect(typedAnswer(t)).toBe("no");
    expect(typedAnswer("yes but make it 10am")).toBe(null);
  });
});

describe("feedback (#37)", () => {
  const base = { request: "what's for dinner", reply: "Tacos", note: "wrong day", model: "claude-haiku-5-5" };
  it("keeps content only for the owner's own 👎", () => {
    expect(feedbackRow({ ...base, rating: "down", isOwner: true })).toEqual({ rating: "down", model: "claude-haiku-5-5", note: "wrong day", request: "what's for dinner", reply: "Tacos" });
    expect(feedbackRow({ ...base, rating: "down", isOwner: false })).toEqual({ rating: "down", model: "claude-haiku-5-5", note: null, request: null, reply: null });
    expect(feedbackRow({ ...base, rating: "up", isOwner: true }).request).toBe(null);
    expect(() => feedbackRow({ rating: "meh" })).toThrow();
  });
});

describe("traces (#38)", () => {
  it("adds up a reply's model calls, tools, cost and time", () => {
    const t = createTrace(1000);
    t.push({ type: "meta", model: "claude-sonnet-5-5", tier: "sonnet", reason: "auto" });
    t.push({ type: "tool_ran", name: "get_meal_plan" });
    t.push({ type: "usage", input_tokens: 3000, output_tokens: 200, cost_usd: 0.012 });
    t.push({ type: "tool_calls", calls: [{ name: "set_meal", confirm: true }] });
    t.push({ type: "usage", input_tokens: 3500, output_tokens: 100, cost_usd: 0.011 });
    const done = t.finish(3500);
    expect(done).toMatchObject({ model: "claude-sonnet-5-5", tools: ["get_meal_plan", "set_meal (asked)"], input: 6500, output: 300, ms: 2500, rounds: 2 });
    expect(traceLines(done)).toEqual([
      "Model: claude-sonnet-5-5 (sonnet, auto)", "Tools: get_meal_plan, set_meal (asked)",
      "Cost: $0.0230 · 6500 in / 300 out tokens · 2 model calls", "Time: 2.5 s",
    ]);
  });
});
