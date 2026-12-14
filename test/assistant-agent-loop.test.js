// Liv's server-side agent loop and tool layer (AI_ASSISTANT_DESIGN.md step 2).
import { describe, it, expect } from "vitest";
import { runAgentLoop, mergeToolResults, createCollector, changeIdOf, forModel, MAX_ROUNDS, LAST_STEP_NOTE } from "../assistant-agent-loop.js";
import { classifyTool, agentToolSpecs, serverNeedsConfirm, DEVICE_TOOL_NAMES, SERVER_TOOL_NAMES, COVERED_BY_SERVER, toolRanLine } from "../assistant-tool-layer.js";
import { ASSISTANT_TOOLS } from "../assistant-tools.js";

const user = (t) => ({ role: "user", content: t });
const CID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function script(replies) {
  const seen = [];
  return { seen, callModel: async (convo) => { seen.push(convo); return replies.shift(); } };
}

describe("runAgentLoop", () => {
  it("runs server tools, feeds results back, and finishes with text", async () => {
    const events = [];
    const { callModel, seen } = script([
      { text: "", calls: [{ id: "t1", name: "get_shopping_list", input: {} }] },
      { text: "", calls: [{ id: "t2", name: "add_task", input: { title: "Call mom" } }] },
      { text: "Done — added it.", calls: [] },
    ]);
    const ran = [];
    const out = await runAgentLoop({
      messages: [user("add a task to call mom")], callModel, send: (e) => events.push(e),
      classify: (n, i) => classifyTool(n, i),
      runServerTool: async (name) => { ran.push(name); return { text: name === "add_task" ? `Added "Call mom". [change ${CID}]` : "Milk, eggs" }; },
    });
    expect(ran).toEqual(["get_shopping_list", "add_task"]);
    expect(out.handedOff).toBe(false);
    expect(out.rounds).toBe(3);
    expect(seen[2].at(-1).content[0]).toEqual({ type: "tool_result", tool_use_id: "t2", content: 'Added "Call mom".' });
    const ranEv = events.filter((e) => e.type === "tool_ran");
    expect(ranEv[1]).toMatchObject({ name: "add_task", change_id: CID, text: 'Added "Call mom".' });
    expect(events.find((e) => e.type === "transcript").messages).toHaveLength(4);
    expect(events.at(-1)).toEqual({ type: "done", stop_reason: "end_turn" });
  });

  it("hands device tools and confirmations back with the transcript so far", async () => {
    const events = [];
    const { callModel } = script([{ text: "On it.", calls: [
      { id: "a", name: "get_meal_plan", input: {} },
      { id: "b", name: "set_meal", input: { date: "2026-12-11", meal: "dinner", text: "Tacos" } },
      { id: "c", name: "set_timer", input: { minutes: 5 } },
    ] }]);
    const out = await runAgentLoop({
      messages: [user("tacos friday, and weather?")], callModel, send: (e) => events.push(e),
      classify: (n, i) => classifyTool(n, i), runServerTool: async () => ({ text: "Friday: nothing yet" }),
    });
    expect(out.handedOff).toBe(true);
    const tc = events.find((e) => e.type === "tool_calls");
    expect(tc.calls.map((c) => [c.name, c.confirm])).toEqual([["set_meal", true], ["set_timer", false]]);
    expect(tc.preamble).toBe("On it.");
    const tr = events.find((e) => e.type === "transcript");
    expect(tr.partial_results.map((r) => r.tool_use_id)).toEqual(["a"]);
    // The client merges its results in call order.
    const merged = mergeToolResults(tr.messages.at(-1), tr.partial_results, [
      { type: "tool_result", tool_use_id: "c", content: "Sunny" }, { type: "tool_result", tool_use_id: "b", content: "Set" },
    ]);
    expect(merged.content.map((r) => r.tool_use_id)).toEqual(["a", "b", "c"]);
  });

  it("answers unknown tools as errors and stops a runaway loop", async () => {
    const events = [];
    const loop = { text: "", calls: [{ id: "x", name: "launch_rockets", input: {} }] };
    const out = await runAgentLoop({
      messages: [user("hi")], callModel: async () => loop, send: (e) => events.push(e),
      classify: (n, i) => classifyTool(n, i), runServerTool: async () => ({ text: "" }), maxRounds: 3,
    });
    expect(out.rounds).toBe(3);
    expect(events.at(-1).stop_reason).toBe("max_rounds");
  });

  it("tells Liv on the last round to act or answer, without changing the transcript", async () => {
    const seen = [];
    const events = [];
    const callModel = async (convo) => { seen.push(convo); return seen.length < MAX_ROUNDS ? { text: "", calls: [{ id: `r${seen.length}`, name: "list_tasks", input: {} }] } : { text: "Here's what I found.", calls: [] }; };
    const out = await runAgentLoop({ messages: [user("plan it")], callModel, send: (e) => events.push(e), classify: (n, i) => classifyTool(n, i), runServerTool: async () => ({ text: "ok" }) });
    expect(MAX_ROUNDS).toBe(8);
    const lastBlock = (c) => (Array.isArray(c.at(-1).content) ? c.at(-1).content.at(-1) : null);
    expect(seen.slice(0, -1).every((c) => lastBlock(c)?.text !== LAST_STEP_NOTE)).toBe(true);
    expect(lastBlock(seen.at(-1))).toEqual({ type: "text", text: LAST_STEP_NOTE });
    expect(out.rounds).toBe(MAX_ROUNDS);
    expect(JSON.stringify(out.messages)).not.toContain("Last step");
    expect(events.at(-1).stop_reason).not.toBe("max_rounds");
  });

  it("turns a failing tool into an error result instead of crashing", async () => {
    const events = [];
    const { callModel, seen } = script([{ text: "", calls: [{ id: "t", name: "list_tasks", input: {} }] }, { text: "Sorry.", calls: [] }]);
    await runAgentLoop({ messages: [user("tasks?")], callModel, send: (e) => events.push(e), classify: (n, i) => classifyTool(n, i), runServerTool: async () => { throw new Error("boom"); } });
    expect(seen[1].at(-1).content[0].is_error).toBe(true);
  });
});

