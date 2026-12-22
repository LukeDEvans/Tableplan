import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// Opening an article like an email (owner, 2026-12-14): the phone's ArticleReader
// sends "extractPartial" { requestId, json } while the page loads, and
// extractWithPartial ties each event to the call that asked for it.
const SRC = readFileSync(new URL("../app.js", import.meta.url), "utf8");
function extract(name) {
  const m = new RegExp(`\\n((?:async )?function ${name}\\()`).exec(SRC);
  if (!m) throw new Error(`function ${name} not found in app.js`);
  const start = m.index + 1;
  return SRC.slice(start, SRC.indexOf("\n}\n", start) + 2);
}
function build() {
  const body = `const articlePartialHandlers = new Map();
    let articlePartialListening = null;
    ${extract("extractWithPartial")}
    return { extractWithPartial, handlers: articlePartialHandlers };`;
  return new Function(body)(); // eslint-disable-line no-new-func
}
// A fake plugin: extract() resolves when told to, and can fire early text meanwhile.
function fakeReader({ listen = true } = {}) {
  const listeners = [];
  const calls = [];
  return {
    calls,
    fire: (d) => listeners.forEach((fn) => fn(d)),
    listenerCount: () => listeners.length,
    extract: (opts) => new Promise((resolve) => calls.push({ opts, resolve })),
    addListener: listen ? async (name, fn) => { if (name === "extractPartial") listeners.push(fn); return { remove() {} }; } : null
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("extractWithPartial", () => {
  it("sends a request id and routes only its own early text to the caller", async () => {
    const { extractWithPartial, handlers } = build();
    const reader = fakeReader();
    const seenA = [], seenB = [];
    const a = extractWithPartial(reader, { url: "https://a.test/1" }, (d) => seenA.push(d.json));
    const b = extractWithPartial(reader, { url: "https://b.test/2" }, (d) => seenB.push(d.json));
    await tick();
    expect(reader.calls).toHaveLength(2);
    const [idA, idB] = reader.calls.map((c) => c.opts.requestId);
    expect(idA).toMatch(/^x/);
    expect(idA).not.toBe(idB);
    expect(reader.calls[0].opts.url).toBe("https://a.test/1");
    reader.fire({ requestId: idB, json: "early-b" });
    reader.fire({ requestId: idA, json: "early-a" });
    reader.fire({ requestId: "someone-else", json: "x" });
    expect(seenA).toEqual(["early-a"]);
    expect(seenB).toEqual(["early-b"]);
    reader.calls[0].resolve({ json: "final-a" });
    expect(await a).toEqual({ json: "final-a" });
    reader.fire({ requestId: idA, json: "late" }); // after the answer: ignored
    expect(seenA).toEqual(["early-a"]);
    reader.calls[1].resolve({ json: "final-b" });
    await b;
    expect(handlers.size).toBe(0);
    expect(reader.listenerCount()).toBe(1); // one listener for every call
  });

  it("an older app build (no addListener) gets a plain extract with no request id", async () => {
    const { extractWithPartial } = build();
    const reader = fakeReader({ listen: false });
    const p = extractWithPartial(reader, { url: "https://a.test/1" }, () => {});
    await tick();
    expect(reader.calls[0].opts.requestId).toBeUndefined();
    reader.calls[0].resolve({ json: "final" });
    expect(await p).toEqual({ json: "final" });
  });

  it("a handler that throws doesn't break the read", async () => {
    const { extractWithPartial } = build();
    const reader = fakeReader();
    const p = extractWithPartial(reader, { url: "https://a.test/1" }, () => { throw new Error("boom"); });
    await tick();
    expect(() => reader.fire({ requestId: reader.calls[0].opts.requestId, json: "x" })).not.toThrow();
    reader.calls[0].resolve({ json: "final" });
    expect(await p).toEqual({ json: "final" });
  });
});
