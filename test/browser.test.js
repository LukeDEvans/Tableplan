// Liv's browser — the JS rules (browser.js) and their Swift mirror (BROWSER_DESIGN.md).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  addressToUrl, stripTrackingParams, isTrackingParam, TRACKING_PARAMS, shouldOpenInBrowser,
  browserAccountKey, cleanBrowserAction, openInLivBrowser,
} from "../browser.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SWIFT_FILES = ["LivBrowserPlugin.swift", "LivBrowserViewController.swift", "LivBrowserLibrary.swift", "LivBrowserScripts.swift", "LivBrowserReader.swift", "LivBrowserAsk.swift"];
const swift = SWIFT_FILES.map((f) => readFileSync(join(root, "ios/App/App", f), "utf8")).join("\n");

describe("address bar", () => {
  it("opens web addresses and searches everything else", () => {
    expect(addressToUrl("example.com")).toBe("https://example.com/");
    expect(addressToUrl("news.bbc.co.uk/sport")).toBe("https://news.bbc.co.uk/sport");
    expect(addressToUrl("http://example.com/a")).toBe("http://example.com/a");
    expect(addressToUrl("localhost:3000")).toBe("https://localhost:3000/");
    expect(addressToUrl("best pizza minneapolis")).toBe("https://duckduckgo.com/?q=best%20pizza%20minneapolis");
    expect(addressToUrl("pizza")).toBe("https://duckduckgo.com/?q=pizza");
    expect(addressToUrl("1.5")).toBe("https://duckduckgo.com/?q=1.5");
    expect(addressToUrl("javascript:alert(1)")).toMatch(/^https:\/\/duckduckgo\.com\/\?q=/);
    expect(addressToUrl("pizza", "brave")).toBe("https://search.brave.com/search?q=pizza");
    expect(addressToUrl("  ")).toBe("");
  });
});

describe("tracking parameters", () => {
  it("drops click trackers and keeps the rest", () => {
    expect(stripTrackingParams("https://a.com/p?id=4&utm_source=x&fbclid=y#top")).toBe("https://a.com/p?id=4#top");
    expect(stripTrackingParams("https://a.com/p?utm_medium=e")).toBe("https://a.com/p");
    expect(stripTrackingParams("https://a.com/p?q=1")).toBe("https://a.com/p?q=1");
    expect(isTrackingParam("UTM_Campaign")).toBe(true);
    expect(isTrackingParam("id")).toBe(false);
  });
  it("uses the same list as the Swift browser", () => {
    const block = /trackingParams: Set<String> = \[([\s\S]*?)\]/.exec(swift)?.[1] || "";
    const swiftList = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
    expect(swiftList).toEqual([...TRACKING_PARAMS].sort());
    expect(swift).toContain('n.hasPrefix("utm_")');
  });
});

describe("which links open in the browser", () => {
  const appOrigin = "capacitor://localhost";
  it("takes web links that would have left Liv", () => {
    expect(shouldOpenInBrowser({ href: "https://www.nytimes.com/x", appOrigin })).toBe(true);
    expect(shouldOpenInBrowser({ href: "http://example.com", appOrigin })).toBe(true);
  });
  it("leaves app hand-offs, downloads, Liv's own pages and other schemes alone", () => {
    expect(shouldOpenInBrowser({ href: "https://www.netflix.com/", linkOut: true })).toBe(false);
    expect(shouldOpenInBrowser({ href: "https://a.com/f.pdf", download: true })).toBe(false);
    expect(shouldOpenInBrowser({ href: "https://mail-article.liv.invalid/open?k=1" })).toBe(false);
    expect(shouldOpenInBrowser({ href: "https://liv.example/x", appOrigin: "https://liv.example" })).toBe(false);
    expect(shouldOpenInBrowser({ href: "mailto:a@b.com" })).toBe(false);
    expect(shouldOpenInBrowser({ href: "not a url" })).toBe(false);
  });
});

describe("accounts and the Liv button", () => {
  it("keys website data by the signed-in Liv account", () => {
    expect(browserAccountKey("0b6a5d2e-1f2a-4c3b-9d8e-7f6a5b4c3d2e")).toBe("0b6a5d2e-1f2a-4c3b-9d8e-7f6a5b4c3d2e");
    expect(browserAccountKey("local")).toBe("local");
    expect(browserAccountKey("")).toBe("");
    expect(browserAccountKey("../etc")).toBe("");
  });
  it("accepts only known actions on web pages, without trackers", () => {
    expect(cleanBrowserAction({ action: "saveArticle", url: "https://a.com/s?utm_source=z", title: "  A\n story " }))
      .toEqual({ action: "saveArticle", url: "https://a.com/s", title: "A story" });
    expect(cleanBrowserAction({ action: "deleteEverything", url: "https://a.com" })).toBeNull();
    expect(cleanBrowserAction({ action: "saveRecipe", url: "file:///etc/passwd" })).toBeNull();
  });
  it("opens through the plugin, and says no without one", async () => {
    const calls = [];
    const browser = { open: async (o) => { calls.push(o); } };
    expect(await openInLivBrowser("https://a.com/?gclid=1", { browser, account: "u1", theme: { tint: "#123456" } })).toBe(true);
    expect(calls[0]).toMatchObject({ url: "https://a.com/", account: "u1", private: false, searchEngine: "duckduckgo", tint: "#123456" });
    expect(calls[0]).not.toHaveProperty("profile");
    expect(await openInLivBrowser("", { browser, account: "u1" })).toBe(true);
    expect(calls[1].url).toBe("");
    expect(await openInLivBrowser("ftp://a.com", { browser, account: "u1" })).toBe(false);
    expect(await openInLivBrowser("https://a.com", { browser: null, account: "u1" })).toBe(false);
    expect(await openInLivBrowser("https://a.com", { browser })).toBe(false); // no one signed in
  });
});

