// Word processor: a save is conditional on the content as last read (R2 If-Match),
// so "B reads, A writes, B writes" can't drop A's edits from storage (ISSUES P2,
// 2026-11-09). Switched on only when the bucket shows ETags.
import { describe, it, expect } from "vitest";
import * as Y from "yjs";
import { createDocumentsStorage, memoryObjectStore } from "../documents/storage.js";
import { createEverydayDocStore } from "../documents/editor/store-everyday.js";
import { mergeAndSave, docFromContent } from "../documents/editor/doc-model.js";

const FILE = "11111111-2222-4333-8444-555555555555";
const SCOPE = "g-house";

function setup({ etags }) {
  const mem = memoryObjectStore({ etags });
  const storage = createDocumentsStorage({ presign: mem.presign, fetchImpl: mem.fetchImpl, putFetch: mem.fetchImpl, tier: "everyday" });
  const store = () => createEverydayDocStore({ storage, transport: { update: async () => {} }, scope: SCOPE, fileId: FILE });
  return { mem, store, storage };
}
const say = (doc, text) => doc.getText("t").insert(doc.getText("t").length, text);
const textIn = async (storage) => docFromContent(await storage.get(SCOPE, FILE, "content")).getText("t").toString();

describe("conditional save", () => {
  it("B read before A wrote: B's save fails once, merges A's edit and saves both", async () => {
    const { store, storage } = setup({ etags: true });
    const a = new Y.Doc(); const b = new Y.Doc();
    const sa = store(); const sb = store();
    say(a, "start."); await mergeAndSave(a, sa);
    // B reads (and would save from that read)…
    const realLoad = sb.loadContent;
    let reads = 0;
    sb.loadContent = async () => {
      const got = await realLoad();
      if (++reads === 1) { say(a, " from A."); await mergeAndSave(a, sa); } // …A saves in between
      return got;
    };
    say(b, " from B.");
    const r = await mergeAndSave(b, sb);
    expect(r.wrote).toBe(true);
    expect(reads).toBe(2); // the first write was refused, the second read picked up A
    const t = await textIn(storage);
    expect(t).toContain("from A.");
    expect(t).toContain("from B.");
  });
  it("without ETags (today's bucket) saves stay unconditional", async () => {
    const { store, mem } = setup({ etags: false });
    const a = new Y.Doc(); say(a, "x");
    await mergeAndSave(a, store());
    expect(mem.objects.size).toBe(1);
  });
  it("gives up after a few conflicts in a row", async () => {
    const { store } = setup({ etags: true });
    const s = store();
    const a = new Y.Doc(); say(a, "x"); await mergeAndSave(a, s);
    s.saveContent = async () => { const e = new Error("busy"); e.code = "CONFLICT"; throw e; };
    say(a, "y");
    await expect(mergeAndSave(a, s)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
