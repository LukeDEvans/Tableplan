import { describe, it, expect } from "vitest";
import { pickMember, cleanAnswers } from "../supabase/functions/liv-mcp/write-tools.js";
import { isOpenQuestion, questionAnswers, isHouseholdAnswer, cardNote, inboxQuery } from "../assistant-inbox.js";

const M = [{ user_id: "l", display_name: "Luke Evans" }, { user_id: "m", display_name: "Marijane" }, { user_id: "b", display_name: "Ben" }, { user_id: "b2", display_name: "Benedict" }];

describe("household questions (#31)", () => {
  it("finds who to ask", () => {
    expect(pickMember(M, "marijane", "l").member.user_id).toBe("m");
    expect(pickMember(M, "Mari", "l").member.user_id).toBe("m");
    expect(pickMember(M, "ben", "l").member.user_id).toBe("b"); // exact wins over prefix
    expect(pickMember(M, "Bene", "l").member.user_id).toBe("b2");
    expect(pickMember(M, "luke", "l").error).toMatch(/No one/);
    expect(pickMember(M, "", "l").error).toMatch(/who/);
    expect(pickMember([{ user_id: "l", display_name: "Luke" }], "x", "l").error).toMatch(/no one else/);
  });
  it("tidies quick answers", () => {
    expect(cleanAnswers(["Yes", " yes ", "Later", "", "No", "Maybe"])).toEqual(["Yes", "Later", "No", "Maybe"]);
    expect(cleanAnswers(["Only one"])).toEqual(["Yes", "No"]);
    expect(cleanAnswers(null)).toEqual(["Yes", "No"]);
  });
  it("cards in the app", () => {
    const q = { id: "q1", kind: "question", title: "Luke: Tacos Wednesday?", answers: ["Yes", "No", "Thursday"], answered_at: null };
    expect(isOpenQuestion(q)).toBe(true);
    expect(isOpenQuestion({ ...q, answered_at: "x" })).toBe(false);
    expect(questionAnswers(q)).toEqual(["Yes", "No", "Thursday"]);
    expect(questionAnswers({ answers: [] })).toEqual(["Yes", "No"]);
    expect(cardNote(q)).toMatch(/question_id q1/);
    expect(isHouseholdAnswer({ source: "household", kind: "status", ref: "ans-q1" })).toBe(true);
    expect(isHouseholdAnswer({ source: "duet", kind: "status", ref: "ans-q1" })).toBe(false);
    expect(inboxQuery()).toMatch(/answers/);
  });
});
