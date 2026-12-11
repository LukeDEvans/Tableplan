// AUDIOBOOKS_DESIGN.md §7 — Libby / Audible books in by share or by the
// services' own exports (book-sources.js), and the native wiring for shares.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  parseBookLink, findBookLink, titleFromShare, normalizeBookSources, handoffFields, isLibbyTimelineUrl,
  parseLibbyTimeline, parseAudibleLibraryCsv, upsertBook, bookOnService, parseCsvRows,
} from "../book-sources.js";
import { bookHandoff } from "../book-links.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let n = 0;
const createId = (p) => `${p}-${++n}`;

describe("links", () => {
  it("Libby share and library links give the title id", () => {
    expect(parseBookLink("https://share.libbyapp.com/title/1234567")).toEqual({ service: "libby", id: "1234567", url: "https://share.libbyapp.com/title/1234567" });
    expect(parseBookLink("https://libbyapp.com/library/hclib/everything/page-1/7654321").id).toBe("7654321");
    expect(parseBookLink("https://libbyapp.com/shelf").id).toBe("");
  });
  it("Audible links give the ASIN; short links keep the URL", () => {
    expect(parseBookLink("https://www.audible.com/pd/Project-Hail-Mary-Audiobook/B08G9PRS1K?source_code=x")).toEqual({ service: "audible", id: "B08G9PRS1K", url: "https://www.audible.com/pd/Project-Hail-Mary-Audiobook/B08G9PRS1K" });
    expect(parseBookLink("https://www.audible.co.uk/pd/B08G9PRS1K").id).toBe("B08G9PRS1K");
    expect(parseBookLink("https://adbl.co/3abcd")).toEqual({ service: "audible", id: "", url: "https://adbl.co/3abcd" });
    expect(parseBookLink("https://evil.example/pd/B08G9PRS1K")).toBeNull();
    expect(parseBookLink("javascript:alert(1)")).toBeNull();
  });
  it("finds the link inside shared text", () => {
    expect(findBookLink("Check out Piranesi by Susanna Clarke on Libby! https://share.libbyapp.com/title/5555555.").id).toBe("5555555");
    expect(findBookLink("nothing here https://example.com")).toBeNull();
  });
});

describe("titleFromShare", () => {
  it("reads 'Check out X by Y on Libby'", () => {
    expect(titleFromShare("Check out Piranesi by Susanna Clarke on Libby! https://share.libbyapp.com/title/1")).toEqual({ title: "Piranesi", author: "Susanna Clarke" });
  });
  it("reads an Audible page title", () => {
    expect(titleFromShare("", "Project Hail Mary Audiobook | Andy Weir | Audible.com")).toEqual({ title: "Project Hail Mary", author: "Andy Weir" });
  });
  it("falls back to the first line", () => {
    expect(titleFromShare("Piranesi\nhttps://adbl.co/x").title).toBe("Piranesi");
  });
});

describe("sources on a book", () => {
  it("keeps one entry per service, only on the right hosts", () => {
    const s = normalizeBookSources([
      { service: "libby", id: "1", url: "https://share.libbyapp.com/title/1" },
      { service: "libby", id: "2", url: "https://share.libbyapp.com/title/2" },
      { service: "audible", id: "", url: "https://evil.example/x" },
      { service: "kindle", id: "x" },
    ]);
    expect(s).toEqual([{ service: "libby", id: "2", url: "https://share.libbyapp.com/title/2" }]);
  });
  it("exact links reach book-links.js", () => {
    const item = { title: "Piranesi", authors: ["Susanna Clarke"], sources: [{ service: "libby", id: "5555555", url: "" }, { service: "audible", id: "", url: "https://adbl.co/3abcd" }] };
    expect(bookHandoff("libby", handoffFields(item), { libraryKey: "hclib" }).webUrl).toBe("https://share.libbyapp.com/title/5555555");
    const a = bookHandoff("audible", handoffFields(item));
    expect(a.webUrl).toBe("https://adbl.co/3abcd");
    expect(a.exact).toBe(true);
  });
  it("which tab a book shows under", () => {
    expect(bookOnService({ sources: [{ service: "libby", id: "1" }], format: "audiobook" }, "libby")).toBe(true);
    expect(bookOnService({ sources: [{ service: "libby", id: "1" }], format: "audiobook" }, "audible")).toBe(false);
    expect(bookOnService({ format: "audiobook" }, "audible")).toBe(true);
    expect(bookOnService({ format: "audiobook" }, "libby")).toBe(false);
  });
});

