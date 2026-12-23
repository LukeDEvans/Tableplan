// Display mode + theme (THEMES_DESIGN.md).
//
// Two independent per-person choices, kept in state.displayPrefs (personal
// `recreate` section, stamped field by field in settings-sync.js):
//   mode  — "light" | "dark" | "auto"   (auto follows the device setting)
//   theme — any key of THEMES, or "seasonal" (THEME_CHOICES; grouped for the
//           Display screen in THEME_GROUPS)
//           seasonal = the theme of the current season (Halloween in October),
//           Classic the rest of the year. Opt-in: the default is classic.
//   icon  — true: on the iPhone, the home-screen icon follows the active theme.
//   controls — "top" | "bottom" (owner, 2026-11-29, a trial): "bottom" puts the
//           page header (settings, page name, tools) along the bottom of a phone
//           screen and the dock (mini-player, ticker) along the top. Phone
//           widths only; one switch, so going back is a tap.
//
// Auto is resolved HERE, so CSS only ever sees data-theme="light" | "dark" and
// there is one dark rule set (the old CSS copy of it for Auto had drifted).
// The pure part (normalize / resolve) is DOM-free and unit-tested in
// test/theme.test.js; applyResolvedTheme() is the only DOM writer.

export const THEME_MODES = Object.freeze(["light", "dark", "auto"]);
export const CONTROLS_PLACES = Object.freeze(["top", "bottom"]);

export const THEMES = Object.freeze({
  classic: Object.freeze({
    label: "Classic",
    icon: "",
    themeColor: Object.freeze({ light: "#2C9993", dark: "#171816" }),
    swatch: Object.freeze(["#f9e49b", "#32b496", "#003865"]),
  }),
  halloween: Object.freeze({
    label: "Halloween",
    icon: "AppIconHalloween",
    favicon: "./icon-halloween-32.png",
    themeColor: Object.freeze({ light: "#1a1714", dark: "#0e0c0b" }),
    swatch: Object.freeze(["#0e0c0b", "#ff8a1f", "#a77bff"]),
  }),
  // The owner, 2026-10-20: navy, dusty blue, blush pink, sage green.
  household: Object.freeze({
    label: "Household",
    icon: "",
    themeColor: Object.freeze({ light: "#24395e", dark: "#121826" }),
    swatch: Object.freeze(["#24395e", "#8aa6c1", "#e8b4b8", "#a9c4a6"]),
  }),
  // The owner, 2026-10-20: from the Urban Greens logo (green #78bb34, gray #7e7e7e)
  // plus black and white.
  urbangreens: Object.freeze({
    label: "Urban Greens",
    icon: "",
    themeColor: Object.freeze({ light: "#111111", dark: "#0a0a0a" }),
    swatch: Object.freeze(["#111111", "#78bb34", "#7e7e7e", "#ffffff"]),
  }),
  // The owner, 2026-11-03: the "Feast" harvest palette — brown #4e2d0a, pumpkin
  // #dd5705, gold #ecb206, olive #5b540e, cranberry #ac2411.
  thanksgiving: Object.freeze({
    label: "Thanksgiving",
    icon: "",
    themeColor: Object.freeze({ light: "#4e2d0a", dark: "#1a1208" }),
    swatch: Object.freeze(["#b4470a", "#ecb206", "#3f6b21", "#ac2411", "#4e2d0a"]),
  }),
  // The owner, 2026-11-29: red #da2c38, evergreen #226f54, mint #87c38f, a subtle
  // chocolate #43291f, and a vivid sparkly gold in place of the palette's pale yellow.
  christmas: Object.freeze({
    label: "Christmas",
    // Evergreen with the logo in metallic gold and a few glints (2026-11-29).
    icon: "AppIconChristmas",
    themeColor: Object.freeze({ light: "#226f54", dark: "#226f54" }),
    swatch: Object.freeze(["#da2c38", "#226f54", "#f5c400", "#87c38f"]),
  }),
  // Sports (owner, 2026-10-25): his favorite teams, in their official colors.
  vikings: Object.freeze({
    label: "Vikings",
    icon: "",
    themeColor: Object.freeze({ light: "#4f2683", dark: "#150f22" }),
    swatch: Object.freeze(["#4f2683", "#ffc62f", "#ffffff"]),
  }),
  wolves: Object.freeze({
    label: "Timberwolves & Lynx",
    icon: "",
    themeColor: Object.freeze({ light: "#0c2340", dark: "#0a1626" }),
    swatch: Object.freeze(["#0c2340", "#236192", "#78be20", "#9ea2a2"]),
  }),
  wild: Object.freeze({
    label: "Wild",
    icon: "",
    themeColor: Object.freeze({ light: "#154734", dark: "#0d1a13" }),
    swatch: Object.freeze(["#154734", "#a6192e", "#eaaa00", "#ddcba4"]),
  }),
  twins: Object.freeze({
    label: "Twins",
    icon: "",
    themeColor: Object.freeze({ light: "#002b5c", dark: "#08131f" }),
    swatch: Object.freeze(["#002b5c", "#d31145", "#b9975b"]),
  }),
  gophers: Object.freeze({
    label: "Golden Gophers",
    icon: "",
    themeColor: Object.freeze({ light: "#7a0019", dark: "#170a0b" }),
    swatch: Object.freeze(["#7a0019", "#ffcc33"]),
  }),
  ajax: Object.freeze({
    label: "Ajax",
    icon: "",
    themeColor: Object.freeze({ light: "#d2122e", dark: "#0f0f0f" }),
    swatch: Object.freeze(["#d2122e", "#ffffff", "#111111"]),
  }),
  mnufc: Object.freeze({
    label: "Minnesota United",
    icon: "",
    themeColor: Object.freeze({ light: "#231f20", dark: "#121011" }),
    swatch: Object.freeze(["#231f20", "#8cd2f4", "#e4e5e6"]),
  }),
});

