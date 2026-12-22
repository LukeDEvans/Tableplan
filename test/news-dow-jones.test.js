// The Dow Jones bundle in News (owner, 2026-12-14): WSJ, Barron's and MarketWatch
// as papers — email intake, hourly feeds (WSJ, MarketWatch), sections, sign-ins
// on the phone, the subscriber reader, links in emails and the paper apps.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { SUBSCRIBER_PAPERS, subscriberPaperFor } from "../article-native-reader.js";
import { DEVICE_SIGNIN_PAPERS, statusFromSignals } from "../news-device-signin.js";
import { NEWS_PAPERS, signInsNeedCheck } from "../news-ui.js";
import { PAPER_APPS } from "../out-catalog.js";
import { classifyMailLink, paperForSender } from "../mail-articles.js";

const require = createRequire(import.meta.url);
const L = require("../netlify/functions/_news-links.js");
const F = require("../netlify/functions/_news-feeds.js");
const src = (p) => L.NEWS_LINK_SOURCES.find((s) => s.paper === p);
const NOW = Date.parse("2026-12-14T18:00:00Z");
const DJ = ["wsj", "barrons", "marketwatch"];

describe("Dow Jones article addresses", () => {
  const yes = [
    ["wsj", "https://www.wsj.com/world/middle-east/iran-talks-stall-7c3b2a1f?mod=rss_world"],
    ["wsj", "https://www.wsj.com/articles/fed-holds-rates-11612345678"],
    ["wsj", "https://www.wsj.com/livecoverage/stock-market-today-dow-sp500-12-14-2026"],
    ["barrons", "https://www.barrons.com/articles/nvidia-stock-earnings-4f2e9a10"],
    ["barrons", "https://www.barrons.com/news/fed-decision-0a1b2c3d4e"],
    ["marketwatch", "https://www.marketwatch.com/story/stocks-rally-after-cpi-8b9c0d1e"],
  ];
  const no = [
    ["wsj", "https://www.wsj.com/buyside/personal-finance/best-cards-1a2b3c4d"],
    ["wsj", "https://www.wsj.com/news/world"],
    ["wsj", "https://www.wsj.com/video/series/whats-news/a1b2c3d4"],
    ["marketwatch", "https://www.marketwatch.com/investing/stock/aapl"],
    ["barrons", "https://www.barrons.com/market-data/stocks-1a2b3c4d"],
  ];
  it("match articles and live coverage, not commerce, video or quote pages", () => {
    for (const [p, u] of yes) expect(u, u).toMatch(src(p).articleRe);
    for (const [p, u] of no) expect(u, u).not.toMatch(src(p).articleRe);
  });
  it("senders map to the right paper, and toggles turn them off", () => {
    expect(L.newsLinkSourceForSender("Barron's Daily <newsletters@barrons.com>", {})?.paper).toBe("barrons");
    expect(L.newsLinkSourceForSender("MarketWatch <newsletters@marketwatch.com>", {})?.paper).toBe("marketwatch");
    expect(L.newsLinkSourceForSender("The Wall Street Journal <access@interactive.wsj.com>", {})?.paper).toBe("wsj");
    expect(L.newsLinkSourceForSender("WSJ <access@interactive.wsj.com>", { wsjNewsLinks: false })).toBeNull();
    const signIns = { wsj: { status: "none" } };
    expect(L.newsLinkSourceForSender("WSJ <access@interactive.wsj.com>", {}, { signIns })).toBeNull();
    expect(L.newsLinkSourceForSender("WSJ <access@interactive.wsj.com>", {}, { signIns: { wsj: { status: "unverified" } } })?.paper).toBe("wsj");
  });
  it("paper names come off titles", () => {
    expect("Stocks fall | MarketWatch".replace(src("marketwatch").titleSuffixRe, "")).toBe("Stocks fall");
    expect("Fed holds - WSJ".replace(src("wsj").titleSuffixRe, "")).toBe("Fed holds");
    expect("Buy Nvidia | Barron's".replace(src("barrons").titleSuffixRe, "")).toBe("Buy Nvidia");
  });
});

describe("sections", () => {
  it("WSJ by its first path segment, else the label", () => {
    expect(L.sectionFor("https://www.wsj.com/world/asia/x-1a2b3c4d", {}, "wsj")).toBe("world");
    expect(L.sectionFor("https://www.wsj.com/us-news/x-1a2b3c4d", {}, "wsj")).toBe("us");
    expect(L.sectionFor("https://www.wsj.com/politics/policy/x-1a2b3c4d", {}, "wsj")).toBe("politics");
    expect(L.sectionFor("https://www.wsj.com/finance/stocks/x-1a2b3c4d", {}, "wsj")).toBe("business");
    expect(L.sectionFor("https://www.wsj.com/opinion/x-1a2b3c4d", {}, "wsj")).toBe("opinion");
    expect(L.sectionFor("https://www.wsj.com/arts-culture/books/x-1a2b3c4d", {}, "wsj")).toBe("culture");
    expect(L.sectionFor("https://www.wsj.com/articles/x-1a2b3c4d", { section: "Health" }, "wsj")).toBe("science");
  });
  it("Barron's and MarketWatch are Business, their opinion columns Opinion", () => {
    expect(L.sectionFor("https://www.barrons.com/articles/x-1a2b3c4d", { section: "Technology" }, "barrons")).toBe("business");
    expect(L.sectionFor("https://www.marketwatch.com/story/x-1a2b3c4d", { section: "Commentary" }, "marketwatch")).toBe("opinion");
  });
});

