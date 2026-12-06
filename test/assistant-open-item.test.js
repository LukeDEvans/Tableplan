// Liv sees the open page (#24) and context housekeeping (step 5) — assistant-open-item.js.
import { describe, it, expect } from "vitest";
import { openItemAllowed, openItemBlock, chipLabel, openItemKey, withContext, visibleText, pruneContextBlocks } from "../assistant-open-item.js";

const recipe = { type: "recipe", id: "r1", title: "Chicken tikka masala", lines: ["Serves 4", "Ingredients: chicken, yogurt, garam masala"] };
const txn = { type: "transaction", id: "t1", title: "Costco — $182.40", lines: ["Dec 4 · Groceries"] };
const email = { type: "email", id: "m1", title: "Your order shipped", lines: ["From: Target"] };

describe("what Liv may see", () => {
  it("everyday items always; Finance and Mail only with their switch; nothing unknown", () => {
    expect(openItemAllowed(recipe, {})).toBe(true);
    expect(openItemAllowed(txn, {})).toBe(false);
    expect(openItemAllowed(txn, { finance: true })).toBe(true);
    expect(openItemAllowed(email, { mail: true })).toBe(true);
    expect(openItemAllowed({ type: "safe_document", id: "d1", title: "Passport" }, { finance: true, mail: true })).toBe(false);
    expect(openItemAllowed({ type: "recipe", id: "", title: "x" })).toBe(false);
  });
  it("words the block and the chip", () => {
    expect(openItemBlock(recipe)).toMatch(/^OPEN ON SCREEN \(recipe, id r1\)[\s\S]*Chicken tikka masala\nServes 4/);
    expect(openItemBlock(txn, {})).toBe("");
    expect(chipLabel({ type: "watch", id: "w", title: "A very long title that keeps going and going forever" })).toBe("Watch: A very long title that keeps going and …");
    expect(openItemKey(recipe)).toBe("recipe:r1");
    expect(openItemKey({ type: "nope", id: "x" })).toBe("");
  });
});

describe("context in front of a message", () => {
  it("adds and strips it", () => {
    const full = withContext("what can I swap for yogurt?", ["Today: Saturday", openItemBlock(recipe)]);
    expect(full.startsWith("CURRENT CONTEXT:\nToday: Saturday")).toBe(true);
    expect(visibleText(full)).toBe("what can I swap for yogurt?");
    expect(visibleText(withContext("and this one?", ["x"], { full: false }))).toBe("and this one?");
    expect(withContext("hi", [])).toBe("hi");
  });
  it("sends only the newest full snapshot and a later update", () => {
    const msgs = [
      { role: "user", content: withContext("a", ["SNAP 1"]) },
      { role: "assistant", content: "ok" },
      { role: "user", content: withContext("b", ["ITEM 1"], { full: false }) },
      { role: "assistant", content: "ok" },
      { role: "user", content: withContext("c", ["SNAP 2"]) },
      { role: "assistant", content: "ok" },
      { role: "user", content: withContext("d", ["ITEM 2"], { full: false }) },
    ];
    const out = pruneContextBlocks(msgs).map((m) => m.content);
    expect(out).toEqual(["a", "ok", "b", "ok", msgs[4].content, "ok", msgs[6].content]);
    // An update before the newest full snapshot is dropped too.
    const out2 = pruneContextBlocks(msgs.slice(0, 5)).map((m) => m.content);
    expect(out2).toEqual(["a", "ok", "b", "ok", msgs[4].content]);
    expect(pruneContextBlocks([{ role: "user", content: [{ type: "tool_result" }] }])[0].content).toEqual([{ type: "tool_result" }]);
  });
});
