// Chat with Liv › + › From Document (assistant-doc-picker.js): what's listed, the name
// a picked file gets. The sheet itself is checked in the browser (scripts/qa-chat-doc-picker.mjs).
import { describe, it, expect } from "vitest";
import { pickable, fileNameFor, filterFiles } from "../assistant-doc-picker.js";
import { attachmentKind } from "../assistant-attachments.js";

const files = [
  { id: "1", kind: "file", name: "Lease.pdf", mime: "application/pdf", tags: ["home"], createdAt: "2026-11-01T10:00:00Z" },
  { id: "2", kind: "doc", name: "Notes", mime: "application/x-liv-doc" },
  { id: "3", kind: "file", name: "Receipt", mime: "image/jpeg", tags: ["receipt"], documentDate: "2026-12-01" },
  { id: "4", kind: "file", name: "archive.zip", mime: "application/zip" },
];

describe("what the picker lists", () => {
  it("only files Liv can read; never Liv's own documents or unreadable files", () => {
    expect(pickable(files, attachmentKind).map((f) => f.id)).toEqual(["1", "3"]);
  });
  it("search matches names and tags", () => {
    const list = pickable(files, attachmentKind);
    expect(filterFiles(list, "lease").map((f) => f.id)).toEqual(["1"]);
    expect(filterFiles(list, "RECEIPT").map((f) => f.id)).toEqual(["3"]);
    expect(filterFiles(list, "  ")).toHaveLength(2);
  });
  it("a stored name without an extension gets one from its type", () => {
    expect(fileNameFor("Lease", "application/pdf")).toBe("Lease.pdf");
    expect(fileNameFor("Receipt", "image/jpeg")).toBe("Receipt.jpg");
    expect(fileNameFor("Budget.xlsx", "application/octet-stream")).toBe("Budget.xlsx");
    expect(fileNameFor("", "")).toBe("Document");
  });
});
