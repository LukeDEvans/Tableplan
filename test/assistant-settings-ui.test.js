// Settings › Assistant › Liv helpers (assistant-settings-ui.js).
import { describe, it, expect } from "vitest";
import { livPrefs, livRequestPrefs, displayShares, sharesOverTotal } from "../assistant-settings-ui.js";

describe("livPrefs", () => {
  it("defaults to warm and chatty, automatic", () => {
    expect(livPrefs({})).toEqual({ tone: "chatty", model: "" });
    expect(livPrefs({ livPrefs: { tone: "shouty", model: "gpt" } })).toEqual({ tone: "chatty", model: "" });
  });
  it("sends the model override only for the owner", () => {
    const state = { livPrefs: { tone: "dry", model: "opus" } };
    expect(livRequestPrefs(state, { owner: true })).toEqual({ tone: "dry", model: "opus" });
    expect(livRequestPrefs(state, { owner: false })).toEqual({ tone: "dry" });
  });
});

describe("budget shares", () => {
  const people = [{ user_id: "a" }, { user_id: "b" }, { user_id: "c" }];
  it("splits evenly, keeps explicit shares, splits what's left", () => {
    expect(displayShares(people, {}).map((p) => p.share)).toEqual([5, 5, 5]);
    expect(displayShares(people, { a: 9 }).map((p) => [p.share, p.explicit])).toEqual([[9, true], [3, false], [3, false]]);
  });
  it("refuses shares adding up past $15", () => {
    expect(sharesOverTotal({ a: 10, b: 6 })).toBe(true);
    expect(sharesOverTotal({ a: 10, b: 5, c: "" })).toBe(false);
  });
});
