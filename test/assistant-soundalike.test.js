// Misheard names (voice, 2026-12-06: "china masalo" for "Chana masala").
import { describe, it, expect } from "vitest";
import { soundKey, soundScore, closestByName, soundalikeWinner } from "../assistant-soundalike.js";
import { anthropicRequest, openaiRequest, VOICE_NOTE } from "../assistant-gateway.js";

const names = ["Chana masala", "Chicken tikka masala", "Black bean tacos", "Lentil soup", "Tofu Scramble", "Shakshuka", "Pad thai", "Chili"];
const pick = (q) => soundalikeWinner(q, names, (x) => x);

describe("sound-alike names", () => {
  it("the case that started it", () => {
    expect(soundKey("china masalo")).toBe(soundKey("Chana masala"));
    expect(pick("china masalo")).toBe("Chana masala");
  });
  it("common mishearings find their recipe", () => {
    expect(pick("pad tie")).toBe("Pad thai");
    expect(pick("shak shooka")).toBe("Shakshuka");
    expect(pick("chilly")).toBe("Chili");
    expect(pick("black bean taco")).toBe("Black bean tacos");
  });
  it("no winner when it isn't there or two are close — those are asked about", () => {
    expect(pick("pizza")).toBeNull();
    expect(pick("masala")).toBeNull();
    expect(closestByName("masala", names, (x) => x).map((x) => x.item)).toEqual(expect.arrayContaining(["Chana masala", "Chicken tikka masala"]));
    expect(closestByName("pizza", names, (x) => x)).toEqual([]);
  });
  it("an exact name scores 1", () => {
    expect(soundScore("Lentil soup", "lentil soup")).toBe(1);
  });
});

describe("a spoken turn tells the model names may be misheard", () => {
  const model = { id: "m" };
  it("adds the note after the cached prompt only when spoken", () => {
    const quiet = anthropicRequest({ model, messages: [], tone: "chatty" });
    const spoken = anthropicRequest({ model, messages: [], tone: "chatty", spoken: true });
    expect(quiet.system[1].text).not.toContain(VOICE_NOTE);
    expect(spoken.system[1].text).toContain(VOICE_NOTE);
    expect(spoken.system[0]).toEqual(quiet.system[0]); // the cached prompt is untouched
    expect(openaiRequest({ model, messages: [], spoken: true }).messages[0].content).toContain(VOICE_NOTE);
  });
});
