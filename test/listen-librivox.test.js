// AUDIOBOOKS_DESIGN.md §3 — LibriVox search (listen-search-sources.js).
import { describe, it, expect, vi } from "vitest";
import { searchLibrivox, librivoxBookToShow } from "../listen-search-sources.js";

const book = (id, title, last, extra = {}) => ({
  id: String(id), title,
  authors: [{ first_name: "Jane", last_name: last }],
  url_rss: `https://librivox.org/rss/${id}`,
  totaltimesecs: 47204,
  ...extra,
});
const reply = (status, books) => ({ ok: status >= 200 && status < 300, status, json: async () => (books ? { books } : { error: "Audiobooks could not be found" }) });

describe("librivoxBookToShow", () => {
  it("shapes a book like a podcast show, flagged as LibriVox", () => {
    expect(librivoxBookToShow(book(253, "Pride and Prejudice", "Austen"))).toEqual({
      id: "librivox-253",
      title: "Pride and Prejudice",
      author: "Jane Austen",
      genre: "Audiobook · LibriVox · 13.1 h",
      art: "",
      feedUrl: "https://librivox.org/rss/253",
      librivox: true,
    });
  });
  it("upgrades an http feed link; refuses a feed that isn't LibriVox's", () => {
    expect(librivoxBookToShow(book(1, "A", "B", { url_rss: "http://librivox.org/rss/1" })).feedUrl).toBe("https://librivox.org/rss/1");
    expect(librivoxBookToShow(book(1, "A", "B", { url_rss: "https://evil.example/rss/1" }))).toBeNull();
    expect(librivoxBookToShow({})).toBeNull();
  });
});

describe("searchLibrivox", () => {
  it("asks by title (from its start) and by author's last name, merges, drops duplicates", async () => {
    const fetchImpl = vi.fn(async (url) => url.includes("/title/")
      ? reply(200, [book(253, "Pride and Prejudice", "Austen")])
      : reply(200, [book(253, "Pride and Prejudice", "Austen"), book(254, "Emma", "Austen")]));
    const out = await searchLibrivox("pride austen", { fetchImpl });
    expect(out.map((s) => s.title)).toEqual(["Pride and Prejudice", "Emma"]);
    const urls = fetchImpl.mock.calls.map(([u]) => u);
    expect(urls[0]).toContain("/title/%5Epride%20austen?");
    expect(urls[1]).toContain("/author/austen?");
  });
  it("404 (nothing found) is an empty list, not a failure", async () => {
    const fetchImpl = vi.fn(async () => reply(404));
    expect(await searchLibrivox("zzzz", { fetchImpl })).toEqual([]);
  });
  it("one request failing still returns the other; both failing throws", async () => {
    const half = vi.fn(async (url) => (url.includes("/title/") ? reply(500) : reply(200, [book(2, "Emma", "Austen")])));
    expect((await searchLibrivox("emma austen", { fetchImpl: half })).length).toBe(1);
    const none = vi.fn(async () => reply(500));
    await expect(searchLibrivox("emma austen", { fetchImpl: none })).rejects.toThrow();
  });
  it("a short query or a short last word asks less", async () => {
    const fetchImpl = vi.fn(async () => reply(404));
    expect(await searchLibrivox("a", { fetchImpl })).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
    await searchLibrivox("to be", { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1); // "be" is too short for an author search
  });
});