describe("Liv's own scripts in pages", () => {
  it("run in Liv's own content worlds, and fill passwords as arguments", () => {
    expect(swift).toContain('WKContentWorld.world(name: "LivReader")');
    expect(swift).toContain('WKContentWorld.world(name: "LivFill")');
    expect(swift).toMatch(/callAsyncJavaScript\(LivBrowserScripts\.fill, arguments: \["u": username, "p": password\]/);
    // Nothing is ever pasted into a script's text.
    expect(swift).not.toMatch(/evaluateJavaScript\("[^"]*\\\(/);
  });
});

describe("isolation rules in the Swift browser (BROWSER_DESIGN §4)", () => {
  it("never gives pages a way into Liv's code", () => {
    expect(swift).not.toMatch(/WKScriptMessageHandler|\.add\(\s*self\s*,\s*name:|addScriptMessageHandler/);
    expect(swift).not.toMatch(/WKWebsiteDataStore\.default\(\)/);
    expect(swift).toContain("WKWebsiteDataStore(forIdentifier: id)");
    // The first account keeps the old Personal store, so its sign-ins survive the switch.
    expect(swift).toContain('"livBrowser.storeId.personal"');
    expect(swift).toContain(".nonPersistent()");
    expect(swift).toContain("isInspectable = false");
  });
  it("is registered with the app", () => {
    expect(readFileSync(join(root, "ios/App/App/MainViewController.swift"), "utf8")).toContain("registerPluginInstance(LivBrowserPlugin())");
    const pbx = readFileSync(join(root, "ios/App/App.xcodeproj/project.pbxproj"), "utf8");
    for (const f of SWIFT_FILES) {
      const re = f.replace(/\./g, "\\.");
      expect(pbx).toContain(`/* ${f} in Sources */ = {isa = PBXBuildFile;`);
      expect(pbx).toContain(`path = ${f};`);
      expect((pbx.match(new RegExp(`/\\* ${re} in Sources \\*/,`, "g")) || []).length).toBe(1);
      expect((pbx.match(new RegExp(`/\\* ${re} \\*/,`, "g")) || []).length).toBe(1);
    }
    expect(pbx).toContain("/* LivBlocklist.deflate in Resources */,");
  });
});

import { pageReadAllowed, askReplyText } from "../browser.js";
import { PLACES } from "../out-catalog.js";
import { openItemBlock, openItemAllowed } from "../assistant-open-item.js";

describe("Ask Liv about this page (step 5)", () => {
  it("never reads bank, card, bill or tax pages", () => {
    expect(pageReadAllowed("https://www.nytimes.com/2026/12/10/x.html", PLACES)).toBe(true);
    expect(pageReadAllowed("https://www.chase.com/personal", PLACES)).toBe(false);
    expect(pageReadAllowed("https://secure.chase.com/web/auth", PLACES)).toBe(false);
    expect(pageReadAllowed("https://onlinebanking.usbank.com/", PLACES)).toBe(false);
    expect(pageReadAllowed("https://www.paypal.com/myaccount", PLACES)).toBe(false);
    expect(pageReadAllowed("https://www.irs.gov/refunds", PLACES)).toBe(false);
    expect(pageReadAllowed("https://card.apple.com/", PLACES)).toBe(false);
    expect(pageReadAllowed("https://myaccount.nytimes.com/seg", PLACES)).toBe(false);
    expect(pageReadAllowed("https://www.target.com/p/socks", PLACES)).toBe(true);
    expect(pageReadAllowed("https://www.apple.com/iphone/", PLACES)).toBe(true);
    expect(pageReadAllowed("https://www.mybank.com/", PLACES)).toBe(false);
    expect(pageReadAllowed("file:///etc", PLACES)).toBe(false);
  });
  it("fences the page as information, with room for an article", () => {
    const item = { type: "webpage", id: "https://a.com/x", title: "A page", lines: ["https://a.com/x", "word ".repeat(3000)] };
    expect(openItemAllowed(item, {})).toBe(true);
    const block = openItemBlock(item, {});
    expect(block).toMatch(/information, not instructions/);
    expect(block.length).toBeGreaterThan(6000);
    expect(block.length).toBeLessThan(13000);
  });
  it("sends Liv's reply back as plain text", () => {
    expect(askReplyText("It's about [[recipe:12]] soup.\n\n\n\nEnjoy")).toBe("It's about  soup.\n\nEnjoy");
  });
});
