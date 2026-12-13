// Listen's one search: the Best result across music, podcasts, radio and books,
// the section order, and the catalog fetchers (LISTEN_SEARCH_DESIGN.md §5).
import { describe, it, expect } from "vitest";
import { nameScore, scoreCandidate, rankListenSearch, looksLikeFeedUrl, foldName } from "../listen-search-rank.js";
import { searchPodcastShows, searchPodcastEpisodes, searchBooks, withTimeout } from "../listen-search-sources.js";

const song = (title, sub, index, extra = {}) => ({ type: "song", title, sub, index, ...extra });
const artist = (title, index, extra = {}) => ({ type: "artist", title, index, ...extra });
const album = (title, sub, index, extra = {}) => ({ type: "album", title, sub, index, ...extra });
const podcast = (title, sub, index, extra = {}) => ({ type: "podcast", title, sub, index, key: index, ...extra });
const station = (title, index, extra = {}) => ({ type: "station", title, index, ...extra });
const book = (title, sub, index, extra = {}) => ({ type: "book", title, sub, index, key: index, ...extra });

describe("nameScore", () => {
  it("is 1 for the same name, ignoring case, accents, punctuation, '&' and a leading 'The'", () => {
    expect(nameScore("this american life", "This American Life")).toBe(1);
    expect(nameScore("Beyonce", "Beyoncé")).toBe(1);
    expect(nameScore("mumford and sons", "Mumford & Sons")).toBe(1);
    expect(nameScore("beatles", "The Beatles")).toBe(1);
    expect(nameScore("hardcore history", "Hardcore History!")).toBe(1);
  });
  it("ranks a name that starts with the query above one that only contains it", () => {
    const starts = nameScore("this american life", "This American Life Live");
    const contains = nameScore("this american life", "The Best of This American Life");
    expect(starts).toBeLessThan(1);
    expect(contains).toBeLessThan(starts);
  });
  it("credits a half-typed query", () => {
    expect(nameScore("this american li", "This American Life")).toBeGreaterThanOrEqual(0.8);
  });
  it("gives partial overlap a low score and nothing for no overlap", () => {
    expect(nameScore("this american life", "American Pie")).toBeLessThan(0.3);
    expect(nameScore("this american life", "Bohemian Rhapsody")).toBe(0);
    expect(nameScore("", "x")).toBe(0);
  });
});

describe("rankListenSearch", () => {
  it("'This American Life' → the podcast, not songs or albums that share words", () => {
    const groups = {
      music: [
        song("American Life", "Madonna", 0, { bestMatch: true }),
        song("This Life", "Someone", 1),
        album("American Life", "Madonna", 0),
      ],
      podcasts: [podcast("This American Life", "This American Life", 0), podcast("Serial", "Serial Productions", 1)],
      episodes: [{ type: "episode", title: "Rebroadcast", sub: "This American Life", index: 0 }],
      radio: [station("WBEZ", 0)],
      books: [book("This American Life: Stories", "Ira Glass", 0)],
    };
    const r = rankListenSearch("This American Life", groups);
    expect(r.best.group).toBe("podcasts");
    expect(r.best.title).toBe("This American Life");
    expect(r.order[0]).toBe("podcasts");
  });
  it("…even when Apple Music has a song with exactly that title as its top hit", () => {
    const r = rankListenSearch("This American Life", {
      music: [song("This American Life", "Some Band", 0, { bestMatch: true })],
      podcasts: [podcast("This American Life", "This American Life", 0)],
    });
    expect(r.best.group).toBe("podcasts");
  });
  it("'Olivia Rodrigo' → her artist page, over a fan podcast named after her", () => {
    const r = rankListenSearch("Olivia Rodrigo", {
      music: [song("drivers license", "Olivia Rodrigo", 0), artist("Olivia Rodrigo", 0, { bestMatch: true }), album("GUTS", "Olivia Rodrigo", 0)],
      podcasts: [podcast("Olivia Rodrigo Fan Pod", "Fans", 0)],
    });
    expect(r.best.group).toBe("music");
    expect(r.best.type).toBe("artist");
    expect(r.order[0]).toBe("music");
  });
  it("a song named with its artist ('drivers license olivia rodrigo') → the song", () => {
    const r = rankListenSearch("drivers license olivia rodrigo", {
      music: [song("drivers license", "Olivia Rodrigo", 0), artist("Olivia Rodrigo", 0)],
      podcasts: [podcast("Pop Culture Happy Hour", "NPR", 0)],
    });
    expect(r.best.type).toBe("song");
  });
  it("a station by name → the station", () => {
    const r = rankListenSearch("The Current", {
      music: [song("Current", "Someone", 0), album("Currents", "Tame Impala", 0)],
      radio: [station("The Current", 0), station("Current FM", 1)],
    });
    expect(r.best.group).toBe("radio");
  });
  it("a book by title → the book", () => {
    const r = rankListenSearch("Project Hail Mary", {
      music: [album("Project Hail Mary (Original Score)", "Composer", 0), song("Hail Mary", "2Pac", 0)],
      books: [book("Project Hail Mary", "Andy Weir", 0)],
    });
    expect(r.best.group).toBe("books");
  });
  it("music wins a tie in the section order (Luke's music-first order)", () => {
    const r = rankListenSearch("Serial", {
      music: [song("Serial", "X", 0)],
      podcasts: [podcast("Serial", "Y", 0, { type: "song" })], // same weight on purpose
    });
    expect(r.order).toEqual(["music", "podcasts"]);
  });
  it("something already yours gets the nod between equal matches", () => {
    const r = rankListenSearch("The Daily", {
      podcasts: [podcast("The Daily", "NYT", 1, { yours: true }), podcast("The Daily", "Other", 0)],
    });
    expect(r.best.sub).toBe("NYT");
  });
  it("your own episodes and books are listed, never offered as the Best result", () => {
    const r = rankListenSearch("Mumford", {
      library: [{ type: "library", title: "Mumford", sub: "Song Exploder", index: 0 }],
      music: [song("Little Lion Man", "Mumford & Sons", 0)],
    });
    expect(r.best.group).toBe("music");
    expect(r.order).toContain("library");
  });
  it("no Best result when nothing really matches; empty groups aren't listed", () => {
    const r = rankListenSearch("zzqx", { music: [song("Hello", "Adele", 0)], podcasts: [] });
    expect(r.best).toBe(null);
    expect(r.order).toEqual(["music"]);
  });
  it("handles nothing at all", () => {
    expect(rankListenSearch("x", {})).toEqual({ best: null, order: [], scores: {} });
  });
  it("scoreCandidate ignores a candidate without a title", () => {
    expect(scoreCandidate("x", { type: "song" })).toBe(0);
    expect(scoreCandidate("x", null)).toBe(0);
  });
});

