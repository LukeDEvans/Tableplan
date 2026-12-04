// utilities-ui.js — the corner tools panel and the Liv button
// (UTILITIES_MENU_DESIGN.md §13).
//
// Two corner buttons (Luke, 2026-12-03):
//  - The Liv button (where Settings used to be): tap opens Chat with Liv; press
//    and hold talks to Liv (her speech marks pulse; release sends, slide away
//    cancels). bindHoldToTalk.
//  - The tools button (nine dots): tap opens a panel of tool tiles, four to a
//    row, each an icon with a small label (Scan, Camera, Shazam, Calculator,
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
  { id: "scan", label: "Scan" },
  { id: "camera", label: "Camera", phoneOnly: true },
  { id: "shazam", label: "Shazam", phoneOnly: true },
  { id: "calculator", label: "Calculator" },
  { id: "clock", label: "Clock" },
  { id: "wallet", label: "Wallet" },
  { id: "profile", label: "Profile" },
  { id: "settings", label: "Settings" },
]);

// Chat with Liv left the list (Luke, 2026-12-03): it has its own button now,
// where Settings was, and Settings moved in here (Profile and Settings tiles,
// plus the page's own settings under the tiles).

// The items this device shows. `can` = { camera, shazam } capability flags.
export function visibleUtilityItems({ camera = false, shazam = false } = {}) {
  return UTILITY_ITEMS.filter((it) => (it.id === "camera" ? camera : it.id === "shazam" ? shazam : true));
}

export function utilityIcon(id) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[id] || ""}</svg>`;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Shazam's tile shows Shazam's own icon (Luke, 2026-12-03): Apple's official artwork,
// "Shazam Main Logo Icon" › Coloured › SVG, which Luke downloaded. Unaltered apart from
// the viewBox (trimmed to the icon's own square so it fills the tile) and ids prefixed
// so they can't clash. Apple allows apps using ShazamKit to show the Shazam icon;
// don't redraw or recolour it.
export const SHAZAM_ICON_SVG = '<svg viewBox="50 50 100 100" aria-hidden="true" version="1.1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><defs><linearGradient x1="49.9355428%" y1="1.29942602%" x2="50%" y2="100%" id="shz-grad"><stop stop-color="#00AAFF" offset="0%"></stop><stop stop-color="#2255FF" offset="100%"></stop></linearGradient></defs><g id="shz-icon" stroke="none" stroke-width="1" fill="none" fill-rule="evenodd"><g  transform="translate(50.000000, 50.000000)"><path d="M50.0024691,0 C22.3895062,0 0,22.382716 0,49.9993827 L0,49.9993827 C0,77.6092593 22.3895062,100 50.0024691,100 L50.0024691,100 C77.6141975,100 100,77.6092593 100,49.9993827 L100,49.9993827 C100,22.382716 77.6141975,0 50.0024691,0 Z"  fill="url(#shz-grad)"></path><path d="M76.0977954,69.2441517 C71.3527337,74.477485 62.8484127,82.618843 62.4873016,82.968843 C61.3706349,84.0342751 59.9329806,84.5676085 58.5002646,84.5676085 C56.9724868,84.5676085 55.4570547,83.9669912 54.3224868,82.7811887 C52.1150794,80.468843 52.19903,76.8145221 54.5045856,74.6058801 C54.5885362,74.5219295 63.0712522,66.4034109 67.5354498,61.4700776 C69.6465609,59.1392134 70.7089065,56.1466208 70.5206349,53.0577319 C70.3206349,49.7855097 68.7434745,46.7139048 66.0737214,44.4095838 C62.5694004,41.3799542 55.6484127,40.7064974 51.3200177,44.5916825 C48.7422399,46.8997072 45.6181658,50.2997072 45.5891535,50.3336579 C43.4218695,52.681806 39.7724868,52.8355097 37.4224868,50.6787196 C35.0761905,48.5182258 34.916314,44.8583492 37.0780424,42.5077319 C37.2218695,42.3497072 40.6095238,38.6639048 43.6082893,35.9768677 C51.8292769,28.59909 65.2953263,28.4521764 73.6280424,35.6564974 C78.6731041,40.0151393 81.6638448,45.9497072 82.0552028,52.3577319 C82.436067,58.5799542 80.3150794,64.5799542 76.0977954,69.2441517 M41.1632275,69.6558801 C35.8138448,69.6558801 30.4724868,67.886127 26.3718695,64.3398307 C21.3286596,59.9824233 18.3379189,54.0527937 17.9434745,47.6398307 C17.5700177,41.4200776 19.6823633,35.4206949 23.9064374,30.7595838 C28.6471782,25.5213122 37.1527337,17.3787196 37.5113757,17.0342751 C39.8175485,14.8250159 43.4712522,14.9132875 45.6786596,17.2200776 C47.8817461,19.5299542 47.803351,23.1892134 45.4959436,25.394769 C45.4089065,25.4781023 36.9323633,33.5953863 32.4650794,38.5250159 C30.3545856,40.8651393 29.2897707,43.8509418 29.4780424,46.9367443 C29.6798942,50.2120529 31.2570547,53.2842751 33.9237214,55.590448 C37.4323633,58.6268677 44.3514991,59.2898307 48.6811288,55.4126702 C51.2564374,53.0972381 54.3835979,49.6997072 54.4150794,49.6663739 C56.5737214,47.3132875 60.2317461,47.1626702 62.5774251,49.3262504 C64.9255732,51.4842751 65.0823633,55.1466208 62.9218695,57.4972381 C62.7786596,57.6466208 59.3866843,61.3305714 56.3916226,64.0206949 C52.2175485,67.7706949 46.6866843,69.6558801 41.1632275,69.6558801"  fill="#FFFFFF"></path></g></g></svg>';

function tileIcon(id) {
  if (id === "shazam") return `<span class="utility-tile-icon is-brand">${SHAZAM_ICON_SVG}</span>`;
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

  function open() {
    closeOtherMenus();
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
    const tile = e.target.closest?.("[data-util]");
    if (tile) {
      close();
      actions[tile.dataset.util]?.();
      return;
    }
    if (settings && e.target.closest?.("button") && settings.contains(e.target)) close();
  });

  button.addEventListener("click", (e) => {
    e.stopPropagation();
    toggle();
  });

  return { open, close, toggle, isOpen: () => !menu.hidden, render };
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
