// assistant-agent-loop.js — Liv's server-side agent loop (AI_ASSISTANT_DESIGN.md
// build step 2: "the server-side tools (liv-mcp) become the only tools").
//
// The gateway calls the model, runs every tool it can on the server (liv-mcp's
// read and write tools, as the signed-in person), feeds the results back, and
// repeats — so a multi-step job finishes on the server even if the phone locks
// (decision #29 builds on this). Only two kinds of call go back to the device:
//   • device tools — things only the phone can do: open a page, play/pause,
//     timers and alarms, read what's on screen (decision 6)
//   • calls that need the person's OK first (decision 18: spending, deleting,
//     Finance changes, shared Household edits) — the app shows its Approve card.
// For those the loop stops and hands back the transcript so far; the client runs
// or confirms them and sends the whole conversation back for the next round.
//
// Pure: the model call, the tool runner and the event sink are injected. No
// network, no Deno, no DOM.

// 8 since 2026-12-13 (was 6): a request that needs the plan, the rules, the recipes
// and the household notes before it can act used up 6 on lookups.
export const MAX_ROUNDS = 8;

// On the last round Liv is told so, in the same turn as the tool results, so it acts
// or answers with what it has instead of looking something else up (the eval's
// "plan the empty nights" read everything and ran out without a word). A
// change it makes still goes through its usual Approve card.
export const LAST_STEP_NOTE = "(Last step for this request: make the change now if you have what you need, or answer with what you've found — don't look anything else up.)";
export function withLastStepNote(convo) {
  const last = convo[convo.length - 1];
  if (!last || last.role !== "user") return convo;
  const content = Array.isArray(last.content) ? [...last.content, { type: "text", text: LAST_STEP_NOTE }] : `${last.content}\n\n${LAST_STEP_NOTE}`;
  return [...convo.slice(0, -1), { ...last, content }];
}

// Events (on top of the gateway's text / meta / notice / done / error):
//   { type: "tool_ran", name, input, text, change_id, is_error }   a server tool ran
//   { type: "transcript", messages }   turns the server added (assistant tool_use +
//                                      user tool_result); the client appends them
//   { type: "tool_calls", calls, preamble }   left for the device (as before)

const CHANGE_RE = /\[change ([0-9a-f-]{36})\]\s*$/i;

export function changeIdOf(text) {
  const m = CHANGE_RE.exec(String(text || ""));
  return m ? m[1] : null;
}

// Tool results go back to the model without the bracketed change id: it's for the
// app's Undo button, and the model has no use for it.
export function forModel(text) {
  return String(text || "").replace(CHANGE_RE, "").trimEnd();
}