describe("hourly feeds", () => {
  it("WSJ and MarketWatch on Dow Jones's feed server; none for Barron's", () => {
    const wsj = F.FEEDS.filter((f) => f.paper === "wsj");
    expect(wsj.length).toBeGreaterThanOrEqual(10);
    expect(wsj.every((f) => f.url.startsWith("https://feeds.content.dowjones.io/public/rss/"))).toBe(true);
    expect(F.FEEDS.some((f) => f.paper === "marketwatch")).toBe(true);
    expect(F.FEEDS.some((f) => f.paper === "barrons")).toBe(false);
    expect(F.FEEDS.some((f) => /feeds\.a\.dj\.com/.test(f.url))).toBe(false); // stopped January 2025
  });
  it("a WSJ feed item becomes a card in its section", () => {
    const card = F.cardFromItem({ url: "https://www.wsj.com/world/asia/japan-votes-1a2b3c4d?mod=rss_world", title: "Japan Votes - WSJ", description: "A snap election.", publishedAt: new Date(NOW - 3600e3).toUTCString() }, { paper: "wsj", label: "World" }, NOW);
    expect(card).toMatchObject({ paper: "wsj", source: "The Wall Street Journal", section: "world", title: "Japan Votes", url: "https://www.wsj.com/world/asia/japan-votes-1a2b3c4d" });
  });
  it("the hourly job reads a Dow Jones sign-in", async () => {
    const fetchImpl = async () => ({ ok: true, json: async () => [{ id: "mailnewssubs_00000000-0000-0000-0000-000000000001", state: { papers: { wsj: { status: "unverified" }, marketwatch: { status: "none" } } } }] });
    const [u] = await F.loadSignedInUsers("svc", { fetchImpl });
    expect(u.papers.has("wsj")).toBe(true);
    expect(u.papers.has("marketwatch")).toBe(false);
  });
});

describe("sign-ins", () => {
  it("each Dow Jones paper is its own sign-in, on the server and on the phone", async () => {
    for (const p of DJ) {
      expect(L.SIGNIN_PAPERS).toContain(p);
      expect(DEVICE_SIGNIN_PAPERS.find((d) => d.key === p)).toBeTruthy();
      expect(SUBSCRIBER_PAPERS.find((d) => d.key === p)?.loginUrl).toMatch(/^https:\/\//);
    }
    expect(await L.checkPaperSignIn("wsj", "")).toBe("none");
    expect(await L.checkPaperSignIn("barrons", "x", { fetchImpl: () => { throw new Error("no network"); } })).toBe("unverified");
  });
  it("a completed sheet counts as unverified; nothing done is none", () => {
    const wsj = DEVICE_SIGNIN_PAPERS.find((d) => d.key === "wsj");
    expect(statusFromSignals(wsj, { cookieNames: ["_ga"], marked: true })).toBe("unverified");
    expect(statusFromSignals(wsj, { cookieNames: ["_ga"], marked: false })).toBe("none");
  });
  it("the reader finds the paper by host", () => {
    expect(subscriberPaperFor({ url: "https://www.wsj.com/world/x-1a2b3c4d" })?.key).toBe("wsj");
    expect(subscriberPaperFor({ url: "https://www.barrons.com/articles/x-1a2b3c4d" })?.key).toBe("barrons");
    expect(subscriberPaperFor({ url: "https://www.marketwatch.com/story/x-1a2b3c4d" })?.key).toBe("marketwatch");
  });
  it("News lists them and checks them", () => {
    for (const p of DJ) expect(NEWS_PAPERS.find((x) => x.key === p)).toBeTruthy();
    const NOWISO = new Date(NOW).toISOString();
    const old = { nyt: { checkedAt: NOWISO }, economist: { checkedAt: NOWISO }, startribune: { checkedAt: NOWISO } };
    expect(signInsNeedCheck(old, NOW)).toBe(true); // the new papers were never checked
  });
});

describe("links out and in", () => {
  it("open in the paper's app", () => {
    expect(PAPER_APPS.wsj.hosts).toContain("wsj.com");
    expect(PAPER_APPS.barrons.hosts).toContain("barrons.com");
    expect(PAPER_APPS.marketwatch.hosts).toContain("marketwatch.com");
  });
  it("an article linked in an email opens in Liv's reader", () => {
    expect(classifyMailLink("https://www.barrons.com/articles/nvidia-stock-4f2e9a10?mod=hp", "Nvidia stock is a buy, says one analyst")).toMatchObject({ kind: "article", paper: "barrons", open: true });
    expect(classifyMailLink("https://www.wsj.com/world/x-y-z-1a2b3c4d", "")).toMatchObject({ kind: "article", paper: "wsj" });
    expect(paperForSender("Barron's <newsletters@barrons.com>")).toBe("barrons");
    expect(paperForSender("WSJ <access@interactive.wsj.com>")).toBe("wsj");
  });
});
