// Listen moving on to the next item (owner, 2026-12-10: "the listen queue seems to
// be struggling to consistently play the next piece of audio after an article
// (maybe podcast too) finishes", after the narration catch-all). Two causes,
// checked here against the real app.js functions:
//   1. fetching an article's text waited up to 16 s for the page's audio search,
//      so the hand-off to a not-yet-fetched article stalled (and with the screen
//      locked, iOS could suspend the app before it finished);
//   2. the phone's own queue stops in front of an article with no text yet, so
//      the hand-off depended on the app at all. Now such an article is fetched
//      ahead of time and the upcoming list rebuilt.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../app.js", import.meta.url), "utf8");
function extract(name) {
  const m = new RegExp(`\\n((?:async )?function ${name}\\()`).exec(SRC);
  if (!m) throw new Error(`function ${name} not found in app.js`);
  const start = m.index + 1;
  return SRC.slice(start, SRC.indexOf("\n}\n", start) + 2);
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("fetching an article's text doesn't wait for the page's audio search", () => {
  function build({ visibility = "visible", server, page }) {
    const persisted = [];
    const env = {
      document: { visibilityState: visibility },
      subscriberPaperFor: () => null,
      newsArticleReader: () => ({ extract: () => page }),
      ARTICLE_DOM_EXTRACTOR_SOURCE: "x", TEASER_MAX_CHARS: 2500,
      callNetlifyFunction: async () => server,
      parseNativeAudio: (raw) => raw?.audio || "",
      parseNativeExtractResult: (raw) => (raw?.text ? { text: raw.text } : null),
      chooseLongerResult: (a, b) => (a && b ? (a.text.length >= b.text.length ? a : b) : a || b),
      nativeExtractBlockReason: () => "", looksLikeTeaser: () => false, notePaperTeaser: () => {},
      // Early text (2026-12-14): a reader with no addListener falls back to a plain extract.
      extractWithPartial: (reader, opts) => reader.extract(opts), showArticlePartial: () => {},
      persist: () => persisted.push(1)
    };
    const body = `const { ${Object.keys(env).join(", ")} } = env;
      const articleLiveFetches = new Map();
      ${extract("fetchArticleBodyLive")}
      return { fetchArticleBodyLive };`;
    return { ...new Function("env", body)(env), persisted }; // eslint-disable-line no-new-func
  }

  it("returns the server's text without waiting for the page; its narration attaches when it arrives", async () => {
    let release;
    const page = new Promise((r) => { release = r; });
    const { fetchArticleBodyLive, persisted } = build({ server: { text: "<p>server text</p>" }, page });
    const article = { id: "a1", url: "https://example.org/story" };
    const res = await fetchArticleBodyLive(article); // resolves although the page hasn't answered
    expect(res.text).toBe("<p>server text</p>");
    expect(article.narrationUrl).toBeUndefined();
    release({ audio: "https://cdn.example.org/narration/story.mp3" });
    await tick(); await tick();
    expect(article.narrationUrl).toBe("https://cdn.example.org/narration/story.mp3");
    expect(persisted.length).toBe(1);
  });

  it("still uses the page's text when the server has none", async () => {
    const { fetchArticleBodyLive } = build({ server: { error: "403" }, page: Promise.resolve({ text: "<p>page text</p>", audio: "" }) });
    expect((await fetchArticleBodyLive({ id: "a2", url: "https://example.org/b" })).text).toBe("<p>page text</p>");
  });

  it("doesn't load the page at all while the app is in the background", async () => {
    let loads = 0;
    const page = { then() { loads++; return this; } };
    const { fetchArticleBodyLive } = build({ visibility: "hidden", server: { text: "<p>t</p>" }, page });
    await fetchArticleBodyLive({ id: "a3", url: "https://example.org/c" });
    expect(loads).toBe(0);
  });
});

describe("an upcoming article with no text is fetched ahead of time", () => {
  function build(results) {
    const calls = [];
    let requeued = 0;
    const env = {
      ensureArticleText: async (id) => { calls.push(id); return results[id] ?? { ok: true }; },
      queueNativeUpcoming: () => { requeued++; }
    };
    const body = `const { ${Object.keys(env).join(", ")} } = env;
      let listenGenId = 7;
      ${extract("prefetchQueuedArticle")}
      return { prefetchQueuedArticle, bump: () => { listenGenId++; } };`;
    return { ...new Function("env", body)(env), calls, requeued: () => requeued }; // eslint-disable-line no-new-func
  }

  it("fetches it, then rebuilds the phone's upcoming list", async () => {
    const t = build({});
    const session = { genId: 7 };
    t.prefetchQueuedArticle(session, { id: "a1" });
    t.prefetchQueuedArticle(session, { id: "a2" }); // one at a time
    await tick(); await tick();
    expect(t.calls).toEqual(["a1"]);
    expect(t.requeued()).toBe(1);
    expect(session.prefetching).toBe(null);
  });

  it("doesn't retry an article that failed, and doesn't rebuild for it", async () => {
    const t = build({ bad: { ok: false } });
    const session = { genId: 7 };
    t.prefetchQueuedArticle(session, { id: "bad" });
    await tick(); await tick();
    t.prefetchQueuedArticle(session, { id: "bad" });
    await tick();
    expect(t.calls).toEqual(["bad"]);
    expect(t.requeued()).toBe(0);
  });

  it("does nothing more once Listen has moved on to another session", async () => {
    const t = build({});
    const session = { genId: 7 };
    t.prefetchQueuedArticle(session, { id: "a1" });
    t.bump();
    await tick(); await tick();
    expect(t.requeued()).toBe(0);
  });
});

describe("the upcoming list asks for a missing article's text", () => {
  it("queueNativeUpcoming calls prefetchQueuedArticle where the text is missing", () => {
    expect(extract("queueNativeUpcoming")).toMatch(/if \(!text\) \{ prefetchQueuedArticle\(session, a\); break; \}/);
  });
});
