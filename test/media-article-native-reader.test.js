import { describe, it, expect } from "vitest";
import {
  SUBSCRIBER_PAPERS,
  subscriberPaperFor,
  bodyTextLength,
  looksLikeTeaser,
  chooseLongerResult,
  parseNativeExtractResult,
  pickNarrationUrl,
  parseNativeAudio,
  narrationLengthFits,
  nativeExtractBlockReason,
  articleDomExtractor,
  ARTICLE_DOM_EXTRACTOR_SOURCE,
  TEASER_MAX_CHARS
} from "../article-native-reader.js";

describe("subscriberPaperFor", () => {
  it("matches the three papers by URL host", () => {
    expect(subscriberPaperFor({ url: "https://www.economist.com/china/2026/09/25/the-rise-of-therapy-in-china" })?.key).toBe("economist");
    expect(subscriberPaperFor({ url: "https://www.nytimes.com/2026/09/30/us/x.html" })?.key).toBe("nyt");
    expect(subscriberPaperFor({ url: "https://www.startribune.com/some-story/601234567" })?.key).toBe("startribune");
  });
  it("falls back to the publication key", () => {
    expect(subscriberPaperFor({ url: "not a url", publication: "economist" })?.key).toBe("economist");
  });
  it("returns null for other sites, including look-alike hosts", () => {
    expect(subscriberPaperFor({ url: "https://example.com/a", publication: "other" })).toBeNull();
    expect(subscriberPaperFor({ url: "https://notnytimes.com/a" })).toBeNull();
  });
  it("every paper has an https login URL and a bare cookie domain", () => {
    for (const p of SUBSCRIBER_PAPERS) {
      expect(p.loginUrl.startsWith("https://")).toBe(true);
      expect(p.cookieDomain).not.toMatch(/^\.|\//);
    }
  });
});

describe("teaser detection and result choice", () => {
  const para = (n) => `<p>${"word ".repeat(n)}</p>`;
  it("measures text without tags or entities", () => {
    expect(bodyTextLength("<p>a &amp; b</p>")).toBe(3); // "a b"
  });
  it("flags short bodies as teasers, not empty or long ones", () => {
    expect(looksLikeTeaser(para(50))).toBe(true);
    expect(looksLikeTeaser("")).toBe(false);
    expect(looksLikeTeaser(para(TEASER_MAX_CHARS))).toBe(false);
  });
  it("picks the longer result and handles nulls", () => {
    const short = { text: para(10) };
    const long = { text: para(100) };
    expect(chooseLongerResult(short, long)).toBe(long);
    expect(chooseLongerResult(long, null)).toBe(long);
    expect(chooseLongerResult(null, { error: "x" })).toBeNull();
  });
});

describe("parseNativeExtractResult", () => {
  it("parses the extractor JSON and finalUrl", () => {
    const r = parseNativeExtractResult({ json: JSON.stringify({ title: "T", author: "", date: "", text: "<p>x</p>" }), finalUrl: "https://e.com/a" });
    expect(r).toEqual({ title: "T", author: "", date: "", text: "<p>x</p>", finalUrl: "https://e.com/a", audioUrl: "" });
  });
  it("passes on the paper's narration when the page had one", () => {
    const r = parseNativeExtractResult({ json: JSON.stringify({ text: "<p>x</p>", audioCandidates: ["https://www.economist.com/media-assets/audio/049%20Leaders%20-%20Tariffs-abc.mp3"] }) });
    expect(r.audioUrl).toBe("https://www.economist.com/media-assets/audio/049%20Leaders%20-%20Tariffs-abc.mp3");
  });
  it("returns null for null, bad JSON or empty text", () => {
    expect(parseNativeExtractResult({ json: "null" })).toBeNull();
    expect(parseNativeExtractResult({ json: "{" })).toBeNull();
    expect(parseNativeExtractResult({ json: JSON.stringify({ text: "  " }) })).toBeNull();
    expect(parseNativeExtractResult(undefined)).toBeNull();
  });
});

// A minimal DOM stand-in: enough of querySelector/querySelectorAll/closest for
// the extractor, so it can run without a browser.
function fakeDocument({ meta = {}, title = "", nodes = [], html = "", gateway = false }) {
  const mk = (tag, text, cls = "", attrs = {}) => ({
    tagName: tag.toUpperCase(), textContent: text, attrs: { class: cls, ...attrs }, children: [], parentElement: null,
    getAttribute(n) { return this.attrs[n] ?? null; },
    closest() { return null; },
    querySelectorAll(sel) { return sel === "p, h2, h3, h4, blockquote" ? this.children : []; }
  });
  const body = mk("section", "", "", { name: "articleBody" });
  body.children = nodes.map(([tag, text, cls]) => { const n = mk(tag, text, cls); n.parentElement = body; return n; });
  return {
    title,
    documentElement: { outerHTML: html },
    querySelector(sel) {
      if (sel.includes("gateway-content")) return gateway ? {} : null;
      const m = sel.match(/^meta\[(?:property|name)="([^"]+)"\]$/);
      if (m) return meta[m[1]] ? { getAttribute: () => meta[m[1]] } : null;
      return null;
    },
    querySelectorAll(sel) { return sel === 'section[name="articleBody"]' ? [body] : []; }
  };
}

describe("pickNarrationUrl", () => {
  it("prefers the paper's own audio file, skipping podcast hosts and non-audio", () => {
    expect(pickNarrationUrl([
      "https://sphinx.acast.com/p/economist/podcast.mp3",
      "https://www.economist.com/img/b/1280/720/90/media-assets/image/x.jpg",
      "https://cdn.example.net/narration/a.mp3",
      "https://www.economist.com/media-assets/audio/a.mp3"
    ])).toBe("https://www.economist.com/media-assets/audio/a.mp3");
  });
  it("NYT (seen on a real page 2026-12-08): its narrated-articles file, a person's reading over the automated voice", () => {
    const synth = "https://static.nytimes.com/narrated-articles/synthetic/article-a40ac27e-2851-5b20-a2cb-3fbbe622f05f-job-1767175360490.mp3";
    const human = "https://static.nytimes.com/narrated-articles/2026/12/08/business/media/viral-video.mp3";
    const promo = "https://static01.nyt.com/podcasts/the-daily/promo.mp3";
    expect(pickNarrationUrl([promo, synth])).toBe(synth);
    expect(pickNarrationUrl([synth, human, promo])).toBe(human);
  });
  it("takes another host's audio file when the paper has none, and rejects http and junk", () => {
    expect(pickNarrationUrl(["http://www.economist.com/a.mp3", "not a url", "https://cdn.example.net/n/a.m4a?sig=1"])).toBe("https://cdn.example.net/n/a.m4a?sig=1");
    expect(pickNarrationUrl([])).toBe("");
    expect(pickNarrationUrl(undefined)).toBe("");
    expect(pickNarrationUrl(["https://megaphone.fm/x.mp3"])).toBe("");
  });
});

describe("articleDomExtractor", () => {
  it("is a self-contained script that parses as JavaScript", () => {
    expect(() => new Function(ARTICLE_DOM_EXTRACTOR_SOURCE)).not.toThrow();
  });
  it("extracts paragraphs and metadata, skipping boilerplate and promos", () => {
    const long = "A paragraph of real article text that is comfortably long enough.";
    globalThis.document = fakeDocument({
      meta: { "og:title": "The rise of therapy in China", author: "Staff" },
      nodes: [["p", long + " 1"], ["p", "Subscribe"], ["h2", "A subheading here"], ["p", long + " 2"], ["p", "Promo text that is long enough to count", "promo-box"], ["p", long + " 3"]]
    });
    try {
      const out = JSON.parse(articleDomExtractor());
      expect(out.title).toBe("The rise of therapy in China");
      expect(out.author).toBe("Staff");
      expect(out.text).toBe(`<p>${long} 1</p>\n<h3>A subheading here</h3>\n<p>${long} 2</p>\n<p>${long} 3</p>`);
    } finally { delete globalThis.document; }
  });
  it("collects audio files from <audio> elements and the page's JSON (escaped slashes too)", () => {
    const long = "A paragraph of real article text that is comfortably long enough.";
    const doc = fakeDocument({ nodes: [["p", long + " 1"], ["p", long + " 2"], ["p", long + " 3"]] });
    const baseAll = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = (sel) => {
      if (sel.startsWith("audio[src]")) return [{ src: "https://www.economist.com/media-assets/audio/el.mp3", getAttribute: () => null }];
      if (sel.startsWith("script#__NEXT_DATA__")) return [{ textContent: '{"audio":{"url":"https:\\/\\/www.economist.com\\/media-assets\\/audio\\/json.mp3"},"img":"https://x.com/a.jpg"}' }];
      return baseAll(sel);
    };
    globalThis.document = doc;
    try {
      const out = JSON.parse(articleDomExtractor());
      expect(out.audioCandidates).toEqual(["https://www.economist.com/media-assets/audio/el.mp3", "https://www.economist.com/media-assets/audio/json.mp3"]);
      // and the same through the real script string the phone runs
      expect(JSON.parse(new Function("return " + ARTICLE_DOM_EXTRACTOR_SOURCE)()).audioCandidates).toHaveLength(2);
    } finally { delete globalThis.document; }
  });
  it("reads NYT's inline window.__preloadedData script for its narration", () => {
    const long = "A paragraph of real article text that is comfortably long enough.";
    const doc = fakeDocument({ nodes: [["p", long + " 1"], ["p", long + " 2"], ["p", long + " 3"]] });
    const baseAll = doc.querySelectorAll.bind(doc);
    const preloaded = 'window.__preloadedData = {"featuredAudio":{"asset":{"audioContentType":"SYNTHETIC_NARRATION","fileUrl":"https:\\u002F\\u002Fstatic.nytimes.com\\u002Fnarrated-articles\\u002Fsynthetic\\u002Farticle-1.mp3"}}};';
    doc.querySelectorAll = (sel) => {
      if (sel === "script:not([src])") return [{ type: "", textContent: "window.ads = {a:1};" }, { type: "", textContent: preloaded }];
      if (sel.startsWith("audio[src]") || sel.startsWith("script#__NEXT_DATA__")) return [];
      return baseAll(sel);
    };
    globalThis.document = doc;
    try {
      const out = JSON.parse(articleDomExtractor());
      expect(out.audioCandidates).toEqual(["https://static.nytimes.com/narrated-articles/synthetic/article-1.mp3"]);
      expect(pickNarrationUrl(out.audioCandidates)).toBe("https://static.nytimes.com/narrated-articles/synthetic/article-1.mp3");
    } finally { delete globalThis.document; }
  });
  it("returns \"null\" when there isn't an article", () => {
    globalThis.document = fakeDocument({ nodes: [["p", "Only one paragraph of text here."]] });
    try { expect(articleDomExtractor()).toBe("null"); } finally { delete globalThis.document; }
  });
});

describe("why the phone's page had no article", () => {
  it("reports a bot check (NYT's DataDome, or Cloudflare)", () => {
    globalThis.document = fakeDocument({ html: '<html><body><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=x"></iframe></body></html>' });
    try { expect(JSON.parse(articleDomExtractor())).toEqual({ blocked: "challenge" }); } finally { delete globalThis.document; }
    globalThis.document = fakeDocument({ html: '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate"></script>' });
    try { expect(JSON.parse(articleDomExtractor())).toEqual({ blocked: "challenge" }); } finally { delete globalThis.document; }
  });
  it("reports the paper's sign-in wall", () => {
    globalThis.document = fakeDocument({ gateway: true, nodes: [["p", "Only one paragraph of text here."]] });
    try { expect(JSON.parse(articleDomExtractor())).toEqual({ blocked: "paywall" }); } finally { delete globalThis.document; }
  });
  it("an article wins over a bot-check script left on the page", () => {
    const long = "A paragraph of real article text that is comfortably long enough.";
    globalThis.document = fakeDocument({ html: "captcha-delivery.com", nodes: [["p", long + " 1"], ["p", long + " 2"], ["p", long + " 3"]] });
    try { expect(JSON.parse(articleDomExtractor()).text).toContain(long); } finally { delete globalThis.document; }
  });
  it("nativeExtractBlockReason reads the reason, and only a known one", () => {
    expect(nativeExtractBlockReason({ json: JSON.stringify({ blocked: "challenge" }) })).toBe("challenge");
    expect(nativeExtractBlockReason({ json: JSON.stringify({ blocked: "paywall" }) })).toBe("paywall");
    expect(nativeExtractBlockReason({ json: JSON.stringify({ blocked: "other" }) })).toBe("");
    expect(nativeExtractBlockReason({ json: "null" })).toBe("");
    expect(nativeExtractBlockReason(null)).toBe("");
    expect(parseNativeExtractResult({ json: JSON.stringify({ blocked: "challenge" }) })).toBeNull();
  });
});


// Any publisher (ECONOMIST_AUDIO_DESIGN.md §7).
describe("narration on other sites", () => {
  const long = "A paragraph of real article text that is comfortably long enough.";
  function docWith({ meta = {}, scripts = [], audioEls = [], links = [], noArticle = false } = {}) {
    const doc = fakeDocument({ meta, nodes: noArticle ? [] : [["p", long + " 1"], ["p", long + " 2"], ["p", long + " 3"]] });
    const baseAll = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = (sel) => {
      if (sel.startsWith("audio[src]")) return audioEls.map((src) => ({ src, getAttribute: () => src }));
      if (sel.startsWith('link[rel="enclosure"]')) return links.map((href) => ({ href }));
      if (sel.startsWith("script#__NEXT_DATA__")) return [];
      if (sel === "script:not([src])") return scripts.map((t) => ({ type: "", textContent: t }));
      return baseAll(sel);
    };
    return doc;
  }
  function run(doc) {
    globalThis.document = doc;
    try { return JSON.parse(articleDomExtractor()); } finally { delete globalThis.document; }
  }
  it("finds the page's declared audio (og:audio, enclosure links)", () => {
    expect(run(docWith({ meta: { "og:audio": "https://cdn.example.org/a/story.mp3" } })).audioCandidates).toEqual(["https://cdn.example.org/a/story.mp3"]);
    expect(run(docWith({ links: ["https://cdn.example.org/b/story.m4a"] })).audioCandidates).toEqual(["https://cdn.example.org/b/story.m4a"]);
  });
  it("takes a script's audio file only when it's labelled as narration / listen / audio", () => {
    const out = run(docWith({ scripts: [
      'var player = { narrationUrl: "https://media.example.org/narration/story-1.mp3" };',
      'var sounds = { clickSound: "https://www.example.org/ui/click.mp3" };',
      'window.cfg = {"listen":{"src":"https:\\/\\/media.example.org\\/listen\\/story-2.mp3"}};'
    ] }));
    expect(out.audioCandidates).toEqual(["https://media.example.org/narration/story-1.mp3", "https://media.example.org/listen/story-2.mp3"]);
  });
  it("returns the audio even when the page's text couldn't be read there", () => {
    const out = run(docWith({ noArticle: true, audioEls: ["https://audio.beyondwords.io/a/b/story.mp3"] }));
    expect(out).toEqual({ text: "", audioCandidates: ["https://audio.beyondwords.io/a/b/story.mp3"] });
    expect(parseNativeExtractResult({ json: JSON.stringify(out) })).toBeNull();
    expect(parseNativeAudio({ json: JSON.stringify(out) })).toBe("https://audio.beyondwords.io/a/b/story.mp3");
    expect(parseNativeAudio({ json: "null" })).toBe("");
    expect(parseNativeAudio(null)).toBe("");
  });
  it("prefers a narration service's or a narration-named file over other audio; never podcast or ad hosts", () => {
    expect(pickNarrationUrl(["https://cdn.example.org/sounds/jingle.mp3", "https://audio.beyondwords.io/p/1/story.mp3"])).toBe("https://audio.beyondwords.io/p/1/story.mp3");
    expect(pickNarrationUrl(["https://cdn.example.org/sounds/jingle.mp3", "https://cdn.example.org/tts/story.mp3"])).toBe("https://cdn.example.org/tts/story.mp3");
    expect(pickNarrationUrl(["https://traffic.omny.fm/d/clips/x.mp3", "https://cdn.adswizz.com/ad.mp3"])).toBe("");
  });
});

describe("narrationLengthFits", () => {
  const words = (n) => "<p>" + Array.from({ length: n }, () => "word").join(" ") + "</p>"; // ~5 chars a word
  it("accepts a reading of about the right length", () => {
    // 1,600 words ≈ 1,330 'words' by the 6-char estimate → ~500 s expected
    expect(narrationLengthFits(600, words(1600))).toBe(true);
    expect(narrationLengthFits(300, words(1600))).toBe(true);
  });
  it("rejects a clip or a whole episode", () => {
    expect(narrationLengthFits(30, words(1600))).toBe(false); // a promo
    expect(narrationLengthFits(3600, words(1600))).toBe(false); // an hour-long podcast
    expect(narrationLengthFits(12, words(200))).toBe(false); // under 20 s
  });
  it("trusts the file when it can't tell", () => {
    expect(narrationLengthFits(0, words(1600))).toBe(true);
    expect(narrationLengthFits(NaN, words(1600))).toBe(true);
    expect(narrationLengthFits(30, "<p>short</p>")).toBe(true);
    expect(narrationLengthFits(30, "")).toBe(true);
  });
});
