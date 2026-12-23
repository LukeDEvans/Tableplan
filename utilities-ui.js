// utilities-ui.js — the corner tools panel and the Liv button
// (UTILITIES_MENU_DESIGN.md §13).
//
// Two corner buttons (owner, 2026-12-03):
//  - The Liv button (where Settings used to be): tap opens Chat with Liv; press
//    and hold talks to Liv (her speech marks pulse; release sends, slide away
//    cancels). bindHoldToTalk.
//  - The tools button (nine dots): tap opens a panel of tool tiles, four to a
//    row, each an icon with a small label (Browse, Scan, Camera, Shazam, Calculator,
//    Clock, Wallet, Profile, Settings), and under them the current page's own
//    settings (what the old Settings menu held). bindUtilitiesMenu.
// Each tool opens as a full-screen sheet over the current page (openUtilitySheet).
// Items that don't work on this device are left off (the laptop has no Camera,
// Shazam or alarms).
//
// DOM only, no app state: everything the panel does goes through `actions`.

export const HOLD_MS = 420;
export const CANCEL_DISTANCE = 60;

// Icons are Liv's own line drawings (24×24, stroked in currentColor).
const ICONS = {
  // Home: a house (HOME_DESIGN.md) — the Home Assistant control center.
  home: '<path d="M3.5 11 12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5.5h4V20"/>',
  // Browse: a compass (BROWSER_DESIGN.md) — Liv's own web browser.
  browse: '<circle cx="12" cy="12" r="8.5"/><path d="m15.6 8.4-2.1 5.1-5.1 2.1 2.1-5.1 5.1-2.1Z"/>',
  scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16"/>',
  camera: '<path d="M4.5 8H7l1.8-2.6h6.4L17 8h2.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-8A1.5 1.5 0 0 1 4.5 8Z"/><circle cx="12" cy="13.2" r="3.4"/>',
  shazam: '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
  calculator: '<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01" stroke-width="2.2"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  wallet: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17v4"/><path d="M4 7.5v10A2.5 2.5 0 0 0 6.5 20H19a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H6.5A2.5 2.5 0 0 1 4 7.5Z"/><path d="M16 14.5h.01" stroke-width="2.4"/>',
  profile: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20c1.3-3.6 4.1-5.6 7.5-5.6s6.2 2 7.5 5.6"/>',
  settings: '<g transform="scale(0.75)"><path d="M13.7 4.8h4.6l.7 3.2c.8.3 1.5.7 2.1 1.2l3.1-1 2.3 4-2.4 2.2c.1.5.2 1.1.2 1.6s-.1 1.1-.2 1.6l2.4 2.2-2.3 4-3.1-1c-.6.5-1.3.9-2.1 1.2l-.7 3.2h-4.6L13 24c-.8-.3-1.5-.7-2.1-1.2l-3.1 1-2.3-4 2.4-2.2c-.1-.5-.2-1.1-.2-1.6s.1-1.1.2-1.6l-2.4-2.2 2.3-4 3.1 1c.6-.5 1.3-.9 2.1-1.2l.7-3.2Z"/><path d="M16 12.2a3.8 3.8 0 1 1 0 7.6 3.8 3.8 0 0 1 0-7.6Z"/></g>',
};

export const UTILITY_ITEMS = Object.freeze([
  { id: "home", label: "Home" },
  { id: "browse", label: "Browse", phoneOnly: true },
  { id: "scan", label: "Scan" },
  { id: "camera", label: "Camera", phoneOnly: true },
  { id: "shazam", label: "Shazam", phoneOnly: true },
  { id: "calculator", label: "Calculator" },
  { id: "clock", label: "Clock" },
  { id: "wallet", label: "Wallet" },
  { id: "profile", label: "Profile" },
  { id: "settings", label: "Settings" },
]);

// Chat with Liv left the list (owner, 2026-12-03): it has its own button now,
// where Settings was, and Settings moved in here (Profile and Settings tiles,
// plus the page's own settings under the tiles).

// Home controls the house through Home Assistant (HOME_DESIGN.md; the owner 2026-12-09:
// "the control center in the tools button"). First, since it's the one used most.

// Browse opens Liv's own browser (BROWSER_DESIGN.md; the owner chose the in-Liv route
// 2026-12-09). iPhone app only — a web page can't host a browser.

// The items this device shows. `can` = { browser, camera, shazam } capability flags.
export function visibleUtilityItems({ browser = false, camera = false, shazam = false } = {}) {
  return UTILITY_ITEMS.filter((it) => (it.id === "browse" ? browser : it.id === "camera" ? camera : it.id === "shazam" ? shazam : true));
}

