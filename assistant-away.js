// assistant-away.js — Liv finishes on the server when the app closes
// (AI_ASSISTANT_DESIGN.md decision #29: "The job keeps running in the gateway; a
// notification arrives when it's done or needs a confirmation, and the result waits
// in chat").
//
// The gateway records the events of an agent-mode turn as it streams them. If the
// app goes away before the turn ends, the gateway carries on; at the end the recorded
// events are sealed to the person's Liv key (only their devices can open them — #21)
// and left in their inbox, and a push says "done" or "needs your OK" with no content.
// When the app comes back it opens the events and plays them through the same code
// that reads a live stream, so the reply, its Undo lines and any Approve card appear
// exactly as if the app had stayed open.
//
// Pure: no network, no Deno, no DOM.

export const AWAY_VERSION = 1;
export const AWAY_MAX_CHARS = 300_000; // the recorded events, as JSON
export const AWAY_EXPECT_MS = 30 * 60 * 1000; // how long the app keeps looking for one

// What the gateway keeps: everything the app's stream reader acts on.
const KEEP = new Set(["text", "tool_ran", "transcript", "tool_calls", "notice", "error", "done", "usage", "meta"]);

export function createAwayRecorder() {
  const events = [];
  let size = 0;
  let overflow = false;
  return {
    push(ev) {
      if (!ev || !KEEP.has(ev.type) || overflow) return;
      const n = JSON.stringify(ev).length;
      if (size + n > AWAY_MAX_CHARS) {
        // Too big to keep whole: the reply is replaced by a short apology at the end.
        overflow = true;
        return;
      }
      size += n;
      events.push(ev);
    },
    get finished() { return events.some((e) => e.type === "done"); },
    events() {
      if (!overflow) return [...events];
      return [{ type: "text", text: "I finished that while the app was closed, but the answer was too long to keep. Ask me again and I'll redo it." }, { type: "done", stop_reason: "end_turn" }];
    },
  };
}

// "done" (an answer waits), "needs_you" (an Approve card or a device step waits),
// "failed" (it ended in an error).
export function awayStatus(events = []) {
  if (events.some((e) => e?.type === "tool_calls")) return "needs_you";
  if (events.some((e) => e?.type === "error")) return "failed";
  return "done";
}

// The push's words are fixed in supabase/functions/push (op notify) — never the request
// or the answer, which would show on the lock screen.

export function awayTitle(status) {
  return status === "needs_you" ? "Needs your OK" : status === "failed" ? "Didn't finish" : "Finished while you were away";
}

// Events → the server-sent-events text the app's stream reader expects.
export function eventsToSse(events = []) {
  return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
}

// Whether the app should look in the inbox now: a turn was cut off recently.
export function awayExpected(stamp, now = Date.now()) {
  const at = Number(stamp) || 0;
  return at > 0 && now - at >= 0 && now - at < AWAY_EXPECT_MS;
}
