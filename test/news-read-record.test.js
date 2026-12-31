import { describe, it, expect } from "vitest";
import { createRequire } from "module";
import { newsStoryIdForUrl, newsStoryKey, localReadDate, latestDate, readDateLabel, alreadyReadNotice, askAgainText } from "../news-read-record.js";
const require = createRequire(import.meta.url);
const L = require("../netlify/functions/_news-links.js");
const S = require("../netlify/functions/_news-store.js");

const NYT = "https://www.nytimes.com/2026/12/07/us/politics/budget-vote.html?smid=em-share&utm_source=x#top";

describe("News story id from a link", () => {
  it("matches the server's id (canonical address + seenId)", () => {
    for (const u of [NYT, "http://startribune.com/some-story/601234/", "https://www.economist.com/leaders/2026/12/04/the-tariff-trap"]) {
      expect(newsStoryIdForUrl(u)).toBe(L.seenId(L.canonicalizeArticleUrl(u).key));
    }
  });
  it("ignores query, hash, www, scheme and a trailing slash", () => {
    expect(newsStoryKey(NYT)).toBe("nytimes.com/2026/12/07/us/politics/budget-vote.html");
    expect(newsStoryIdForUrl("http://nytimes.com/2026/12/07/us/politics/budget-vote.html/")).toBe(newsStoryIdForUrl(NYT));
    expect(newsStoryIdForUrl("mailto:x@y.z")).toBeNull();
    expect(newsStoryIdForUrl("not a url")).toBeNull();
  });
});

describe("localReadDate", () => {
  const lib = {
    readArticleIds: ["mail-abc", "old-1", "nl-zzz"],
    articleReadDates: { "mail-abc": "2026-12-03T15:00:00Z" },
    articleHistory: [{ id: "old-1", url: NYT, date: "2026-11-20T10:00:00Z" }, { id: "other", url: "https://x.com/a", date: "2026-12-01T00:00:00Z" }],
    savedArticles: []
  };
  it("finds a read by a known id, or by address through the history", () => {
    expect(localReadDate("https://example.com/a", lib, { ids: ["mail-abc"] })).toBe("2026-12-03T15:00:00Z");
    expect(localReadDate("https://nytimes.com/2026/12/07/us/politics/budget-vote.html", lib)).toBe("2026-11-20T10:00:00Z");
  });
  it("takes the latest of several reads", () => {
    expect(localReadDate(NYT, lib, { ids: ["mail-abc"] })).toBe("2026-12-03T15:00:00Z");
  });
  it("a story saved from News counts by its nl- id", () => {
    const sid = newsStoryIdForUrl(NYT);
    expect(localReadDate(NYT, { readArticleIds: [`nl-${sid}`], articleReadDates: { [`nl-${sid}`]: "2026-10-01T00:00:00Z" } })).toBe("2026-10-01T00:00:00Z");
  });
  it("in the history but never read (deleted) isn't a read", () => {
    expect(localReadDate("https://x.com/a", lib)).toBeNull();
  });
  it("read with no date kept → unknown", () => {
    expect(localReadDate("https://e.com/b", { readArticleIds: ["q"] }, { ids: ["q"] })).toBe("unknown");
  });
  it("nothing read → null", () => {
    expect(localReadDate(NYT, {})).toBeNull();
  });
});

describe("the notice", () => {
  const now = new Date("2026-12-13T17:00:00");
  it("labels the date", () => {
    expect(readDateLabel("2026-12-13T09:00:00", now)).toBe("today");
    expect(readDateLabel("2026-12-12T09:00:00", now)).toBe("yesterday");
    expect(readDateLabel("2026-12-03T12:00:00", now)).toBe("Dec 3");
    expect(readDateLabel("2025-07-04T12:00:00", now)).toBe("Jul 4, 2025");
    expect(readDateLabel("unknown", now)).toBeNull();
  });
  it("reads naturally", () => {
    expect(alreadyReadNotice("Added to Listen", "2026-12-03T12:00:00", now)).toBe("Added to Listen · You read this on Dec 3");
    expect(alreadyReadNotice("Saved to News", "2026-12-12T12:00:00", now)).toBe("Saved to News · You read this yesterday");
    expect(alreadyReadNotice("Added to Listen", "unknown", now)).toBe("Added to Listen · You've read this before");
  });
  it("latestDate skips junk", () => {
    expect(latestDate(null, "unknown", "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z")).toBe("2026-02-01T00:00:00Z");
    expect(latestDate(null, "unknown")).toBeNull();
  });
});

