import { describe, it, expect } from "vitest";
import { classifyMailLink, articleLinksFromAnchors, paperForSender, isNewsSender, linkHostLabel } from "../mail-articles.js";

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
    const blog = classifyMailLink("https://example.com/blog/how-we-built-our-new-kitchen", "How we built our new kitchen", { from: "Friend <a@gmail.com>" });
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