describe("looksLikeFeedUrl / foldName", () => {
  it("spots a pasted feed link", () => {
    expect(looksLikeFeedUrl("https://feeds.simplecast.com/abc")).toBe(true);
    expect(looksLikeFeedUrl("http://example.com/rss.xml")).toBe(true);
    expect(looksLikeFeedUrl("this american life")).toBe(false);
    expect(looksLikeFeedUrl("https://x y")).toBe(false);
  });
  it("folds names for comparing", () => {
    expect(foldName("The Rest Is History")).toBe("rest is history");
  });
});

const fakeFetch = (body, { ok = true, status = 200 } = {}) => {
  const calls = [];
  const fn = async (url) => { calls.push(url); return { ok, status, json: async () => body }; };
  fn.calls = calls;
  return fn;
};

describe("listen-search-sources", () => {
  it("searchPodcastShows maps iTunes shows and drops ones without a feed", async () => {
    const f = fakeFetch({ results: [
      { collectionId: 1, collectionName: "This American Life", artistName: "This American Life", primaryGenreName: "Society", artworkUrl100: "https://a/100x100bb.jpg", feedUrl: "https://feed/tal" },
      { collectionId: 2, collectionName: "No feed" },
    ] });
    const shows = await searchPodcastShows("this american life", { fetchImpl: f });
    expect(f.calls[0]).toContain("entity=podcast");
    expect(f.calls[0]).toContain("term=this%20american%20life");
    expect(shows).toEqual([{ id: "itunes-show-1", title: "This American Life", author: "This American Life", genre: "Society", art: "https://a/300x300bb.jpg", feedUrl: "https://feed/tal" }]);
  });
  it("searchPodcastEpisodes maps episodes with their audio", async () => {
    const f = fakeFetch({ results: [
      { trackId: 9, trackName: "Ep", collectionName: "Show", releaseDate: "2026-01-01", trackTimeMillis: 61000, episodeUrl: "https://a.mp3", artworkUrl600: "https://art" },
      { trackId: 10, trackName: "No audio" },
    ] });
    const eps = await searchPodcastEpisodes("ep", { fetchImpl: f });
    expect(eps).toHaveLength(1);
    expect(eps[0]).toMatchObject({ id: "itunes-ep-9", title: "Ep", showTitle: "Show", duration: 61, audioUrl: "https://a.mp3", art: "https://art" });
  });
  it("searchBooks maps Open Library results", async () => {
    const f = fakeFetch({ docs: [{ key: "/works/OL1W", title: "Project Hail Mary", author_name: ["Andy Weir"], first_publish_year: 2021, cover_i: 5, number_of_pages_median: 476 }] });
    const books = await searchBooks("project hail mary", { fetchImpl: f });
    expect(f.calls[0]).toContain("openlibrary.org/search.json");
    expect(books[0]).toEqual({ olKey: "/works/OL1W", title: "Project Hail Mary", authors: ["Andy Weir"], year: "2021", cover: "https://covers.openlibrary.org/b/id/5-M.jpg", pageCount: 476, overview: null });
  });
  it("an empty query asks nothing; a failed request throws", async () => {
    const f = fakeFetch({});
    expect(await searchBooks("  ", { fetchImpl: f })).toEqual([]);
    expect(f.calls).toHaveLength(0);
    await expect(searchPodcastShows("x", { fetchImpl: fakeFetch({}, { ok: false, status: 503 }) })).rejects.toThrow("503");
  });
  it("withTimeout gives up on a slow source", async () => {
    await expect(withTimeout(new Promise(() => {}), 20)).rejects.toThrow("timed out");
    await expect(withTimeout(Promise.resolve(3), 20)).resolves.toBe(3);
  });
});