describe("server: the slim read record (news_reads)", () => {
  it("looks up read dates by story id, refusing odd ids", async () => {
    let url = "";
    const fetchImpl = async (u) => { url = u; return { ok: true, json: async () => [{ story_id: "abc1", read_at: "2026-12-03T00:00:00Z" }] }; };
    const out = await S.loadReadDates("k", "user-1", ["abc1", "BAD id!", "abc1"], { fetchImpl });
    expect(out).toEqual({ abc1: "2026-12-03T00:00:00Z" });
    const q = decodeURIComponent(url);
    expect(q).toContain("/news_reads?");
    expect(q).toContain('story_id=in.("abc1")');
    expect(await S.loadReadDates("k", "user-1", [], { fetchImpl: () => { throw new Error("no call"); } })).toEqual({});
  });
  it("a read decision writes one small row (first read wins); unread removes it", async () => {
    const calls = [];
    const fetchImpl = async (u, o = {}) => {
      calls.push({ u: decodeURIComponent(String(u)), method: o.method || "GET", body: o.body ? JSON.parse(o.body) : null, prefer: o.headers?.prefer });
      if ((o.method || "GET") === "GET") return { ok: true, json: async () => [{ id: "r1", url: "https://nytimes.com/a", title: "A story" }] };
      return { ok: true, text: async () => "" };
    };
    await S.applyDecisions("svc", "u1", [{ id: "r1", decision: "read" }, { id: "x9", decision: "unread" }], { saveToMedia: async () => {}, fetchImpl });
    const ins = calls.find((c) => c.method === "POST" && c.u.includes("/news_reads"));
    expect(ins.body).toEqual([{ user_id: "u1", story_id: "r1", read_at: expect.any(String), url: "https://nytimes.com/a", title: "A story" }]);
    expect(ins.prefer).toContain("ignore-duplicates");
    expect(calls.find((c) => c.method === "DELETE" && c.u.includes("/news_reads")).u).toContain('story_id=in.("x9")');
  });
  it("a failed record write never fails the decisions", async () => {
    const fetchImpl = async (u, o = {}) => {
      if (String(u).includes("/news_reads")) throw new Error("down");
      if ((o.method || "GET") === "GET") return { ok: true, json: async () => [{ id: "r1", url: "u", title: "t" }] };
      return { ok: true, text: async () => "" };
    };
    await expect(S.applyDecisions("svc", "u1", [{ id: "r1", decision: "read" }], { saveToMedia: async () => {}, fetchImpl })).resolves.toBeTruthy();
  });
  it("news_articles prune is unchanged (stories still leave after ~5 days)", async () => {
    let url = "";
    await S.pruneArticles("k", { fetchImpl: async (u) => { url = u; return { ok: true }; }, nowMs: Date.parse("2026-12-13T00:00:00Z") });
    expect(decodeURIComponent(url)).not.toContain("read_at");
  });
});

describe("askAgainText (before adding an article again)", () => {
  const now = new Date("2026-12-13T12:00:00");
  it("says it's in the queue, or when it was read", () => {
    expect(askAgainText("The tariff trap")).toBe("Already in Listen: “The tariff trap”");
    expect(askAgainText("The tariff trap", "2026-12-03T12:00:00", now)).toBe("You read “The tariff trap” on Dec 3");
    expect(askAgainText("The tariff trap", "2026-12-12T12:00:00", now)).toBe("You read “The tariff trap” yesterday");
    expect(askAgainText("The tariff trap", "unknown", now)).toBe("You've read “The tariff trap” before");
  });
  it("shortens a long headline and copes with none", () => {
    expect(askAgainText("a".repeat(80))).toBe(`Already in Listen: “${"a".repeat(47)}…”`);
    expect(askAgainText("")).toBe("Already in Listen");
    expect(askAgainText("", "unknown")).toBe("You've read this article before");
  });
});
