// Undeployed work is listed one file per PR in undeployed/ (owner, 2026-12-15), so
// parallel sessions never conflict over a shared list. UNDEPLOYED.md only explains
// the folder; an entry added there (the old habit) fails here.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";

describe("undeployed/ — one file per PR", () => {
  it("UNDEPLOYED.md holds no entries", () => {
    const text = readFileSync("UNDEPLOYED.md", "utf8");
    const entries = text.split("\n").filter((line) => /^- \*\*(?!(Adding one|When deploying))/.test(line));
    expect(entries, "add the entry as undeployed/<branch>.md instead").toEqual([]);
  });

  it("each undeployed/ file is a non-empty entry naming its PR branch", () => {
    if (!existsSync("undeployed")) return;
    for (const name of readdirSync("undeployed").filter((f) => f.endsWith(".md"))) {
      const text = readFileSync(`undeployed/${name}`, "utf8").trim();
      expect(text.startsWith("- **"), `${name} should start with "- **What shipped**"`).toBe(true);
      expect(text, `${name} should name its claude/ branch or PR`).toMatch(/claude\/|PR #\d+/);
    }
  });
});