// Runs one exchange to completion or until something needs the device.
//   callModel(messages) → Promise<{ text, calls: [{ id, name, input }], stop }>
//       streams its own text events through `send` while it runs
//   classify(name, input) → "server" | "device" | "confirm" | "unknown"
//   runServerTool(name, input) → Promise<{ text, isError }>
//   send(event)
// Returns { messages, handedOff, rounds } — messages is the full conversation.
export async function runAgentLoop({ messages, callModel, classify, runServerTool, send, maxRounds = MAX_ROUNDS }) {
  let convo = [...messages];
  const added = [];
  for (let round = 0; round < maxRounds; round++) {
    const reply = await callModel(round > 0 && round === maxRounds - 1 ? withLastStepNote(convo) : convo);
    const calls = Array.isArray(reply?.calls) ? reply.calls : [];
    if (!calls.length) {
      const text = String(reply?.text || "");
      if (added.length) send({ type: "transcript", messages: added });
      convo = [...convo, { role: "assistant", content: text }];
      send({ type: "done", stop_reason: reply?.stop || "end_turn" });
      return { messages: convo, handedOff: false, rounds: round + 1 };
    }

    const assistantContent = [];
    if (reply.text) assistantContent.push({ type: "text", text: reply.text });
    for (const c of calls) assistantContent.push({ type: "tool_use", id: c.id, name: c.name, input: c.input ?? {} });
    const assistantTurn = { role: "assistant", content: assistantContent };

    const results = [];
    const leftForDevice = [];
    for (const c of calls) {
      const kind = classify(c.name, c.input ?? {});
      if (kind === "server") {
        let out;
        try { out = await runServerTool(c.name, c.input ?? {}); }
        catch { out = { text: "That didn't work just now — nothing was changed. Try again in a minute.", isError: true }; }
        const text = String(out?.text ?? "");
        send({ type: "tool_ran", name: c.name, input: c.input ?? {}, text: forModel(text), change_id: changeIdOf(text), is_error: Boolean(out?.isError) });
        results.push({ type: "tool_result", tool_use_id: c.id, content: forModel(text), ...(out?.isError ? { is_error: true } : {}) });
      } else if (kind === "device" || kind === "confirm") {
        leftForDevice.push({ tool_use_id: c.id, name: c.name, input: c.input ?? {}, confirm: kind === "confirm" });
      } else {
        results.push({ type: "tool_result", tool_use_id: c.id, content: `Unknown tool: ${c.name}`, is_error: true });
      }
    }

    if (leftForDevice.length) {
      // The client appends the assistant turn plus ONE user turn holding these
      // results and its own, in call order.
      added.push(assistantTurn);
      send({ type: "transcript", messages: added, partial_results: results });
      send({ type: "tool_calls", calls: leftForDevice, preamble: reply.text || null });
      send({ type: "done", stop_reason: "tool_use" });
      return { messages: [...convo, assistantTurn], handedOff: true, rounds: round + 1 };
    }

    const userTurn = { role: "user", content: results };
    added.push(assistantTurn, userTurn);
    convo = [...convo, assistantTurn, userTurn];
  }
  if (added.length) send({ type: "transcript", messages: added });
  send({ type: "text", text: "I ran into a loop trying to finish that. Could you try a simpler request?" });
  send({ type: "done", stop_reason: "max_rounds" });
  return { messages: convo, handedOff: false, rounds: maxRounds };
}

// Merges the device's results into the server's partial results, in the order the
// model made the calls (the API wants every tool_use answered in one user turn).
export function mergeToolResults(assistantTurn, serverResults = [], deviceResults = []) {
  const byId = new Map([...serverResults, ...deviceResults].map((r) => [r.tool_use_id, r]));
  const order = (assistantTurn?.content || []).filter((b) => b.type === "tool_use").map((b) => b.id);
  return { role: "user", content: order.map((id) => byId.get(id) || { type: "tool_result", tool_use_id: id, content: "No result.", is_error: true }) };
}

// Collects a model call's neutral events (assistant-gateway.js adapters) into the
// { text, calls, stop } shape runAgentLoop wants, streaming text as it comes.
// Text after the first tool call is held back (same rule as createTurn).
export function createCollector(send) {
  const tools = new Map();
  let text = "";
  let stop = "end_turn";
  let failed = null;
  return {
    push(ev) {
      if (ev.type === "text") { text += ev.text; if (!tools.size) send({ type: "text", text: ev.text }); }
      else if (ev.type === "tool_start") { const cur = tools.get(ev.index); if (cur) { if (ev.name) cur.name = ev.name; } else tools.set(ev.index, { id: ev.id, name: ev.name, json: "" }); }
      else if (ev.type === "tool_args") { const cur = tools.get(ev.index); if (cur) cur.json += ev.json; }
      else if (ev.type === "stop") stop = ev.reason;
      else if (ev.type === "error") failed = ev.message || "Model error";
    },
    result() {
      if (failed) throw new Error(failed);
      const calls = [...tools.values()].map((t) => {
        let input = {};
        try { input = t.json ? JSON.parse(t.json) : {}; } catch { /* malformed — passed as {} */ }
        return { id: t.id, name: t.name, input };
      });
      return { text, calls, stop: calls.length ? "tool_use" : stop };
    },
  };
}
