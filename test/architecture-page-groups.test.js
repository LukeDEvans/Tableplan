// The landing links and the page-title menu are both built from page-groups.js's
// list (owner, 2026-10-17). The buttons are static markup in index.html — other code
// and the QA scripts find them by id — so this checks the markup still matches the
// list: same groups, same pages, same order, in both menus, and that app.js wires
// every button.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PAGE_GROUPS, groupForArea } from "../page-groups.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const html = readFileSync(`${root}/index.html`, "utf8");
const app = readFileSync(`${root}/app.js`, "utf8");

const PAGE_LABEL = {
  calendar: "Calendar", "meal-plan": "Meal Plan", tasks: "Tasks", news: "News", weather: "Weather",
  finance: "Finance", shop: "Shop", documents: "Document", watch: "Watch", listen: "Listen", photos: "Photos", mail: "Message",
  explore: "Explore", exercise: "Health", leisure: "Leisure", scores: "Scores",
};

// The groups inside one menu, as [{ key, head, pages: [{ id, label }] }].
function menuGroups(containerId) {
  const start = html.indexOf(`id="${containerId}"`);
  expect(start).toBeGreaterThan(0);
  const tag = html.lastIndexOf("<", start);
  const close = html.slice(tag, tag + 6) === "<nav c" ? "</nav>" : null;
  const body = html.slice(start, close ? html.indexOf(close, start) : html.indexOf("\n              </div>\n", start));
  const groups = [];
  const re = /data-page-group="([^"]+)">\s*<button[^>]*class="page-group-head"[^>]*><span>([^<]+)<\/span>[\s\S]*?<div class="page-group-pages"[^>]*>([\s\S]*?)<\/div>/g;
  let m;
  while ((m = re.exec(body))) {
    const pages = [...m[3].matchAll(/<button type="button" id="([^"]+)">([^<]+)<\/button>/g)].map((p) => ({ id: p[1], label: p[2] }));
    groups.push({ key: m[1], head: m[2], pages });
  }
  return groups;
}

describe("page groups", () => {
  it("has the six groups Alex set, in order", () => {
    expect(PAGE_GROUPS.map((g) => g.label)).toEqual(["Plan", "Inform", "Resource", "Media", "Message", "Recreate"]);
    // Tasks (inside the Calendar), Weather (the dock) and Scores (News → Sports)
    // have no menu entry since 2026-10-20.
    expect(PAGE_GROUPS.find((g) => g.key === "recreate").pages).toEqual(["explore", "exercise", "leisure"]);
    expect(PAGE_GROUPS.flatMap((g) => g.pages)).not.toContain("tasks");
    expect(PAGE_GROUPS.flatMap((g) => g.pages)).not.toContain("weather");
    // Photos (owner, 2026-11-16) sits with Watch and Listen; Personal only for now.
    expect(PAGE_GROUPS.find((g) => g.key === "media").pages).toEqual(["watch", "listen", "photos"]);
  });

  for (const menu of ["homePageGroups", "pageTitleMenu"]) {
    it(`${menu} matches the list`, () => {
      const groups = menuGroups(menu);
      expect(groups.map((g) => g.key)).toEqual(PAGE_GROUPS.map((g) => g.key));
      groups.forEach((g, i) => {
        expect(g.head).toBe(PAGE_GROUPS[i].label);
        expect(g.pages.map((p) => p.label)).toEqual(PAGE_GROUPS[i].pages.map((k) => PAGE_LABEL[k]));
      });
    });
  }

  it("app.js wires every menu button (pageNavButtons)", () => {
    const ids = [...menuGroups("homePageGroups"), ...menuGroups("pageTitleMenu")].flatMap((g) => g.pages.map((p) => p.id));
    expect(ids.length).toBe(26);
    for (const id of ids) expect(app).toContain(`"${id}"`);
  });

  // pageNavButtons() reaches each button through `elements[id]`, so naming the id
  // there isn't enough: without an `elements` entry the button shows but does
  // nothing when tapped (Photos, 2026-11-17).
  it("every menu button is in the elements map", () => {
    const ids = [...menuGroups("homePageGroups"), ...menuGroups("pageTitleMenu")].flatMap((g) => g.pages.map((p) => p.id));
    const missing = ids.filter((id) => !app.includes(`${id}: document.querySelector("#${id}")`));
    expect(missing).toEqual([]);
  });

  it("knows which group each page's area is in", () => {
    expect(groupForArea("eat")).toBe("plan");
    expect(groupForArea("inventory")).toBe("resource");
    expect(groupForArea("contacts")).toBe("message");
    expect(groupForArea("media")).toBe("media");
    expect(groupForArea("photos")).toBe("media");
    expect(groupForArea("scores")).toBe("recreate");
    expect(groupForArea("home")).toBeNull();
  });
});

// Settings › Pages, Household › Members can access and Admin › Global Pages are
// all drawn from PAGE_ACCESS_GROUPS. A page added to the menu without a row there
// can't be turned on or off (Documents was missing until the owner spotted it,
// 2026-11-29), so every menu page must be covered by some row's keys.
describe("page access list", () => {
  const block = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
  const navPages = [...block("function pageNavButtons()", "\n}\n").matchAll(/page:\s*"([^"]+)"/g)].map((m) => m[1]);
  const access = block("const PAGE_ACCESS_GROUPS = [", "];");
  const accessKeys = [...access.matchAll(/keys:\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((k) => k[1]));

  it("finds the menu pages and the access rows", () => {
    expect(navPages.length).toBeGreaterThan(10);
    expect(accessKeys.length).toBeGreaterThan(10);
  });

  it("covers every page in the page menu", () => {
    expect(navPages.filter((p) => !accessKeys.includes(p))).toEqual([]);
  });

  it("lists the pages in the page menu's order", () => {
    const firstIndex = (key) => navPages.indexOf(key);
    const order = [...access.matchAll(/keys:\s*\[([^\]]*)\]/g)]
      .map((m) => Math.min(...[...m[1].matchAll(/"([^"]+)"/g)].map((k) => firstIndex(k[1])).filter((i) => i >= 0)));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});
