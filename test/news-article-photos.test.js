import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { prepareArticleListenText } from "../tts-article-text.mjs";

const require = createRequire(import.meta.url);
const { extractArticleFromHtml, photoFromImgTag } = require("../netlify/functions/_article-extract.js");

// Articles in Liv's reader keep their photos (owner, 2026-12-13).
const para = (n) => `<p>A paragraph of real article text, comfortably long enough to count as body ${n}.</p>`;

describe("server extractor: article photos", () => {
  const page = `<html><head><meta property="og:image" content="https://cdn.example.com/lead.jpg"></head><body>
    <header><img src="https://cdn.example.com/site-logo.png" width="400"></header>
    <article>
      <figure><img src="/img/one-small.jpg" srcset="/img/one-600.jpg 600w, /img/one-1200.jpg 1200w" alt="A &amp; B"></figure>
      ${para(1)}
      <img class="author-headshot" src="https://cdn.example.com/face.jpg">
      <img src="https://cdn.example.com/pixel.gif" width="1" height="1">
      ${para(2)}
      <p><img data-src="https://cdn.example.com/two.jpg" src="data:image/gif;base64,R0lGOD"></p>
      ${para(3)}
      <img src="https://cdn.example.com/chart.svg">
    </article></body></html>`;

  it("keeps the article's pictures in place, best size, resolved against the page", () => {
    const { text } = extractArticleFromHtml(page, "other", { photos: true, baseUrl: "https://news.example.com/2026/12/story" });
    expect(text).toBe([
      '<figure class="article-photo"><img src="https://news.example.com/img/one-1200.jpg" alt="A &amp; B"></figure>',
      para(1),
      para(2),
      '<figure class="article-photo"><img src="https://cdn.example.com/two.jpg" alt=""></figure>',
      para(3)
    ].join("\n"));
  });

  it("is off unless asked for (the Dutch reader and imports are unchanged)", () => {
    expect(extractArticleFromHtml(page, "other").text).not.toContain("<img");
  });

  it("falls back to the page's lead picture when the body has none", () => {
    const html = `<head><meta content="https://cdn.example.com/lead.jpg" property="og:image"></head><article>${para(1)}${para(2)}${para(3)}</article>`;
    const { text } = extractArticleFromHtml(html, "other", { photos: true, baseUrl: "https://x.example.com/a" });
    expect(text.startsWith('<figure class="article-photo"><img src="https://cdn.example.com/lead.jpg" alt=""></figure>\n<p>')).toBe(true);
  });

  it("adds the lead picture to a JSON-LD body too, and no http or svg pictures", () => {
    const body = [1, 2, 3, 4].map((n) => `Paragraph ${n} of the story, written out at enough length that the JSON-LD article body path takes it.`).join("\n\n");
    const ld = `<script type="application/ld+json">${JSON.stringify({ articleBody: body })}</script>`;
    expect(extractArticleFromHtml(`<meta property="og:image" content="https://c.example.com/p.jpg">${ld}`, "other", { photos: true }).text)
      .toMatch(/^<figure class="article-photo"><img src="https:\/\/c\.example\.com\/p\.jpg"/);
    expect(extractArticleFromHtml(`<meta property="og:image" content="http://c.example.com/p.jpg">${ld}`, "other", { photos: true }).text).not.toContain("<img");
    expect(extractArticleFromHtml(`<meta property="og:image" content="https://c.example.com/p.svg">${ld}`, "other", { photos: true }).text).not.toContain("<img");
  });

  it("photos still need three paragraphs of text to count as an article", () => {
    const html = `<article><img src="https://c.example.com/a.jpg"><img src="https://c.example.com/b.jpg"><img src="https://c.example.com/c.jpg">${para(1)}</article>`;
    expect(extractArticleFromHtml(html, "other", { photos: true }).text).toBeNull();
  });

  it("photos don't change what Listen reads", () => {
    const { text } = extractArticleFromHtml(page, "other", { photos: true, baseUrl: "https://news.example.com/s" });
    const without = extractArticleFromHtml(page, "other").text;
    expect(prepareArticleListenText({ title: "T", text }).text).toBe(prepareArticleListenText({ title: "T", text: without }).text);
  });

  it("photoFromImgTag skips logos, icons and tiny images", () => {
    expect(photoFromImgTag('<img src="https://c.example.com/logo.png">')).toBe("");
    expect(photoFromImgTag('<img class="icon" src="https://c.example.com/a.png">')).toBe("");
    expect(photoFromImgTag('<img src="https://c.example.com/a.jpg" width="80">')).toBe("");
    expect(photoFromImgTag('<img src="https://c.example.com/lead-image.jpg">')).toBe("https://c.example.com/lead-image.jpg");
  });
});
