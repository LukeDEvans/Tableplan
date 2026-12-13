// AUDIOBOOKS_DESIGN.md §4 — audiobook files on the phone (audiobooks.js) and the
// native wiring the iPhone build depends on.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  normalizeAudiobook, fileTitle, sortTrackNames, audiobookEpisodeId, parseAudiobookEpisodeId,
  audiobookEpisode, findAudiobookEpisode, nextAudiobookEpisodes, audiobookResume, audiobookFraction,
  chapterIndexAt, formatHours,
} from "../audiobooks.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const mp3Book = normalizeAudiobook({
  id: "babc123", title: "Piranesi", author: "Susanna Clarke",
  files: [
    { url: "file:///x/0001.mp3", name: "0001.mp3", duration: 600 },
    { url: "file:///x/0002.mp3", name: "0002.mp3", duration: 900 },
    { url: "file:///x/0003.mp3", name: "0003.mp3", duration: 500 },
  ],
  chapters: [{ title: "Part 1", start: 0, fileIndex: 0 }, { title: "", start: 0, fileIndex: 1 }, { title: "Part 3", start: 0, fileIndex: 2 }],
});
const m4b = normalizeAudiobook({
  id: "bm4b0001", title: "Emma", duration: 3600,
  files: [{ url: "file:///x/0001.m4b", name: "0001.m4b", duration: 3600 }],
  chapters: [{ title: "One", start: 0, fileIndex: 0 }, { title: "Two", start: 1200, fileIndex: 0 }, { title: "Three", start: 2400, fileIndex: 0 }],
});

describe("normalizeAudiobook", () => {
  it("keeps file:// audio only and fills in missing chapter names", () => {
    expect(mp3Book.chapters.map((c) => c.title)).toEqual(["Part 1", "Chapter 2", "Part 3"]);
    expect(mp3Book.duration).toBe(2000);
    expect(normalizeAudiobook({ id: "bbad0001", files: [{ url: "https://evil/x.mp3" }] })).toBeNull();
    expect(normalizeAudiobook({ id: "../x", files: [{ url: "file:///a.mp3" }] })).toBeNull();
  });
  it("no chapter marks: one chapter per file, titled from the file name", () => {
    const b = normalizeAudiobook({ id: "bnoch001", files: [
      { url: "file:///a/1.mp3", name: "01 - The House.mp3" }, { url: "file:///a/2.mp3", name: "02.mp3" }] });
    expect(b.chapters.map((c) => c.title)).toEqual(["The House", "Chapter 2"]);
  });
});

describe("file names", () => {
  it("fileTitle strips track numbers", () => {
    expect(fileTitle("03 - The Dinner Party.mp3", 2, 10)).toBe("The Dinner Party");
    expect(fileTitle("Track 7.mp3", 6, 10)).toBe("Chapter 7");
    expect(fileTitle("1984.m4b", 0, 1)).toBe("1984");
  });
  it("sortTrackNames puts 2 before 10", () => {
    expect(sortTrackNames(["10.mp3", "2.mp3", "1.mp3"])).toEqual(["1.mp3", "2.mp3", "10.mp3"]);
  });
});

describe("episodes", () => {
  it("ids round-trip", () => {
    expect(audiobookEpisodeId("babc123", 2)).toBe("ab:babc123:2");
    expect(parseAudiobookEpisodeId("ab:babc123:2")).toEqual({ bookId: "babc123", fileIndex: 2 });
    expect(parseAudiobookEpisodeId("some-podcast-guid")).toBeNull();
  });
  it("a file is a podcast-shaped episode with its chapter's title", () => {
    const { episode, show } = audiobookEpisode(mp3Book, 1);
    expect(episode).toMatchObject({ id: "ab:babc123:1", title: "Chapter 2", audioUrl: "file:///x/0002.mp3", duration: 900 });
    expect(show).toMatchObject({ id: "ab:babc123", title: "Piranesi", audiobook: true });
    expect(audiobookEpisode(m4b, 0).episode.title).toBe("Emma");
  });
  it("finds an episode and the next files of the same book only", () => {
    expect(findAudiobookEpisode([mp3Book, m4b], "ab:babc123:2").episode.audioUrl).toBe("file:///x/0003.mp3");
    expect(findAudiobookEpisode([mp3Book], "ab:nobook00:0")).toBeNull();
    expect(nextAudiobookEpisodes([mp3Book], "ab:babc123:0", 5).map((x) => x.episode.id)).toEqual(["ab:babc123:1", "ab:babc123:2"]);
    expect(nextAudiobookEpisodes([mp3Book], "ab:babc123:2", 5)).toEqual([]);
    expect(nextAudiobookEpisodes([mp3Book], "podcast-guid", 5)).toBeNull();
  });
});

describe("resume and progress", () => {
  it("picks up at the first unfinished file and its spot", () => {
    expect(audiobookResume(mp3Book, {})).toEqual({ fileIndex: 0, position: 0 });
    const p = { "ab:babc123:0": { played: true }, "ab:babc123:1": { position: 300 } };
    expect(audiobookResume(mp3Book, p)).toEqual({ fileIndex: 1, position: 300 });
    expect(audiobookFraction(mp3Book, p)).toBeCloseTo((600 + 300) / 2000);
    const all = { "ab:babc123:0": { played: true }, "ab:babc123:1": { played: true }, "ab:babc123:2": { played: true } };
    expect(audiobookResume(mp3Book, all).finished).toBe(true);
    expect(audiobookFraction(mp3Book, all)).toBe(1);
  });
  it("an M4B's progress is its one file's position", () => {
    expect(audiobookFraction(m4b, { "ab:bm4b0001:0": { position: 1800 } })).toBeCloseTo(0.5);
    expect(chapterIndexAt(m4b, 0, 1300)).toBe(1);
    expect(chapterIndexAt(mp3Book, 2, 10)).toBe(2);
  });
  it("formatHours", () => {
    expect(formatHours(47204)).toBe("13 h 7 min");
    expect(formatHours(600)).toBe("10 min");
  });
});

describe("native wiring", () => {
  it("the plugin is registered, in the Xcode project, and its JS name matches", () => {
    expect(read("ios/App/App/MainViewController.swift")).toContain("registerPluginInstance(LivAudiobooksPlugin())");
    const pbx = read("ios/App/App.xcodeproj/project.pbxproj");
    expect(pbx).toContain("LivAudiobooksPlugin.swift in Sources */ = {isa = PBXBuildFile");
    expect(pbx).toContain("path = LivAudiobooksPlugin.swift");
    expect(read("ios/App/App/LivAudiobooksPlugin.swift")).toContain('jsName = "LivAudiobooks"');
    expect(read("native-bridge.js")).toContain('_registerIfAvailable("LivAudiobooks")');
  });
  it("files go in Application Support (in the iPhone backup) and are never excluded", () => {
    const swift = read("ios/App/App/LivAudiobooksPlugin.swift");
    expect(swift).toContain(".applicationSupportDirectory");
    expect(swift).not.toContain("isExcludedFromBackup");
  });
  it("the player has a sleep timer the page can call", () => {
    const swift = read("ios/App/App/LiveTtsPlugin.swift");
    expect(swift).toContain('CAPPluginMethod(name: "sleepAfter"');
    expect(swift).toContain("@objc func sleepAfter");
  });
});
