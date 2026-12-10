// AUDIOBOOKS_DESIGN.md §2 — Open in Audible / Open in Libby (book-links.js) and
// link-out.js's Liv-browser fallback for Libby.
import { describe, it, expect, vi } from "vitest";
import { bookHandoff, bookOpenLabel, audibleTitleUrl, libbySearchUrl, libbyTitleUrl } from "../book-links.js";
import { openOutLink, linkOutAttrs, linkOutFromElement } from "../link-out.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const book = { title: "Piranesi", authors: ["Susanna Clarke", "Someone Else"] };

describe("bookHandoff — Audible", () => {
  it("no ASIN: Audible's search for title + first author, then the app's home", () => {
    const s = bookHandoff("audible", book);
    expect(s.webUrl).toBe("https://www.audible.com/search?keywords=Piranesi%20Susanna%20Clarke");
    expect(s.appUrls).toEqual([s.webUrl, "audible://"]);
    expect(s.exact).toBe(false);
    expect(s.label).toBe("Audible");
    expect(s.note).toContain("Piranesi");
    expect(s.browse).toBeUndefined();
  });
  it("an ASIN opens the title page first, with no search note", () => {
    const s = bookHandoff("audible", { ...book, audibleAsin: "b08fg6tq3d" });
    expect(s.appUrls[0]).toBe("https://www.audible.com/pd/B08FG6TQ3D");
    expect(s.webUrl).toBe("https://www.audible.com/pd/B08FG6TQ3D");
    expect(s.exact).toBe(true);
    expect(s.note).toBe("");
  });
  it("a malformed ASIN is ignored", () => {
    expect(audibleTitleUrl("not-an-asin")).toBe("");
    expect(bookHandoff("audible", { ...book, audibleAsin: "x" }).exact).toBe(false);
  });
});

describe("bookHandoff — Libby", () => {
  it("searches the library by title, app first, Liv's browser as the fallback", () => {
    const s = bookHandoff("libby", book, { libraryKey: "hclib" });
    expect(s.webUrl).toBe("https://libbyapp.com/library/hclib/search/query-Piranesi");
    expect(s.appUrls).toEqual([s.webUrl]);
    expect(s.browse).toBe(true);
    expect(s.label).toBe("Libby");
  });
  it("a bad library key falls back to hclib; a title id opens the title", () => {
    expect(libbySearchUrl("../evil", "X")).toBe("https://libbyapp.com/library/hclib/search/query-X");
    expect(libbyTitleUrl("hclib", "1234567")).toBe("https://libbyapp.com/library/hclib/everything/page-1/1234567");
    expect(bookHandoff("libby", { ...book, libbyId: "1234567" }, { libraryKey: "hclib" }).exact).toBe(true);
  });
  it("labels and unknown services", () => {
    expect(bookOpenLabel("libby")).toBe("Open in Libby");
    expect(bookOpenLabel("audible")).toBe("Open in Audible");
    expect(bookHandoff("kindle", book)).toBeNull();
  });
});

describe("openOutLink — browse fallback", () => {
  const spec = () => bookHandoff("libby", book, { libraryKey: "hclib" });
  it("the Libby app opens: nothing else happens", async () => {
    const linkOut = { open: vi.fn().mockResolvedValue({ opened: "app" }) };
    const openBrowse = vi.fn();
    expect(await openOutLink(spec(), { linkOut, openBrowse, windowOpen: vi.fn() })).toBe("app");
    expect(linkOut.open).toHaveBeenCalledWith({ appUrls: [spec().webUrl], webUrl: "" });
    expect(openBrowse).not.toHaveBeenCalled();
  });
  it("no Libby app: the page opens in Liv's browser, never Safari", async () => {
    const linkOut = { open: vi.fn().mockResolvedValue({ opened: "none" }) };
    const openBrowse = vi.fn();
    expect(await openOutLink(spec(), { linkOut, openBrowse })).toBe("browse");
    expect(openBrowse).toHaveBeenCalledWith(spec().webUrl);
  });
  it("the plugin throws: still Liv's browser", async () => {
    const linkOut = { open: vi.fn().mockRejectedValue(new Error("x")) };
    const openBrowse = vi.fn();
    expect(await openOutLink(spec(), { linkOut, openBrowse })).toBe("browse");
  });
  it("no Liv browser (older build) or the web app: the usual path", async () => {
    const linkOut = { open: vi.fn().mockResolvedValue({ opened: "web" }) };
    expect(await openOutLink(spec(), { linkOut, openBrowse: null })).toBe("web");
    expect(linkOut.open).toHaveBeenCalledWith({ appUrls: [spec().webUrl], webUrl: spec().webUrl });
    const windowOpen = vi.fn();
    expect(await openOutLink(spec(), { windowOpen })).toBe("web");
    expect(windowOpen).toHaveBeenCalledWith(spec().webUrl);
  });
  it("the browse flag survives the button's data attributes", () => {
    const html = linkOutAttrs(spec(), esc);
    expect(html).toContain('data-out-browse="1"');
    const dataset = {};
    for (const m of html.matchAll(/data-out-([a-z-]+)="([^"]*)"/g)) {
      dataset["out" + m[1].replace(/(^|-)([a-z])/g, (_, __, c) => c.toUpperCase())] = m[2].replace(/&amp;/g, "&");
    }
    expect(linkOutFromElement({ dataset }).browse).toBe(true);
    expect(linkOutFromElement({ dataset: {} }).browse).toBeUndefined();
  });
});