describe("tool layer", () => {
  it("asks first for deletes and shared Household edits (decision 18)", () => {
    expect(serverNeedsConfirm("delete_task", {})).toBe(true);
    expect(serverNeedsConfirm("add_shopping_items", { items: ["milk"] })).toBe(true);
    expect(serverNeedsConfirm("set_meal", {})).toBe(true);
    expect(serverNeedsConfirm("add_event", {})).toBe(false);
    expect(serverNeedsConfirm("add_event", { view: "household" })).toBe(true);
    expect(serverNeedsConfirm("add_watch_item", {})).toBe(true);
    expect(serverNeedsConfirm("add_watch_item", { view: "personal" })).toBe(false);
    expect(serverNeedsConfirm("undo_change", {})).toBe(false);
  });
  it("never offers the same job twice, and keeps gated device tools gated", () => {
    const names = agentToolSpecs({}).map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const old of Object.keys(COVERED_BY_SERVER)) {
      if (!SERVER_TOOL_NAMES.has(old)) expect(names).not.toContain(old);
      expect(SERVER_TOOL_NAMES.has(COVERED_BY_SERVER[old])).toBe(true);
    }
    expect(names).not.toContain("search_mail");
    expect(agentToolSpecs({ mail: true }).map((t) => t.name)).toContain("search_mail");
    expect(classifyTool("search_mail", {}, {})).toBe("unknown");
    expect(names).not.toContain("liv_health");
    expect(names).not.toContain("list_improvements");
  });
  it("keeps every old client tool somewhere", () => {
    for (const t of ASSISTANT_TOOLS) expect(DEVICE_TOOL_NAMES.has(t.name) || t.name in COVERED_BY_SERVER).toBe(true);
  });
  it("gives every spec a JSON Schema", () => {
    for (const t of agentToolSpecs({ mail: true, finance: true })) expect(t.input_schema?.type).toBe("object");
  });
  it("keeps reads quiet in the chat", () => {
    expect(toolRanLine("get_shopping_list", "Milk")).toBe(null);
    expect(toolRanLine("add_task", "Added \"X\".\nmore")).toBe("Added \"X\".");
  });
});

describe("helpers", () => {
  it("pulls the change id off a tool result", () => {
    expect(changeIdOf(`Done. [change ${CID}]`)).toBe(CID);
    expect(forModel(`Done. [change ${CID}]`)).toBe("Done.");
    expect(changeIdOf("Done.")).toBe(null);
  });
  it("collects a streamed model call, holding text after a tool call starts", () => {
    const sent = [];
    const c = createCollector((e) => sent.push(e));
    c.push({ type: "text", text: "Sure. " });
    c.push({ type: "tool_start", index: 1, id: "t1", name: "add_task" });
    c.push({ type: "tool_args", index: 1, json: '{"title":' });
    c.push({ type: "tool_args", index: 1, json: '"X"}' });
    c.push({ type: "text", text: "hidden" });
    expect(c.result()).toEqual({ text: "Sure. hidden", calls: [{ id: "t1", name: "add_task", input: { title: "X" } }], stop: "tool_use" });
    expect(sent).toEqual([{ type: "text", text: "Sure. " }]);
  });
});
