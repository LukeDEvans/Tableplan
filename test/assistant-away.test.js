import { describe, it, expect, beforeAll } from "vitest";
import { loadSodium, sodium } from "../messaging/crypto/sodium.js";
import { createAwayRecorder, awayStatus, awayTitle, eventsToSse, awayExpected, AWAY_MAX_CHARS, AWAY_EXPECT_MS } from "../assistant-away.js";
import { deriveLivKeys, sealAway, openAway } from "../assistant-memory-crypto.js";
import { inboxQuery } from "../assistant-inbox.js";

beforeAll(async () => { await loadSodium(); });

describe("recording a turn (#29)", () => {
  it("keeps what the app's reader acts on, in order", () => {
    const r = createAwayRecorder();
    for (const e of [{ type: "meta", model: "m" }, { type: "text", text: "Hi" }, { type: "weird" }, null, { type: "done", stop_reason: "end_turn" }]) r.push(e);
    expect(r.events().map((e) => e.type)).toEqual(["meta", "text", "done"]);
    expect(r.finished).toBe(true);
  });
  it("a reply too big to keep becomes a short note", () => {
    const r = createAwayRecorder();
    r.push({ type: "text", text: "x".repeat(AWAY_MAX_CHARS + 10) });
    r.push({ type: "done" });
    const ev = r.events();
    expect(ev[0].text).toMatch(/too long to keep/);
    expect(ev.at(-1).type).toBe("done");
  });
  it("status and title", () => {
    expect(awayStatus([{ type: "text" }, { type: "done" }])).toBe("done");
    expect(awayStatus([{ type: "tool_calls", calls: [] }, { type: "done" }])).toBe("needs_you");
    expect(awayStatus([{ type: "error" }, { type: "done" }])).toBe("failed");
    expect(awayTitle("needs_you")).toBe("Needs your OK");
  });
  it("plays back as the stream the app reads", () => {
    expect(eventsToSse([{ type: "text", text: "a" }, { type: "done" }])).toBe('data: {"type":"text","text":"a"}\n\ndata: {"type":"done"}\n\n');
  });
  it("the app looks only for a while after a cut-off turn", () => {
    expect(awayExpected(0, 1000)).toBe(false);
    expect(awayExpected(1000, 2000)).toBe(true);
    expect(awayExpected(1000, 1000 + AWAY_EXPECT_MS)).toBe(false);
    expect(awayExpected(5000, 1000)).toBe(false);
  });
  it("the Duet inbox leaves sealed replies alone", () => {
    expect(inboxQuery()).toMatch(/sealed=is\.null/);
  });
});

describe("sealing an away reply", () => {
  const ctx = { vaultId: "v1", scope: "personal", keyVersion: 1 };
  it("opens only on the person's devices, for that row", () => {
    const keys = deriveLivKeys(sodium().randombytes_buf(32), ctx);
    const events = [{ type: "text", text: "Tacos tonight" }, { type: "tool_ran", name: "add_task", text: "ok" }, { type: "evil" }, { type: "done" }];
    const where = { awayId: "a-1", userId: "u-1", keyVersion: 1 };
    const sealed = sealAway(keys.boxPub, where, events);
    expect(openAway(keys, sealed, where).map((e) => e.type)).toEqual(["text", "tool_ran", "done"]);
    expect(() => openAway(keys, sealed, { ...where, awayId: "a-2" })).toThrow(/somewhere else/);
    expect(() => openAway(keys, sealed, { ...where, userId: "u-2" })).toThrow(/somewhere else/);
    const other = deriveLivKeys(sodium().randombytes_buf(32), ctx);
    expect(() => openAway(other, sealed, where)).toThrow(/doesn't open/);
  });
});
