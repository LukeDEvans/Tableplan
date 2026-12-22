// One copy of each saved article (owner, 2026-12-21).
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { savedArticleKey, findSavedByUrl, savedDuplicates, missingFromCopies, oneRowPerArticle } from "../news-saved-dupes.js";
const require = createRequire(import.meta.url);
const server = require("../netlify/functions/_news-article-key.js");

const T = "https://www.economist.com/united-states/2026/12/15/donald-trumps-seized-tankers-are-absurdly-costly";
const TODAY = `${T}?utm_content=ed-picks-image-link-2&etear=nl_today_2&utm_campaign=r.the-economist-today`;
const CANDB = `${T}?utm_content=ed-picks-image-link-6&etear=nl_candb_6&utm_campaign=r.checks-and-balance`;
const TRACK_A = "https://click.e.economist.com/u/?qs=aaa";
const TRACK_B = "https://click.e.economist.com/u/?qs=bbb";

describe("savedArticleKey", () => {
  it("a paper's article is the same whichever newsletter linked it", () => {
    expect(savedArticleKey(TODAY)).toBe(savedArticleKey(CANDB));
    expect(savedArticleKey("https://www.wsj.com/politics/policy/some-story-1a2b3c4d?mod=djem10point"))
      .toBe(savedArticleKey("https://wsj.com/politics/policy/some-story-1a2b3c4d?mod=e2tw"));
  });
  it("never merges different trackers, stories or content queries", () => {
    expect(savedArticleKey(TRACK_A)).not.toBe(savedArticleKey(TRACK_B));
    expect(savedArticleKey(T)).not.toBe(savedArticleKey(T.replace("tankers", "yachts")));
    expect(savedArticleKey("https://ex.com/a?id=1")).not.toBe(savedArticleKey("https://ex.com/a?id=2"));
  });
  it("the server's copy agrees", () => {
    for (const u of [TODAY, CANDB, TRACK_A, "https://ex.com/a/?id=1&utm_source=x", "", "junk",
      "https://www.nytimes.com/2026/12/07/us/politics/vote.html?smid=x", "https://www.nytimes.com/athletic/1234567/2026/12/07/a-story/?x=1",
      "https://www.startribune.com/a-story/601234567?utm_source=n", "https://www.wsj.com/politics/policy/some-story-1a2b3c4d?mod=a"])
      expect(server.savedArticleKey(u)).toBe(savedArticleKey(u));
  });
});

describe("saved copies", () => {
  const old = { id: "mail-1", url: TODAY, canonicalUrl: `${T}?etear=nl_today_2`, savedAt: "2026-12-16T17:39:59Z" };
  const dup = { id: "mail-2", url: CANDB, savedAt: "2026-12-20T02:52:38Z", narrationUrl: "https://x/a.mp3" };
  it("finds the saved one though its stored canonicalUrl still has the tag", () => {
    expect(findSavedByUrl([old], CANDB)).toBe(old);
    expect(findSavedByUrl([{ id: "n", url: null }], "")).toBeUndefined();
  });
  it("keeps the oldest whatever the order; leaves read, address-less and different ones", () => {
    for (const list of [[old, dup], [dup, old]]) expect(savedDuplicates(list)).toEqual([{ keep: old, drop: [dup] }]);
    expect(savedDuplicates([old, dup], { readIds: ["mail-1"] })).toEqual([]);
    expect(savedDuplicates([{ id: "a", url: null }, { id: "b", url: null }, { id: "c", url: TRACK_A }, { id: "d", url: TRACK_B }])).toEqual([]);
  });
  it("two devices with different copies never delete each other's survivor", () => {
    const mid = { ...dup, id: "mail-3", savedAt: "2026-12-18T00:00:00Z" };
    const gone = new Set([[old, dup], [dup, mid], [mid, old]].flatMap((l) => savedDuplicates(l)[0].drop.map((a) => a.id)));
    expect(gone.has("mail-1")).toBe(false);
  });
  it("fills only what the kept copy lacks", () => {
    expect(missingFromCopies(old, [dup])).toEqual({ narrationUrl: "https://x/a.mp3" });
    expect(missingFromCopies({ ...old, text: "t" }, [{ ...dup, text: "u", bodyRef: {} }]).text).toBeUndefined();
  });
  it("the queue lists it once: the one playing, else the oldest; episodes untouched", () => {
    const items = [{ type: "podcast", id: "p", url: T }, { ...dup, type: "article" }, { ...old, type: "article" }];
    expect(oneRowPerArticle(items).map((i) => i.id)).toEqual(["p", "mail-1"]);
    expect(oneRowPerArticle(items, { currentId: "mail-2" }).map((i) => i.id)).toEqual(["p", "mail-2"]);
  });
});
