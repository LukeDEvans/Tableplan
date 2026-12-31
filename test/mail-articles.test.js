import { describe, it, expect } from "vitest";
import { classifyMailLink, articleLinksFromAnchors, paperForSender, isNewsSender, linkHostLabel, unwrapTrackedUrl } from "../mail-articles.js";

const ECON = "The Economist <newsletters@e.economist.com>";
const NYT = "The New York Times <nytdirect@nytimes.com>";
const SHOP = "Target <orders@target.com>";

describe("classifyMailLink", () => {
  it("knows each paper's article addresses, whoever sent them", () => {
    const c = classifyMailLink("https://www.economist.com/leaders/2026/12/04/the-tariff-trap", "", { from: SHOP });
    expect(c).toMatchObject({ kind: "article", paper: "economist", open: true });
    expect(classifyMailLink("https://www.nytimes.com/2026/12/07/us/politics/budget-vote.html", "x", {}).paper).toBe("nyt");
  });
  it("a paper's click-tracker with a headline is a probable article", () => {
    const c = classifyMailLink("https://click.e.economist.com/?qs=abc123", "Why China's exports keep surprising everyone", { from: ECON });
    expect(c).toMatchObject({ kind: "maybe", paper: "economist", open: true });
    expect(classifyMailLink("https://nl.nytimes.com/f/newsletter/abc", "Read more", { from: NYT }).kind).toBe("maybe");
  });
  it("a short phrase linked in a paper's own prose, on its own tracker, is a probable article (Alex, 2026-12-18)", () => {
    const href = "https://click.e.economist.com/?qs=ABl7ImQiOjUwOTQsInQiOjkw";
    expect(classifyMailLink(href, "Self-interest gets results", { from: ECON })).toMatchObject({ kind: "maybe", paper: "economist", open: true, phrase: true });
    expect(articleLinksFromAnchors([{ href, text: "Self-interest gets results" }], { from: ECON }))
      .toEqual([{ url: href, title: "Self-interest gets results", paper: "economist", sure: false }]);
    // Not: one word, button words, the paper's name, another sender, an email service's tracker.
    expect(classifyMailLink(href, "results", { from: ECON }).kind).toBe("");
    expect(classifyMailLink(href, "Read online", { from: ECON }).kind).toBe("");
    expect(classifyMailLink(href, "The Economist", { from: ECON }).kind).toBe("");
    expect(classifyMailLink(href, "Self-interest gets results", { from: SHOP }).kind).toBe("");
    expect(classifyMailLink("https://click.target.com/?x=1", "Self-interest gets results", { from: ECON }).kind).toBe("");
  });
  it("a tracker without headline words, or outside a news email, isn't", () => {
    expect(classifyMailLink("https://click.e.economist.com/?qs=abc", "Manage your preferences", { from: ECON }).kind).toBe("");
    expect(classifyMailLink("https://click.target.com/?x=1", "Our biggest holiday deals are here now", { from: SHOP }).kind).toBe("");
  });
  it("never: unsubscribe, accounts, app stores, social, images, shop pages", () => {
    for (const href of [
      "https://www.economist.com/unsubscribe?id=1",
      "https://myaccount.nytimes.com/account/settings",
      "https://apps.apple.com/app/the-economist/id1",
      "https://twitter.com/theeconomist/status/1",
      "https://www.economist.com/img/b/a.jpg",
      "https://www.target.com/products/blue-wool-winter-hat"
    ]) expect(classifyMailLink(href, "A long enough headline for an article", { from: ECON }).kind).toBe("");
    expect(classifyMailLink("mailto:a@b.com", "x").kind).toBe("");
    expect(classifyMailLink("not a url", "x").kind).toBe("");
  });
  it("other sites: a slugged page with a headline is listed; a tap opens Liv only for news senders or dated pages", () => {
    const news = classifyMailLink("https://www.minnpost.com/metro/2026/12/light-rail-extension-delayed-again/", "Light rail extension delayed again", { from: "MinnPost <news@minnpost.com>" });
    expect(news).toMatchObject({ kind: "article", open: true });
    const blog = classifyMailLink("https://example.com/blog/how-we-built-our-new-kitchen", "How we built our new kitchen", { from: "Friend <a@example.com>" });
    expect(blog).toMatchObject({ kind: "article", open: false });
    expect(classifyMailLink("https://example.com/about", "Learn about our company and team", { from: "x@y.com" }).kind).toBe("");
  });
});