// The Display screen's rows (owner, 2026-10-25), each a heading over a sideways
// row of theme cards, like Leisure. Every theme belongs to exactly one group;
// "seasonal" sits with the holiday themes it switches between.
export const THEME_GROUPS = Object.freeze([
  Object.freeze({ key: "general", label: "General", themes: Object.freeze(["classic", "household"]) }),
  Object.freeze({ key: "holiday", label: "Holiday", themes: Object.freeze(["halloween", "thanksgiving", "christmas", "seasonal"]) }),
  Object.freeze({ key: "business", label: "Business", themes: Object.freeze(["urbangreens"]) }),
  Object.freeze({ key: "sports", label: "Sports", themes: Object.freeze(["vikings", "wolves", "wild", "twins", "gophers", "ajax", "mnufc"]) }),
]);

// Selectable choices, in display order. "seasonal" is not a palette itself.
export const THEME_CHOICES = Object.freeze(THEME_GROUPS.flatMap((g) => g.themes));

// month is 1–12, inclusive ranges. First match wins.
export const SEASONS = Object.freeze([
  Object.freeze({ theme: "halloween", from: Object.freeze([10, 1]), to: Object.freeze([10, 31]) }),
  Object.freeze({ theme: "thanksgiving", from: Object.freeze([11, 1]), to: Object.freeze([11, 30]) }),
  Object.freeze({ theme: "christmas", from: Object.freeze([12, 1]), to: Object.freeze([12, 31]) }),
]);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// The Display screen's line for Seasonal: what it is now and what comes next
// ("Thanksgiving now, Classic from Dec 1"), or, outside every season, the list
// ("Halloween in October, Thanksgiving in November, Christmas in December, Classic the rest of the year").
export function seasonalSummary(date = new Date(), formatDate = (d) => d.toDateString()) {
  const now = seasonalTheme(date);
  if (now === "classic") {
    const parts = SEASONS.map((s) => `${THEMES[s.theme]?.label || s.theme} in ${MONTHS[s.from[0] - 1]}`);
    return `${parts.join(", ")}, Classic the rest of the year.`;
  }
  const ends = seasonEnds(date);
  const next = seasonalTheme(ends);
  return `${THEMES[now].label} now, ${THEMES[next]?.label || "Classic"} from ${formatDate(ends)}.`;
}

export function seasonalTheme(date = new Date()) {
  const md = (date.getMonth() + 1) * 100 + date.getDate();
  for (const s of SEASONS) {
    const from = s.from[0] * 100 + s.from[1];
    const to = s.to[0] * 100 + s.to[1];
    if (from <= to ? md >= from && md <= to : md >= from || md <= to) return s.theme;
  }
  return "classic";
}

// Ends the season's current run, for the Display screen's "until Nov 1" line.
export function seasonEnds(date = new Date()) {
  const theme = seasonalTheme(date);
  const s = SEASONS.find((x) => x.theme === theme);
  if (!s) return null;
  let year = date.getFullYear();
  if (s.from[0] > s.to[0] && date.getMonth() + 1 >= s.from[0]) year += 1;
  return new Date(year, s.to[0] - 1, s.to[1] + 1);
}

// What's stored: only explicit, valid choices (so an unset mode keeps falling
// back to the legacy household value until this person picks one).
export function cleanDisplayPrefs(prefs) {
  const p = prefs && typeof prefs === "object" ? prefs : {};
  const out = {};
  if (THEME_MODES.includes(p.mode)) out.mode = p.mode;
  if (THEME_CHOICES.includes(p.theme)) out.theme = p.theme;
  if (typeof p.icon === "boolean") out.icon = p.icon;
  if (CONTROLS_PLACES.includes(p.controls)) out.controls = p.controls;
  Object.assign(out, cleanViewExtras(p));
  if (Array.isArray(p.gamedayTeams)) out.gamedayTeams = cleanGamedayTeams(p.gamedayTeams);
  return out;
}

