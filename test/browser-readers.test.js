// Liv's browser readers: streaming lists → Watch, Amazon orders → Finance (browser-readers.js).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  WATCH_READERS, pickTmdbMatch, usDate, money, amazonOrderToInbox, orderPriced, readerTarget, createBrowserReaders, READ_EVERY_MS,
} from "../browser-readers.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const swift = ["LivBrowserReader.swift", "LivBrowserScripts.swift", "LivBrowserPlugin.swift"]
  .map((f) => readFileSync(join(root, "ios/App/App", f), "utf8")).join("\n");

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _m: m };
}

describe("matching a title to TMDB", () => {
  it("takes the one exact match, ignoring case, punctuation and articles", () => {
    const r = [{ tmdbId: 1, title: "The Crown", type: "tv" }, { tmdbId: 2, title: "Crown Heights", type: "movie" }];
    expect(pickTmdbMatch("Crown", r)?.tmdbId).toBe(1);
    expect(pickTmdbMatch("Stranger Things", [{ tmdbId: 66732, title: "Stranger Things" }])?.tmdbId).toBe(66732);
  });
  it("leaves unclear titles for a person to check", () => {
    expect(pickTmdbMatch("Dune", [{ tmdbId: 1, title: "Dune", type: "movie" }, { tmdbId: 2, title: "Dune", type: "movie" }])).toBeNull();
    expect(pickTmdbMatch("Nothing like it", [{ tmdbId: 3, title: "Something else" }])).toBeNull();
    expect(pickTmdbMatch("", [])).toBeNull();
  });
});

describe("Amazon orders → Finance receipts", () => {
  it("reads dates and money", () => {
    expect(usDate("December 3, 2026")).toBe("2026-12-03");
    expect(usDate("Order placed\nJanuary 15, 2027")).toBe("2027-01-15");
    expect(usDate("soon")).toBe("");
    expect(money("$1,234.50")).toBe(1234.5);
    expect(money("")).toBe(0);
  });
  it("makes an inbox receipt the Finance flow already knows", () => {
    const r = amazonOrderToInbox({
      orderNumber: "112-1234567-1234567", date: "December 3, 2026", total: "54.20", subtotal: "50.00", tax: "4.20", cardLast4: "4417",
      items: [{ name: "  USB-C cable ", price: "$12.00", quantity: 2 }, { name: "Book", price: "26.00" }, { name: "" }],
    }, { view: "household", at: "2026-12-10T00:00:00Z" });
    expect(r).toMatchObject({ id: "amazon-112-1234567-1234567", source: "share", merchant: "Amazon", date: "2026-12-03", total: 54.2, tax: 4.2, cardLast4: "4417", view: "household" });
    expect(r.items).toEqual([{ name: "USB-C cable", price: 24 }, { name: "Book", price: 26 }]);
    expect(amazonOrderToInbox({ orderNumber: "", total: "5" })).toBeNull();
    expect(amazonOrderToInbox({ orderNumber: "1", total: "" })).toBeNull();
    expect(orderPriced({ items: [{ price: "3.00" }] })).toBe(true);
    expect(orderPriced({ items: [{ name: "x" }] })).toBe(false);
  });
});

describe("where a list goes", () => {
  it("is Personal, Household or off", () => {
    expect(readerTarget({ netflix: "personal" }, "netflix")).toBe("personal");
    expect(readerTarget({ netflix: "elsewhere" }, "netflix")).toBe("off");
    expect(readerTarget({}, "netflix")).toBe("off");
  });
  it("offers only services tested on the phone (Netflix first)", () => {
    expect(Object.entries(WATCH_READERS).filter(([, s]) => s.tested).map(([id]) => id)).toEqual(["netflix"]);
    for (const s of Object.values(WATCH_READERS)) expect(() => new RegExp(s.pattern)).not.toThrow();
  });
});

