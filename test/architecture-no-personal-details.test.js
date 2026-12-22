// The repo is public and the app is for anyone: no real household's names, email
// addresses or schedule codes in it. The names themselves can't be listed here (that
// would put them back), so this checks shapes; a session may add its own words to check
// through LIV_PRIVATE_WORDS ("name1,name2"), kept outside the repo.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { familyMembers } from "../daily-dozen.js";
import { daySpecificDefaultMealEntries, defaultMealEntries, defaultMealPlanConfig } from "../mealplan-ui.js";

const files = execFileSync("git", ["ls-files", "-z"]).toString().split("\0")
  .filter((f) => /\.(js|mjs|ts|md|sql|html|css|json|yml|swift|plist)$/.test(f) && f !== "package-lock.json");
const hits = (re) => files.filter((f) => { try { return re.test(readFileSync(f, "utf8")); } catch { return false; } });

describe("no personal details in the repo", () => {
  it("has no real-looking personal email addresses (use example.com)", () => {
    expect(hits(/\b[\w.+-]+(?:@|%40)(?:gmail|icloud|outlook|hotmail|yahoo)\.com\b/i)).toEqual([]);
  });
  it("has no AMiON login code (use Lo=example, qa or x)", () => {
    expect(hits(/amion\.com\/[^\s"'`]*[?&]Lo=(?!(?:example|qa|x)\b)\w+/i)).toEqual([]);
  });
  it("seeds no household: names come from the account's own data", () => {
    expect(defaultMealPlanConfig().members).toEqual([]);
    expect([...defaultMealEntries, ...daySpecificDefaultMealEntries]).toEqual([]);
    expect(familyMembers.map((m) => m.name)).toEqual(["Me"]);
  });
  it("has none of the words in LIV_PRIVATE_WORDS", () => {
    const words = String(process.env.LIV_PRIVATE_WORDS || "").split(",").map((w) => w.trim()).filter(Boolean);
    for (const w of words) expect(hits(new RegExp(`(?<![A-Za-z])${w}(?![a-z])`, "i")), "a private word is back").toEqual([]);
  });
});