describe("articleLinksFromAnchors", () => {
  it("lists each article once, in order, taking a headline over 'Read more'", () => {
    const links = articleLinksFromAnchors([
      { href: "https://www.economist.com/leaders/2026/12/04/the-tariff-trap", text: "Read more" },
      { href: "https://www.economist.com/unsubscribe", text: "Unsubscribe" },
      { href: "https://www.economist.com/leaders/2026/12/04/the-tariff-trap", text: "America is walking into a tariff trap" },
      { href: "https://click.e.economist.com/?qs=2", text: "", alt: "Why the dollar still rules the world economy" },
      { href: "https://click.e.economist.com/?qs=3", text: "Read online" }
    ], { from: ECON });
    expect(links).toEqual([
      { url: "https://www.economist.com/leaders/2026/12/04/the-tariff-trap", title: "America is walking into a tariff trap", paper: "economist", sure: true },
      { url: "https://click.e.economist.com/?qs=2", title: "Why the dollar still rules the world economy", paper: "economist", sure: false }
    ]);
  });
  it("drops a probable article with no headline anywhere, and caps the list", () => {
    expect(articleLinksFromAnchors([{ href: "https://nl.nytimes.com/f/a", text: "Read more" }], { from: NYT })).toEqual([]);
    const many = Array.from({ length: 50 }, (_, i) => ({ href: `https://www.nytimes.com/2026/12/07/us/story-number-${i}.html`, text: `Story number ${i} about the news` }));
    expect(articleLinksFromAnchors(many, { from: NYT, limit: 10 })).toHaveLength(10);
    expect(articleLinksFromAnchors(null)).toEqual([]);
  });
});

describe("senders and labels", () => {
  it("knows the papers and other news senders", () => {
    expect(paperForSender(ECON)).toBe("economist");
    expect(paperForSender(SHOP)).toBe("");
    expect(isNewsSender("Heather Cox Richardson <hcr@substack.com>")).toBe(true);
    expect(isNewsSender(SHOP)).toBe(false);
    expect(linkHostLabel("https://www.economist.com/a")).toBe("economist.com");
    expect(linkHostLabel("nope")).toBe("");
  });
});

// Real Star Tribune newsletter links (Best of the Week, 2026-12-07): Sailthru carries the
// article's address base64-encoded in the click link.
const b64 = (u) => Buffer.from(u).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const STRIB = "Star Tribune <email@email.startribune.com>";
const strib = (u) => `https://link.email.startribune.com/click/48766196.14546/${b64(u)}/682722d19a69bd78a466d577Cd6d0ca82`;
describe("tracked links that carry the real address", () => {
  it("unwraps a Sailthru click link to the article, without utm tags", () => {
    expect(unwrapTrackedUrl(strib("https://www.startribune.com/mn-paid-family-medical-leave/601927462?utm_source=newsletter&utm_medium=email&x=1")))
      .toBe("https://www.startribune.com/mn-paid-family-medical-leave/601927462?x=1");
    expect(unwrapTrackedUrl("https://link.email.startribune.com/view/682722d19a69bd78a466d577t188k.b82/5dd7ee01")).toBe("https://link.email.startribune.com/view/682722d19a69bd78a466d577t188k.b82/5dd7ee01");
    expect(unwrapTrackedUrl("nope")).toBe("nope");
  });
  it("a Star Tribune newsletter: headlines open in Liv; logo, ads, view-online, unsubscribe don't", () => {
    const a1 = "https://www.startribune.com/how-thousands-of-people-were-picked-up-during-operation-metro-surge/601927001";
    const a2 = "https://www.startribune.com/here-are-the-winning-recipes-from-our-2026-holiday-cookie-contest/601926000";
    const anchors = [
      { href: "https://link.email.startribune.com/view/682722d19a69bd78a466d577t188k.b82/5dd7ee01", text: "web page" },
      { href: strib("https://www.startribune.com?utm_source=newsletter"), text: "", alt: "star tribune logo" },
      { href: strib(a1), text: "How thousands of people were picked up during Operation Metro Surge, then quickly disappeared" },
      { href: strib(a1), text: "Read more" },
      { href: strib("https://sli.startribune.com/click?s=116412&sz=116x15"), text: "" },
      { href: strib(a2), text: "Here are the winning recipes from our 2026 Holiday Cookie Contest" },
      { href: "https://link.email.startribune.com/oc/682722d19a69bd78a466d577t188k.b82/098b168e&newsletter=Best Of The Week", text: "Unsubscribe" },
      { href: "https://link.email.startribune.com/manage/7v1/preferences?email=x", text: "Manage" }
    ];
    expect(classifyMailLink(strib(a1), anchors[2].text, { from: STRIB })).toMatchObject({ kind: "article", url: a1, open: true });
    expect(articleLinksFromAnchors(anchors, { from: STRIB }).map((l) => [l.url, l.title])).toEqual([
      [a1, anchors[2].text],
      [a2, anchors[5].text]
    ]);
  });
});

describe("isTrackerUrl", () => {
  it("knows a click-tracker from an article's own address", async () => {
    const { isTrackerUrl } = await import("../mail-articles.js");
    expect(isTrackerUrl("https://click.e.economist.com/u/?qs=abc")).toBe(true);
    expect(isTrackerUrl("https://nl.nytimes.com/f/a/xyz")).toBe(true);
    expect(isTrackerUrl("https://www.economist.com/leaders/2026/12/04/the-tariff-trap")).toBe(false);
    expect(isTrackerUrl("https://www.minnpost.com/politics/2026/12/a-story-about-things/")).toBe(false);
  });
});
