// The browser's full block list (scripts/build-browser-blocklist.mjs → LivBlocklist.deflate).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { hostsFrom, rulesFor } from "../scripts/build-browser-blocklist.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("block list builder", () => {
  it("takes only plain host rules, never Liv's own hosts", () => {
    const hosts = hostsFrom(["! comment\n||ads.example.com^\n||track.io^$third-party\n||x.com^$script\n/banner/*\n||supabase.co^\n"]);
    expect(hosts).toEqual(["ads.example.com", "track.io"]);
  });
  it("blocks a host and its subdomains for other sites' pages only", () => {
    const [rule, cookies] = rulesFor(["track.io"]);
    expect(rule.trigger["load-type"]).toEqual(["third-party"]);
    const re = new RegExp(rule.trigger["url-filter"]);
    expect(re.test("https://track.io/p.js")).toBe(true);
    expect(re.test("https://cdn.track.io:443/p.js")).toBe(true);
    expect(re.test("https://nottrack.io/p.js")).toBe(false);
    expect(re.test("https://track.io.example.com/")).toBe(false);
    expect(cookies.action.type).toBe("block-cookies");
  });
  it("ships a list the app can read", () => {
    const rules = JSON.parse(inflateRawSync(readFileSync(join(root, "ios/App/App/LivBlocklist.deflate"))).toString("utf8"));
    expect(rules.length).toBeGreaterThan(10000);
    expect(rules.length).toBeLessThan(150000); // WebKit's limit per list
    expect(rules.every((r) => r.trigger && r.action)).toBe(true);
    expect(readFileSync(join(root, "ios/App/App/LivBlocklist-NOTICE.txt"), "utf8")).toMatch(/Attribution-ShareAlike/);
  });
});
