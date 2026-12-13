// Call Test's pure rules (messaging/call-test.js, CALLS_DESIGN.md §3). The call itself
// is checked in two Chromium pages by scripts/qa-call-test.mjs.

import { describe, it, expect } from "vitest";
import { shouldOffer, isForMe, peersToConnect, kbps, MAX_PEOPLE, CASES } from "../messaging/call-test.js";

describe("call test rules", () => {
  it("exactly one of two devices makes the offer", () => {
    expect(shouldOffer("a", "b")).toBe(true);
    expect(shouldOffer("b", "a")).toBe(false);
    expect(shouldOffer("a", "a")).toBe(false);
  });

  it("only takes known signals addressed to me from someone else", () => {
    expect(isForMe({ t: "offer", to: "me", from: "x" }, "me")).toBe(true);
    expect(isForMe({ t: "offer", to: "you", from: "x" }, "me")).toBe(false);
    expect(isForMe({ t: "offer", to: "me", from: "me" }, "me")).toBe(false);
    expect(isForMe({ t: "evil", to: "me", from: "x" }, "me")).toBe(false);
    expect(isForMe({ t: "ice", to: "me" }, "me")).toBe(false);
    expect(isForMe(null, "me")).toBe(false);
  });

  it("connects to others only, oldest first, leaving room for 4 people", () => {
    const list = [
      { id: "me", at: 1 }, { id: "d", at: 5 }, { id: "b", at: 2 }, { id: "b", at: 2 },
      { id: "c", at: 3 }, { id: "e", at: 9 }, { label: "no id" },
    ];
    const got = peersToConnect(list, "me").map((p) => p.id);
    expect(got).toEqual(["b", "c", "d"]);
    expect(got.length).toBe(MAX_PEOPLE - 1);
  });

  it("works out kbps and never goes negative", () => {
    expect(kbps(0, 125000, 1000)).toBe(1000);
    expect(kbps(100, 50, 1000)).toBe(0);
    expect(kbps(0, 100, 0)).toBe(0);
  });

  it("has a result row for each thing step 0 has to settle", () => {
    expect(CASES.map((c) => c.id)).toEqual(["basic", "lock", "background", "ring", "push-test", "push-ring", "resume", "cellular", "group"]);
  });
});