// Per view (owner, 2026-11-04), stored beside mode/theme:
//   name      the view's own name ("The Evanses" for Household); "" = default
//   holidays  true: a holiday's theme shows all day on the holiday
//   gameday   true: a chosen team's colors show while it plays (theme-dynamic.js)
export const VIEW_NAME_MAX = 40;
export function cleanViewName(name) {
  return String(name ?? "").replace(/\s+/g, " ").trim().slice(0, VIEW_NAME_MAX);
}
export function cleanViewExtras(p) {
  const out = {};
  if (typeof p?.name === "string") out.name = cleanViewName(p.name);
  if (typeof p?.holidays === "boolean") out.holidays = p.holidays;
  if (typeof p?.gameday === "boolean") out.gameday = p.gameday;
  return out;
}

// The favorite teams (sports-model.js team keys) the person switched on for
// game days. Their rank is the order of the favorites, not this list.
// A key saved before each college sport became its own team ("college:…",
// 2026-11-20) stands for the school in every sport, as the favorite itself now
// does (sports-model.js LEGACY_COLLEGE_SCOPES, kept in step by hand).
const LEGACY_COLLEGE_KEYS = { college: ["ncaaf", "ncaam", "ncaah"], "college-w": ["ncaaw"] };
export function cleanGamedayTeams(list) {
  const out = [];
  for (const k of Array.isArray(list) ? list : []) {
    const raw = String(k || "").slice(0, 140);
    if (!/^[a-z0-9-]+:[a-z0-9-]+$/.test(raw)) continue;
    const [scope, slug] = raw.split(":");
    for (const key of (LEGACY_COLLEGE_KEYS[scope] || [scope]).map((s) => `${s}:${slug}`)) {
      if (!out.includes(key) && out.length < 30) out.push(key);
    }
    if (out.length >= 30) break;
  }
  return out;
}

// legacyMode: the old household-wide config `themeMode`, used only until this
// person makes their own choice.
export function normalizeDisplayPrefs(prefs, legacyMode) {
  const p = prefs && typeof prefs === "object" ? prefs : {};
  const out = {};
  out.mode = THEME_MODES.includes(p.mode) ? p.mode
    : THEME_MODES.includes(legacyMode) ? legacyMode : "light";
  out.theme = THEME_CHOICES.includes(p.theme) ? p.theme : "classic";
  out.icon = p.icon !== false;
  out.controls = p.controls === "bottom" ? "bottom" : "top";
  out.name = cleanViewName(p.name);
  out.holidays = p.holidays === true;
  out.gameday = p.gameday === true;
  out.gamedayTeams = cleanGamedayTeams(p.gamedayTeams);
  return out;
}

export function resolveTheme(prefs, { systemDark = false, now = new Date() } = {}) {
  const p = normalizeDisplayPrefs(prefs);
  const scheme = p.mode === "auto" ? (systemDark ? "dark" : "light") : p.mode;
  const palette = p.theme === "seasonal" ? seasonalTheme(now) : p.theme;
  const def = THEMES[palette] || THEMES.classic;
  return {
    scheme,
    palette: THEMES[palette] ? palette : "classic",
    themeColor: def.themeColor[scheme],
    icon: p.icon ? def.icon : "",
    favicon: def.favicon || "",
  };
}

// The layout (prefs.controls), a permanent choice of two (owner, 2026-11-30):
// "top" = Top-down (the original, the base styles), "bottom" = Bottom-up —
// data-controls="bottom" on <body> switches on the block in styles.css
// ("Bottom-up layout"); top removes it.
export function applyControlsPlace(controls, doc = globalThis.document) {
  const body = doc?.body;
  if (!body) return;
  if (controls === "bottom") { if (body.dataset.controls !== "bottom") body.dataset.controls = "bottom"; }
  else if (body.dataset.controls !== undefined) delete body.dataset.controls;
}

// Writes the resolved theme onto the page. Idempotent; safe to call often.
export function applyResolvedTheme(resolved, doc = globalThis.document) {
  if (!doc) return;
  const { scheme, palette, themeColor } = resolved;
  for (const el of [doc.documentElement, doc.body]) {
    if (!el) continue;
    el.dataset.theme = scheme;
    if (palette === "classic") delete el.dataset.palette;
    else el.dataset.palette = palette;
  }
  doc.documentElement.style.colorScheme = scheme;
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (meta && themeColor) meta.setAttribute("content", themeColor);
  // Browser tab icon (a home-screen web app's icon can't change; the iPhone
  // app's can — see syncAppIcon in app.js).
  doc.querySelectorAll('link[rel="icon"]').forEach((link) => {
    if (link.dataset.defaultHref === undefined) {
      link.dataset.defaultHref = link.getAttribute("href") || "";
      link.dataset.defaultType = link.getAttribute("type") || "";
    }
    const href = resolved.favicon || link.dataset.defaultHref;
    const type = resolved.favicon ? "image/png" : link.dataset.defaultType;
    if (link.getAttribute("href") !== href) link.setAttribute("href", href);
    if (type && link.getAttribute("type") !== type) link.setAttribute("type", type);
  });
}
