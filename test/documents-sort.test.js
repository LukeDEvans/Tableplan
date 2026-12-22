// Document page sort and filter (owner, 2026-12-12): Receipts open newest-first by the
// receipt's own date; other folders by when they were added until a sort is picked.
import { describe, it, expect } from "vitest";
import { sortFiles, fileMatchesFilter } from "../documents/page.js";

const files = [
  { id: "a", name: "Costco · 2026-11-02", createdAt: "2026-11-10T10:00:00Z", mime: "application/pdf", kind: "file", documentDate: "2026-11-02" },
  { id: "b", name: "aldi", createdAt: "2026-11-01T10:00:00Z", mime: "image/jpeg", kind: "file", documentDate: "2026-11-20" },
  { id: "c", name: "Target", createdAt: "2026-11-05T10:00:00Z", mime: "application/pdf", kind: "file" },
  { id: "d", name: "Budget", createdAt: "2026-11-04T10:00:00Z", mime: "application/octet-stream", kind: "sheet" },
];
const ids = (l) => l.map((f) => f.id).join("");

describe("Document page sort", () => {
  it("date, newest first, uses the receipt's date, then the document date, then when it was added", () => {
    const receipts = { c: { date: "2026-12-01" } };
    expect(ids(sortFiles(files, "date-desc", (f) => receipts[f.id] || null))).toBe("cbda");
  });
  it("date, oldest first is the reverse", () => {
    expect(ids(sortFiles(files, "date-asc"))).toBe("adcb");
  });
  it("recently added is the old order (newest upload first)", () => {
    expect(ids(sortFiles(files, "added"))).toBe("acdb");
  });
  it("name ignores case", () => {
    expect(ids(sortFiles(files, "name"))).toBe("bdac");
  });
  it("doesn't change the list it was given", () => {
    const copy = [...files];
    sortFiles(files, "name");
    expect(files).toEqual(copy);
  });
});

describe("Document page filter", () => {
  it("filters by kind", () => {
    expect(ids(files.filter((f) => fileMatchesFilter(f, "pdf")))).toBe("ac");
    expect(ids(files.filter((f) => fileMatchesFilter(f, "image")))).toBe("b");
    expect(ids(files.filter((f) => fileMatchesFilter(f, "sheet")))).toBe("d");
    expect(ids(files.filter((f) => fileMatchesFilter(f, "all")))).toBe("abcd");
  });
});
