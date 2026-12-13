import { describe, it, expect } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const Images = require("../netlify/functions/_news-images.js");
const Feeds = require("../netlify/functions/_news-feeds.js");

describe("feed pictures from item HTML", () => {
  it("takes the first real image and skips tracking pixels", () => {
    const html = `<![CDATA[<img src="https://www.npr.org/p.gif" width="1" height="1"><img src="https://media.npr.org/a.jpg?s=1&amp;c=2" alt="x"><img src="https://b.jpg">]]>`;
    expect(Feeds.imageFromHtml(html)).toBe("https://media.npr.org/a.jpg?s=1&c=2");
    expect(Feeds.imageFromHtml(`<img src="http://insecure.jpg">`)).toBe("");
    expect(Feeds.imageFromHtml(`<img src="https://x/tracking/pixel.png">`)).toBe("");
    expect(Feeds.imageFromHtml("")).toBe("");
  });
  it("parseFeed reads NPR-style content:encoded pictures", () => {
    const xml = `<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><item><title>A</title><link>https://www.npr.org/2026/12/12/1/a</link><description>d</description><content:encoded><![CDATA[<img src="https://media.npr.org/a.jpg"/><p>t</p>]]></content:encoded><pubDate>Sat, 12 Dec 2026 09:05:15 -0500</pubDate></item></channel></rss>`;
    expect(Feeds.parseFeed(xml)[0].image).toBe("https://media.npr.org/a.jpg");
  });
});

describe("hourly picture fill", () => {
  it("picks one row per story, https only, capped", () => {
    const rows = [{ id: "a", url: "https://e/1" }, { id: "a", url: "https://e/1" }, { id: "b", url: "http://e/2" }, { id: "c", url: "https://e/3" }, { id: "d", url: "https://e/4" }];
    expect(Images.pickStories(rows, 2)).toEqual([{ id: "a", url: "https://e/1" }, { id: "c", url: "https://e/3" }]);
  });
  it("stores the picture, or \"\" once tried, never over an existing one", async () => {
    const calls = [];
    const fetchImpl = async (url, opts = {}) => {
      calls.push({ url, method: opts.method || "GET", body: opts.body && JSON.parse(opts.body) });
      if (!opts.method) return { ok: true, json: async () => [{ id: "a", url: "https://e/1" }, { id: "b", url: "https://e/2" }] };
      return { ok: true };
    };
    const fetchMeta = async (url) => (url.endsWith("/1") ? { image: "https://img/1.jpg" } : {});
    const out = await Images.fillImages("k", { fetchImpl, fetchMeta, nowMs: Date.parse("2026-12-12T12:00:00Z") });
    expect(out).toMatchObject({ candidates: 2, found: 1, patched: 2 });
    expect(calls[0].url).toContain("image=is.null");
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches[0].url).toContain("id=eq.a&image=is.null");
    expect(patches[0].body.image).toBe("https://img/1.jpg");
    expect(patches[1].body.image).toBe("");
  });
});