export function utilityIcon(id) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[id] || ""}</svg>`;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Shazam's tile shows Shazam's own icon (owner, 2026-12-03): Apple's official one-colour
// artwork, "Shazam Main Logo Icon" › Black › SVG, which the owner downloaded, filled with the
// theme's colour like the other tools (the owner chose the theme colour over Shazam's blue).
// Shown without its circle, like Shazam's own glyph on the iPhone (owner, 2026-12-07): the
// artwork's outer disc subpath is dropped, leaving the "S" filled, and the viewBox is
// trimmed to the S. The S itself is Apple's shape, unaltered. Don't redraw it.
export const SHAZAM_ICON_SVG = '<svg viewBox="63.2 63.7 72 72" aria-hidden="true" version="1.1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><g stroke="none" stroke-width="1" fill="none" fill-rule="evenodd"><g transform="translate(49.000000, 50.000000)" fill="currentColor"><path d="M73.6280424,35.6564974 C65.2953263,28.4521764 51.8292769,28.59909 43.6082893,35.9768677 C43.403828,36.1600748 43.1975589,36.3479249 42.9906333,36.5389833 L42.5762481,36.9249526 L42.5762481,36.9249526 L42.1621595,37.3169268 C39.6137348,39.7473723 37.1989879,42.3748475 37.0780424,42.5077319 C34.916314,44.8583492 35.0761905,48.5182258 37.4224868,50.6787196 C39.7724868,52.8355097 43.4218695,52.681806 45.5891535,50.3336579 C45.6078043,50.3118325 46.9055367,48.8989356 48.5149491,47.2793333 L48.8773337,46.9165004 C49.1829409,46.6121066 49.4967794,46.3036327 49.8127053,45.9986002 L50.1924252,45.6346945 C50.5723608,45.2734034 50.9517637,44.9214004 51.3200177,44.5916825 C55.6484127,40.7064974 62.5694004,41.3799542 66.0737214,44.4095838 C68.7434745,46.7139048 70.3206349,49.7855097 70.5206349,53.0577319 C70.7089065,56.1466208 69.6465609,59.1392134 67.5354498,61.4700776 C66.0473839,63.1145221 64.112816,65.112876 62.1916455,67.0495929 L61.6910768,67.553152 L61.6910768,67.553152 L60.6990204,68.5453236 C57.4244411,71.8084182 54.5532526,74.5572131 54.5045856,74.6058801 C52.19903,76.8145221 52.1150794,80.468843 54.3224868,82.7811887 C55.4570547,83.9669912 56.9724868,84.5676085 58.5002646,84.5676085 C59.9329806,84.5676085 61.3706349,84.0342751 62.4873016,82.968843 C62.7315827,82.7320783 66.702298,78.9298911 70.714903,74.874397 L71.2382209,74.3442552 L71.2382209,74.3442552 L71.7601971,73.8128737 C73.3222956,72.2185029 74.8417497,70.6294458 76.0977954,69.2441517 C80.3150794,64.5799542 82.436067,58.5799542 82.0552028,52.3577319 C81.6638448,45.9497072 78.6731041,40.0151393 73.6280424,35.6564974 Z M45.6786596,17.2200776 C43.4712522,14.9132875 39.8175485,14.8250159 37.5113757,17.0342751 C37.3004098,17.2368895 34.2704427,20.1378251 30.8460069,23.5586838 L30.3296861,24.0754397 C28.0821022,26.329253 25.7190736,28.7567152 23.9064374,30.7595838 C19.6823633,35.4206949 17.5700177,41.4200776 17.9434745,47.6398307 C18.3379189,54.0527937 21.3286596,59.9824233 26.3718695,64.3398307 C30.4724868,67.886127 35.8138448,69.6558801 41.1632275,69.6558801 C46.6866843,69.6558801 52.2175485,67.7706949 56.3916226,64.0206949 C59.3866843,61.3305714 62.7786596,57.6466208 62.9218695,57.4972381 C65.0823633,55.1466208 64.9255732,51.4842751 62.5774251,49.3262504 C60.2317461,47.1626702 56.5737214,47.3132875 54.4150794,49.6663739 C54.3910935,49.6917707 52.5700695,51.6700804 50.5652549,53.6347734 L50.1875922,54.0025137 C49.6822206,54.491341 49.1716638,54.9716355 48.6811288,55.4126702 C44.3514991,59.2898307 37.4323633,58.6268677 33.9237214,55.590448 C31.2570547,53.2842751 29.6798942,50.2120529 29.4780424,46.9367443 C29.2897707,43.8509418 30.3545856,40.8651393 32.4650794,38.5250159 C36.9323633,33.5953863 45.4089065,25.4781023 45.4959436,25.394769 C47.803351,23.1892134 47.8817461,19.5299542 45.6786596,17.2200776 Z" id="Combined-Shape"></path></g></g></svg>';

function tileIcon(id) {
  if (id === "shazam") return `<span class="utility-tile-icon is-shazam">${SHAZAM_ICON_SVG}</span>`;
  return `<span class="utility-tile-icon">${utilityIcon(id)}</span>`;
}

export function utilityTilesHtml(items) {
  return items.map((it) => `<button type="button" class="utility-tile" role="menuitem" data-util="${it.id}">${tileIcon(it.id)}<span class="utility-tile-label">${esc(it.label)}</span></button>`).join("");
}

// The tools panel. `grid` takes the tiles; `settings` is the page's settings
// list (its buttons keep their own handlers — a tap on one closes the panel).
// `onOpen` runs before the panel shows (the app refreshes the settings list).
export function bindUtilitiesMenu({ button, menu, grid, settings = null, capabilities = () => ({}), actions = {}, onOpen = () => {}, closeOtherMenus = () => {} }) {
  if (!button || !menu) return null;
  const tiles = grid || menu;
  function render() {
    tiles.innerHTML = utilityTilesHtml(visibleUtilityItems(capabilities()));
  }

  // Any press outside the button and the panel closes it. Listened for in the
  // capture phase, so a control that stops its own click from bubbling still closes it.
  const ownerDoc = button.ownerDocument || document;
  function onOutside(e) {
    if (menu.hidden) return;
    const t = e.target;
    if (t instanceof Node && (button.contains(t) || menu.contains(t))) return;
    close();
  }
  function onKey(e) { if (e.key === "Escape" && !menu.hidden) { close(); button.focus?.(); } }

  // The Settings tile can swap the panel to the page's settings list (showSettings);
  // the back arrow, or opening the panel again, brings the tiles back.
  function showTiles() {
    menu.classList.remove("is-settings");
    tiles.hidden = false;
    if (settings) settings.closest("[data-settings-view]")?.setAttribute("hidden", "");
  }
  function showSettings() {
    const view = settings?.closest("[data-settings-view]");
    if (!view) return false;
    tiles.hidden = true;
    view.removeAttribute("hidden");
    menu.classList.add("is-settings");
    view.querySelector("button:not([hidden])")?.focus?.({ preventScroll: true });
    return true;
  }

  function open() {
    closeOtherMenus();
    showTiles();
    render();
    try { onOpen(); } catch { /* ignore */ }
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    ownerDoc.addEventListener("pointerdown", onOutside, true);
    ownerDoc.addEventListener("focusin", onOutside, true);
    ownerDoc.addEventListener("keydown", onKey, true);
  }
  function close() {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    ownerDoc.removeEventListener("pointerdown", onOutside, true);
    ownerDoc.removeEventListener("focusin", onOutside, true);
    ownerDoc.removeEventListener("keydown", onKey, true);
  }
  const toggle = () => (menu.hidden ? open() : close());

  // Bubble phase: a settings button's own handler has already run by now.
  menu.addEventListener("click", (e) => {
    e.stopPropagation();
    if (e.target.closest?.("[data-tools-back]")) { showTiles(); return; }
    const tile = e.target.closest?.("[data-util]");
    if (tile) {
      // An action that returns "stay" keeps the panel open (Settings showing the page's list).
      if (actions[tile.dataset.util]?.({ showSettings }) === "stay") return;
      close();
      return;
    }
    if (settings && e.target.closest?.("button") && settings.contains(e.target)) close();
  });

  button.addEventListener("click", (e) => {
    e.stopPropagation();
    toggle();
  });

  return { open, close, toggle, isOpen: () => !menu.hidden, render, showSettings, showTiles };
}

// ── Press and hold to talk ────────────────────────────────────────────────────
// Tap → onTap; hold HOLD_MS → talkStart, release → talkEnd, slide more than
// CANCEL_DISTANCE away (or the press is cancelled) → talkCancel. The button gets
// .is-talking / .is-cancelling for the look.
export function bindHoldToTalk({ button, onTap = () => {}, talkStart = () => {}, talkEnd = () => {}, talkCancel = () => {}, label = "", beforeHold = () => {} }) {
  if (!button) return null;
  const idleLabel = label || button.getAttribute("aria-label") || "";
  let holdTimer = null;
  let holding = false;
  let cancelled = false;
  let origin = null;
  let suppressClick = false;

  function setTalking(on, cancel = false) {
    button.classList.toggle("is-talking", on);
    button.classList.toggle("is-cancelling", on && cancel);
    button.setAttribute("aria-label", on ? (cancel ? "Release to cancel" : "Listening — release to send") : idleLabel);
  }

  button.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    origin = { x: e.clientX, y: e.clientY };
    holding = false; cancelled = false;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      holding = true;
      suppressClick = true;
      try { beforeHold(); } catch { /* ignore */ }
      try { button.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
      setTalking(true);
      talkStart();
    }, HOLD_MS);
  });
  button.addEventListener("pointermove", (e) => {
    if (!holding || !origin) return;
    const far = Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > CANCEL_DISTANCE;
    if (far !== cancelled) { cancelled = far; setTalking(true, far); }
  });
  const finish = (cancel) => {
    clearTimeout(holdTimer);
    if (!holding) return;
    holding = false;
    setTalking(false);
    if (cancel || cancelled) talkCancel(); else talkEnd();
  };
  button.addEventListener("pointerup", () => finish(false));
  button.addEventListener("pointercancel", () => finish(true));
  button.addEventListener("contextmenu", (e) => e.preventDefault());
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    if (suppressClick) { suppressClick = false; return; }
    onTap();
  });
  return { isTalking: () => holding };
}

// ── Sheets ───────────────────────────────────────────────────────────────────
// A full-screen sheet over the current page. Returns { dialog, body, close }.
export function openUtilitySheet({ title, className = "", onClose = () => {}, headerExtra = "" } = {}) {
  const d = document.createElement("dialog");
  d.className = `utility-sheet ${className}`.trim();
  d.innerHTML = `
    <div class="utility-sheet-inner">
      <header class="utility-sheet-head">
        <h2>${esc(title)}</h2>
        <div class="utility-sheet-actions">${headerExtra}<button type="button" class="icon-btn utility-sheet-close" aria-label="Close">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button></div>
      </header>
      <div class="utility-sheet-body"></div>
    </div>`;
  document.body.appendChild(d);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try { onClose(); } catch { /* ignore */ }
    if (d.open) d.close();
    d.remove();
  };
  const api = { dialog: d, body: d.querySelector(".utility-sheet-body"), close };
  d.querySelector(".utility-sheet-close").addEventListener("click", () => api.close());
  d.addEventListener("cancel", (e) => { e.preventDefault(); api.close(); });
  d.showModal();
  return api;
}

// ── Scan: where should this go? ───────────────────────────────────────────────
// files: image Files; destinations: [{ id, label }]; suggested: id.
// onPick(id) runs the destination; the sheet closes first unless it returns
// "keep-open" (Document asks for a folder in the same sheet).
export function openScanDestinationSheet({ files = [], destinations = [], suggested = "receipt", onPick = () => {}, onClose = () => {} }) {
  const sheet = openUtilitySheet({ title: "Scan", className: "scan-destination-sheet", onClose });
  const urls = files.slice(0, 6).map((f) => URL.createObjectURL(f));
  const done = () => urls.forEach((u) => URL.revokeObjectURL(u));
  const prevClose = sheet.close;
  sheet.close = () => { done(); prevClose(); };
  sheet.body.innerHTML = `
    <div class="scan-dest-previews">${urls.map((u) => `<img src="${u}" alt="">`).join("")}${files.length > 6 ? `<span>+${files.length - 6}</span>` : ""}</div>
    <p class="scan-dest-question">Where should this go?</p>
    <div class="scan-dest-options">
      ${destinations.map((d) => `<button type="button" class="scan-dest-option${d.id === suggested ? " is-suggested" : ""}" data-dest="${esc(d.id)}">${esc(d.label)}${d.id === suggested ? "<small>Suggested</small>" : ""}</button>`).join("")}
    </div>
    <div class="scan-dest-step" hidden></div>`;
  sheet.body.querySelector(".scan-dest-options").addEventListener("click", async (e) => {
    const id = e.target.closest("[data-dest]")?.dataset.dest;
    if (!id) return;
    const keep = await onPick(id, sheet);
    if (keep !== "keep-open") sheet.close();
  });
  return sheet;
}