describe("the runners", () => {
  function setup({ prefs, page, search }) {
    const calls = { read: [], added: [], receipts: [], toasts: [] };
    let t = 1_000_000;
    const deps = {
      browser: {
        readerPrefs: async () => prefs,
        readPage: async (o) => { calls.read.push(o); return page(o); },
      },
      account: () => "u1",
      storage: memStorage(),
      now: () => t,
      tmdbSearch: async (q) => search(q),
      inWatch: (id) => id === 99,
      addToWatch: (r) => calls.added.push(r.tmdbId),
      importReceipts: (list) => { calls.receipts.push(...list); return list.length; },
      toast: (x) => calls.toasts.push(x),
    };
    return { r: createBrowserReaders(deps), calls, tick: (ms) => { t += ms; } };
  }

  it("adds clear matches to the Watch list showing, once, and keeps unclear ones to check", async () => {
    const { r, calls, tick } = setup({
      prefs: { netflix: "personal" },
      page: () => ({ ok: true, data: { items: [{ id: "1", title: "Stranger Things" }, { id: "2", title: "Dune" }, { id: "3", title: "Owned" }] } }),
      search: (q) => (q === "Dune" ? [{ tmdbId: 7, title: "Dune" }, { tmdbId: 8, title: "Dune" }] : q === "Owned" ? [{ tmdbId: 99, title: "Owned" }] : [{ tmdbId: 66732, title: q }]),
    });
    await r.runWatch("household"); // aimed at Personal: nothing read
    expect(calls.read).toHaveLength(0);
    await r.runWatch("personal");
    expect(calls.read[0]).toMatchObject({ reader: "watchlist", account: "u1", url: WATCH_READERS.netflix.url });
    expect(calls.added).toEqual([66732]);
    expect(r.checkThese().map((c) => c.title)).toEqual(["Dune"]);
    await r.runWatch("personal"); // within a few hours: not read again
    expect(calls.read).toHaveLength(1);
    tick(READ_EVERY_MS);
    await r.runWatch("personal");
    expect(calls.read).toHaveLength(2);
    expect(calls.added).toEqual([66732]); // already-read titles aren't looked up or added again
    r.dismissCheck("netflix", "2");
    expect(r.checkThese()).toEqual([]);
  });

  it("says when the service needs signing in", async () => {
    const { r, calls } = setup({ prefs: { netflix: "household" }, page: () => ({ ok: false, signedOut: true }), search: () => [] });
    await r.runWatch("household");
    expect(r.status("netflix")).toMatchObject({ ok: false, signedOut: true });
    expect(calls.toasts[0]).toMatch(/Sign in to Netflix/);
  });

  it("reads Amazon orders, opens details for unpriced ones, and files receipts", async () => {
    const { r, calls, tick } = setup({
      prefs: { amazon: true },
      page: (o) => (o.reader === "amazonOrders"
        ? { ok: true, data: { orders: [
          { orderNumber: "111-1111111-1111111", date: "December 1, 2026", total: "10.00", items: [{ name: "Socks" }], detailsUrl: "https://www.amazon.com/gp/your-account/order-details?orderID=111" },
        ] } }
        : { ok: true, data: { items: [{ name: "Socks", price: "9.00", quantity: 1 }], tax: "1.00", cardLast4: "1234" } }),
      search: () => [],
    });
    await r.runAmazon("personal");
    expect(calls.read.map((c) => c.reader)).toEqual(["amazonOrders", "amazonOrder"]);
    expect(calls.receipts[0]).toMatchObject({ id: "amazon-111-1111111-1111111", total: 10, tax: 1, cardLast4: "1234", items: [{ name: "Socks", price: 9 }] });
    tick(READ_EVERY_MS);
    await r.runAmazon("personal");
    expect(calls.read.filter((c) => c.reader === "amazonOrder")).toHaveLength(1); // priced: done
  });

  it("does nothing until Amazon is turned on in the browser", async () => {
    const { r, calls } = setup({ prefs: {}, page: () => ({}), search: () => [] });
    await r.runAmazon("personal");
    expect(calls.read).toHaveLength(0);
  });
});

describe("the native readers", () => {
  it("only open their own sites, over https, in Liv's own content world", () => {
    expect(swift).toMatch(/"amazonOrders": \["amazon\.com"\]/);
    expect(swift).toContain('url.scheme?.lowercased() == "https"');
    expect(swift).toMatch(/callAsyncJavaScript\(job\.script, arguments: job\.args, in: nil, in: LivBrowserScripts\.readerWorld\)/);
    for (const s of Object.values(WATCH_READERS)) {
      const host = s.host;
      expect(swift).toContain(`"${host}"`);
    }
  });
});