describe("Libby timeline export", () => {
  const json = { version: 1, timeline: [
    { title: { text: "Piranesi", url: "https://share.libbyapp.com/title/5555555", titleId: "5555555" }, author: "Susanna Clarke", isbn: "978", timestamp: 1700000000000, activity: "Borrowed", cover: { format: "audiobook", url: "https://img/x.jpg" } },
    { title: { text: "Piranesi", url: "https://share.libbyapp.com/title/5555555", titleId: "5555555" }, author: "Susanna Clarke", timestamp: 1702000000000, activity: "Returned", cover: { format: "audiobook" } },
    { title: { text: "Emma", url: "https://share.libbyapp.com/title/4242" }, author: "Jane Austen", timestamp: 1701000000000, activity: "Placed hold", cover: { format: "ebook" } },
  ] };
  it("one entry per title, newest activity", () => {
    const rows = parseLibbyTimeline(json);
    expect(rows.map((r) => [r.title, r.libbyId, r.lastActivity, r.format])).toEqual([
      ["Piranesi", "5555555", "Returned", "audiobook"],
      ["Emma", "4242", "Placed hold", "ebook"],
    ]);
  });
  it("timeline links", () => {
    expect(isLibbyTimelineUrl("https://share.libbyapp.com/data/abc/libbytimeline-all-loans.json")).toBe(true);
    expect(isLibbyTimelineUrl("https://evil.example/x.json")).toBe(false);
    expect(isLibbyTimelineUrl("http://share.libbyapp.com/x.json")).toBe(false);
  });
});

describe("Audible library CSV", () => {
  it("matches the header loosely and reads ASIN and finished", () => {
    const csv = '﻿Product Name,Author,ASIN,Is Finished\n"Project Hail Mary",Andy Weir,B08G9PRS1K,true\n"Dune","Frank Herbert, Simon Vance",B002V1OF70,false\n"Dune","Frank Herbert",B002V1OF70,false\n';
    expect(parseAudibleLibraryCsv(csv)).toEqual([
      { title: "Project Hail Mary", author: "Andy Weir", asin: "B08G9PRS1K", finished: true },
      { title: "Dune", author: "Frank Herbert", asin: "B002V1OF70", finished: false },
    ]);
  });
  it("no title column → nothing", () => {
    expect(parseAudibleLibraryCsv("a,b\n1,2")).toEqual([]);
  });
  it("CSV reader handles quotes", () => {
    expect(parseCsvRows('a,"b ""c""",d\r\n1,2,3')).toEqual([["a", 'b "c"', "d"], ["1", "2", "3"]]);
  });
});

describe("upsertBook", () => {
  const base = [{ id: "read-1", title: "The Piranesi", authors: ["Susanna Clarke"], status: "read", format: null, coverUrl: null }];
  it("matches by title and adds the source without lowering the status", () => {
    const r = upsertBook(base, { title: "Piranesi", author: "Susanna Clarke", status: "reading", cover: "https://img/x.jpg", format: "audiobook", source: { service: "libby", id: "5555555", url: "https://share.libbyapp.com/title/5555555" } }, { createId, now: "2026-12-11" });
    expect(r.added).toBe(false);
    expect(r.item).toMatchObject({ id: "read-1", status: "read", coverUrl: "https://img/x.jpg", format: "audiobook" });
    expect(r.item.sources).toEqual([{ service: "libby", id: "5555555", url: "https://share.libbyapp.com/title/5555555", at: "2026-12-11" }]);
  });
  it("matches by source id next time, even with another title", () => {
    const once = upsertBook([], { title: "Book from Libby", source: { service: "libby", id: "77", url: "https://share.libbyapp.com/title/77" } }, { createId }).items;
    const r = upsertBook(once, { title: "Real Title", status: "read", source: { service: "libby", id: "77", url: "https://share.libbyapp.com/title/77" } }, { createId });
    expect(r.added).toBe(false);
    expect(r.items.length).toBe(1);
    expect(r.item.status).toBe("read");
  });
  it("adds a new book with a whitelisted shape", () => {
    const r = upsertBook([], { title: "Dune", author: "Frank Herbert", format: "audiobook", status: "want", source: { service: "audible", id: "B002V1OF70", url: "https://www.audible.com/pd/B002V1OF70" } }, { createId, now: "x" });
    expect(r.added).toBe(true);
    expect(Object.keys(r.item).sort()).toEqual(["authors", "categories", "coverUrl", "createdAt", "format", "googleBooksId", "id", "overview", "pageCount", "rating", "readDate", "readNotes", "sources", "status", "title", "year"]);
  });
});

describe("native wiring", () => {
  it("the share sheet offers Add to Books and the app takes them", () => {
    expect(read("ios/App/Shared/ShareTokenStore.swift")).toContain('static let bookAddAccount = "liv-book-add"');
    const share = read("ios/App/ShareExtension/ShareViewController.swift");
    expect(share).toContain('"Add to Books"');
    expect(share).toContain("ShareTokenStore.bookAddAccount");
    const plugin = read("ios/App/App/LivAudiobooksPlugin.swift");
    expect(plugin).toContain('CAPPluginMethod(name: "takeSharedBooks"');
    expect(plugin).toContain("ShareTokenStore.clear(account: ShareTokenStore.bookAddAccount)");
  });
  it("Books keeps a book's sources", () => {
    expect(read("app.js")).toContain("sources: normalizeBookSources(item.sources)");
  });
});
