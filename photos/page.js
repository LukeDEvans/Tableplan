// photos/page.js — the Photos page (PHOTOS_DESIGN.md §7, step 3). Personal only until
// step 4 (owner, 2026-11-16).
//
// • Tabs: All · Favourites · Recently deleted.
// • Timeline: newest first under month headings; only the rows on screen are drawn
//   (photos/grid.js), thumbnails come from the device's cache or storage
//   (photos/library.js).
// • Photo view: swipe between photos. On the iPhone that has the photo: full size,
//   video, Share (the share sheet), Favourite, Markup (saved as an edit of the photo,
//   The owner 2026-11-16) and Delete (from Liv and the phone's library; iOS asks first).
//   Elsewhere (the laptop) it shows the thumbnail, and Favourite and Delete work in
//   Liv; a delete reaches the phone the next time Photos opens there.
// • Send to Receipts (owner, 2026-11-20): a photo of a receipt goes into the receipt
//   scanner from here, since the corner menu's Scan now opens the camera straight away.
//
// • Household (step 4, PHOTOS_DESIGN.md §19): the page opens on the view's library
//   (Personal u-<uid>, Household <groupId>). In Personal, "To Household" moves a photo
//   across and a Household chip shows the shared library alongside; in Household,
//   "To Personal" moves one's own photo back. Removing someone else's photo from
//   Household never deletes it from their phone. Auto-share (Personal, this device):
//   photos taken during an Explore trip, or in chosen iPhone albums, move to Household.
//
// mountPhotosPage(root, deps) → { show(scope, { view, householdScope }), hide(), destroy() }
// deps: rest, presign, plugin (PhotoLibrary or null), convertFileSrc, putFetch,
//       toast(text), confirm(text) → boolean, sendToReceipts(File) (optional),
//       askLiv(File) (optional: opens Chat with Liv with the photo attached),
//       userId, trips() → Explore's trips (optional; their startDate / endDate),
//       storage (localStorage-like, for the layer switch and the share rules)

import { createPhotoLibrary, viewOf, daysLeft } from "./library.js";
import { createPhotosCache } from "./cache.js";
import { photoIdFor } from "./sync.js";
import { shareRuleMatches, tripRangesFrom } from "./share-rules.js";
import { layout, visibleRows, durationText } from "./grid.js";

const TABS = [
  { key: "all", label: "All" },
  { key: "favorites", label: "Favourites" },
  { key: "deleted", label: "Recently deleted" },
];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function longDate(iso) {
  if (!iso) return "No date";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "No date";
  return d.toLocaleString("en-US", { weekday: "short", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

const b64ToBytes = (b64) => { const bin = atob(b64); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i); return out; };

export function mountPhotosPage(root, deps) {
  const { rest, presign, plugin = null, convertFileSrc = (p) => p, putFetch, toast = () => {}, confirm = (t) => globalThis.confirm(t) } = deps;
  const cache = createPhotosCache();
  const library = createPhotoLibrary({ rest, presign, store: cache, userId: deps.userId || null });
  const houseLib = createPhotoLibrary({ rest, presign, store: cache, userId: deps.userId || null }); // the Household layer in Personal
  const storage = deps.storage || globalThis.localStorage;
  const userId = deps.userId || null;
  const LAYER_KEY = `liv-photos-layer-v1:${userId}`;
  const RULES_KEY = `liv-photos-share-rules-v1:${userId}`;
  const readJson = (k, d) => { try { return JSON.parse(storage?.getItem(k) || "null") ?? d; } catch { return d; } };
  const writeJson = (k, v) => { try { storage?.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } };
  let view = "personal";
  let householdScope = null;
  let layerOn = readJson(LAYER_KEY, false) === true;
  const libFor = (p) => (p && p._house ? houseLib : library);
  const canPhone = !!(plugin && typeof plugin.image === "function");

  let scope = null;
  let tab = "all";
  let list = [];
  let geo = null;           // layout()
  let drawn = "";           // which rows are on screen, to skip needless redraws
  let deviceKey = null;
  let opening = null;       // AbortController for the pull in progress
  let visible = false;
  let syncSub = null;
  const urls = new Map();   // id → object URL of its thumbnail (newest last)
  let wanted = new Set();   // ids on screen still waiting for a thumbnail
  let thumbTimer = 0;

  root.innerHTML = `
    <div class="photos-page">
      <div class="photos-head">
        <div class="photos-tabs" role="tablist" aria-label="Photos">
          ${TABS.map((t) => `<button type="button" role="tab" data-photos-tab="${t.key}" aria-selected="${t.key === tab}">${esc(t.label)}</button>`).join("")}
        </div>
        <span class="photos-count" aria-live="polite"></span>
        <button type="button" class="photos-chip" data-act-head="layer" aria-pressed="false" hidden>Household</button>
        <button type="button" class="photos-chip" data-act-head="rules" hidden aria-label="Share automatically">Auto-share</button>
      </div>
      <div class="photos-rules" hidden></div>
      ${canPhone ? "" : `<p class="photos-note">Thumbnails here; full size, video, sharing and Markup are on your iPhone.</p>`}
      <div class="photos-scroll"><div class="photos-canvas"></div><div class="photos-empty" hidden></div></div>
    </div>`;
  const scroller = root.querySelector(".photos-scroll");
  const canvas = root.querySelector(".photos-canvas");
  const empty = root.querySelector(".photos-empty");
  const countEl = root.querySelector(".photos-count");

  // ---- thumbnails -------------------------------------------------------------

  function urlFor(id) {
    const u = urls.get(id);
    if (u) { urls.delete(id); urls.set(id, u); } // most recently used last
    return u || "";
  }
  function keepUrl(id, blob) {
    if (urls.has(id)) return urls.get(id);
    const u = URL.createObjectURL(blob);
    urls.set(id, u);
    while (urls.size > 800) { const [old, ou] = urls.entries().next().value; URL.revokeObjectURL(ou); urls.delete(old); }
    return u;
  }
  function forgetUrl(id) {
    const u = urls.get(id);
    if (u) { URL.revokeObjectURL(u); urls.delete(id); }
  }
  function queueThumbs(ids) {
    for (const id of ids) if (!urls.has(id)) wanted.add(id);
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(loadThumbs, 120); // wait for a fast scroll to settle
  }
  async function loadThumbs() {
    const ids = [...wanted].slice(0, 100);
    wanted = new Set([...wanted].slice(100));
    if (!ids.length) return;
    const own = ids.filter((id) => library.get(id));
    const got = await library.thumbs(own);
    if (layerOn && view === "personal") for (const [k, v] of await houseLib.thumbs(ids.filter((id) => !library.get(id) && houseLib.get(id)))) got.set(k, v);
    for (const [id, blob] of got) {
      const u = keepUrl(id, blob);
      canvas.querySelectorAll(`[data-id="${id}"] img`).forEach((img) => { img.src = u; });
    }
    if (wanted.size) loadThumbs();
  }

  // ---- the grid ---------------------------------------------------------------

  // The page scrolls with the window (so a tap on the status bar goes to the top).
  function viewport() {
    const top = canvas.getBoundingClientRect().top;
    return { scrollTop: Math.max(0, -top), height: window.innerHeight };
  }

  function relayout() {
    const width = canvas.clientWidth || scroller.clientWidth || 360;
    geo = layout(list, { width, grouped: tab !== "deleted" });
    canvas.style.height = `${geo.height}px`;
    drawn = "";
    draw();
  }

  function draw() {
    if (!geo || !visible) return;
    const vp = viewport();
    const rows = visibleRows(geo.rows, vp.scrollTop, vp.height);
    const sig = rows.length ? `${rows[0].y}:${rows[rows.length - 1].y}:${list.length}` : "none";
    if (sig === drawn) return;
    drawn = sig;
    const need = [];
    canvas.innerHTML = rows.map((r) => {
      if (r.type === "head") return `<div class="photos-month" style="top:${r.y}px;height:${r.h}px">${esc(r.label)}</div>`;
      let html = "";
      for (let i = r.start; i < r.end; i += 1) {
        const p = list[i];
        const col = i - r.start;
        const u = urlFor(p.id);
        if (!u && p.has_thumb) need.push(p.id);
        const badge = p.kind === "video" ? `<span class="photos-badge">${esc(durationText(p.duration))}</span>`
          : (tab === "deleted" && p.deleted_at ? `<span class="photos-badge">${daysLeft(p.deleted_at)} d</span>` : "");
        html += `<button type="button" class="photos-cell" data-id="${esc(p.id)}" data-index="${i}" style="left:${col * (geo.cell + geo.gap)}px;top:${r.y}px;width:${geo.cell}px;height:${geo.cell}px" aria-label="${esc(p.kind === "video" ? "Video" : "Photo")}, ${esc(longDate(p.taken_at))}">${u ? `<img src="${u}" alt="" draggable="false">` : `<img alt="" draggable="false">`}${p.favorite && tab !== "favorites" ? `<span class="photos-fav" aria-hidden="true">♥</span>` : ""}${badge}</button>`;
      }
      return html;
    }).join("");
    if (need.length) queueThumbs(need);
  }

  let rafPending = false;
  const onScroll = () => {
    if (rafPending || !visible) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; draw(); });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  const resize = new ResizeObserver(() => { if (visible) relayout(); });
  resize.observe(scroller);

  canvas.addEventListener("click", (e) => {
    const cell = e.target.closest(".photos-cell");
    if (cell) openViewer(Number(cell.dataset.index));
  });

  // ---- Household layer and auto-share (step 4) ---------------------------------

  const layerBtn = root.querySelector('[data-act-head="layer"]');
  const rulesBtn = root.querySelector('[data-act-head="rules"]');
  const rulesBox = root.querySelector(".photos-rules");

  function setHeadControls() {
    const personal = view === "personal" && !!householdScope;
    layerBtn.hidden = !personal;
    layerBtn.setAttribute("aria-pressed", String(layerOn));
    rulesBtn.hidden = !personal;
    if (!personal) rulesBox.hidden = true;
  }

  layerBtn.addEventListener("click", async () => {
    layerOn = !layerOn;
    writeJson(LAYER_KEY, layerOn);
    setHeadControls();
    if (layerOn && householdScope) await houseLib.open(householdScope).catch(() => {});
    rebuild();
  });

  rulesBtn.addEventListener("click", async () => {
    if (!rulesBox.hidden) { rulesBox.hidden = true; return; }
    const rules = readJson(RULES_KEY, { trips: false, albums: [] });
    let albums = [];
    if (canPhone && typeof plugin.albums === "function") {
      try { albums = (await plugin.albums()).albums || []; } catch { albums = []; }
    }
    rulesBox.innerHTML = `
      <p class="photos-rules-title">Move to Household automatically</p>
      <label class="photos-rule"><span>Photos taken during a trip in Explore</span><input type="checkbox" class="live-toggle" data-rule="trips" ${rules.trips ? "checked" : ""}></label>
      ${albums.length ? `<p class="photos-rules-sub">Photos in these iPhone albums</p>${albums.map((a) => `<label class="photos-rule"><span>${esc(a.title)} <span class="photos-rules-n">${Number(a.count) || 0}</span></span><input type="checkbox" class="live-toggle" data-rule-album="${esc(a.id)}" ${(rules.albums || []).includes(a.id) ? "checked" : ""}></label>`).join("")}`
        : canPhone ? "" : `<p class="photos-rules-sub">Album rules are set on your iPhone.</p>`}
      <p class="photos-rules-sub">Checked when Photos opens here; your own photos only.</p>`;
    rulesBox.hidden = false;
  });

  rulesBox.addEventListener("change", () => {
    const prev = readJson(RULES_KEY, { trips: false, albums: [] });
    const trips = !!rulesBox.querySelector('[data-rule="trips"]')?.checked;
    const shown = [...rulesBox.querySelectorAll("[data-rule-album]")];
    const albums = shown.length ? shown.filter((x) => x.checked).map((x) => x.dataset.ruleAlbum) : (prev.albums || []);
    writeJson(RULES_KEY, { trips, albums });
    applyShareRules().catch(() => {});
  });

  // Personal photos (mine, not deleted) that a rule says belong in Household.
  let applying = false;
  async function applyShareRules() {
    if (applying || view !== "personal" || !householdScope) return;
    const rules = readJson(RULES_KEY, { trips: false, albums: [] });
    if (!rules.trips && !(rules.albums || []).length) return;
    applying = true;
    try {
      const albumIds = new Set();
      if ((rules.albums || []).length && canPhone && typeof plugin.albumAssets === "function") {
        deviceKey ||= (await plugin.deviceKey().catch(() => null))?.key || null;
        if (deviceKey) {
          for (const a of rules.albums) {
            let ids = [];
            try { ids = (await plugin.albumAssets({ id: a })).ids || []; } catch { ids = []; }
            for (const lid of ids) albumIds.add(await photoIdFor(deviceKey, lid));
          }
        }
      }
      const trips = rules.trips ? tripRangesFrom(deps.trips?.() || []) : [];
      const move = library.items()
        .filter((p) => !p.deleted_at && (!p.added_by || p.added_by === userId))
        .filter((p) => shareRuleMatches(p, { trips, albumIds }))
        .slice(0, 500)
        .map((p) => p.id);
      if (!move.length) return;
      const n = await library.moveMany(move, householdScope);
      if (n) {
        toast(`${n} ${n === 1 ? "photo" : "photos"} shared to Household.`);
        if (layerOn) await houseLib.refresh().catch(() => {});
        rebuild();
      }
    } finally { applying = false; }
  }

  root.querySelector(".photos-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-photos-tab]");
    if (!b || b.dataset.photosTab === tab) return;
    tab = b.dataset.photosTab;
    root.querySelectorAll("[data-photos-tab]").forEach((x) => x.setAttribute("aria-selected", String(x.dataset.photosTab === tab)));
    rebuild();
    const top = root.getBoundingClientRect().top + window.scrollY - 8;
    if (window.scrollY > top) window.scrollTo(0, top);
  });

  function allItems() {
    const mine = library.items();
    if (!(layerOn && view === "personal" && householdScope)) return mine;
    return mine.concat(houseLib.items().map((x) => ({ ...x, _house: true })));
  }
  function rebuild() {
    const items = allItems();
    list = viewOf(items, tab);
    const all = viewOf(items, "all").length;
    countEl.textContent = tab === "all" ? `${all.toLocaleString("en-US")} photos and videos` : `${list.length.toLocaleString("en-US")}`;
    empty.hidden = list.length > 0;
    if (!list.length) {
      empty.textContent = tab === "deleted" ? "Nothing deleted in the last 30 days."
        : tab === "favorites" ? "No favourites yet. Tap ♡ on a photo to add it."
          : (canPhone ? "No photos yet. Open Settings › Beta › Photos Check and tap Sync now." : "No photos yet. Sync them from the iPhone app: Settings › Beta › Photos Check.");
    }
    relayout();
  }

  // ---- the photo view ---------------------------------------------------------

  let viewer = null;
  let at = -1;
  let viewToken = 0;

  function closeViewer() {
    viewer?.remove();
    viewer = null;
    at = -1;
    document.removeEventListener("keydown", onKey);
  }
  function onKey(e) {
    if (!viewer) return;
    if (e.key === "Escape") closeViewer();
    else if (e.key === "ArrowRight") step(1);
    else if (e.key === "ArrowLeft") step(-1);
  }
  function step(d) {
    const next = at + d;
    if (next >= 0 && next < list.length) showAt(next);
  }

  function openViewer(index) {
    if (!list[index]) return;
    if (!viewer) {
      viewer = document.createElement("div");
      viewer.className = "photos-viewer";
      viewer.setAttribute("role", "dialog");
      viewer.setAttribute("aria-modal", "true");
      viewer.setAttribute("aria-label", "Photo");
      document.body.appendChild(viewer);
      document.addEventListener("keydown", onKey);
      let x0 = null; let y0 = null;
      viewer.addEventListener("touchstart", (e) => { if (e.touches.length === 1) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; } }, { passive: true });
      viewer.addEventListener("touchend", (e) => {
        if (x0 === null) return;
        const dx = e.changedTouches[0].clientX - x0;
        const dy = e.changedTouches[0].clientY - y0;
        x0 = null;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
        else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.5) closeViewer();
      });
      viewer.addEventListener("click", onViewerClick);
    }
    showAt(index);
  }

  async function showAt(index) {
    at = index;
    const p = list[index];
    const token = ++viewToken;
    const deleted = !!p.deleted_at;
    const thumb = urlFor(p.id);
    viewer.innerHTML = `
      <div class="photos-viewer-top">
        <div class="photos-viewer-when">${esc(longDate(p.taken_at))}${p.kind === "video" ? ` · ${esc(durationText(p.duration))}` : ""}</div>
        <button type="button" class="photos-viewer-close" data-act="close">Done</button>
      </div>
      <div class="photos-viewer-stage">
        <img class="photos-viewer-img" alt="" src="${thumb}" draggable="false">
        ${p.kind === "video" && canPhone ? `<button type="button" class="photos-play" data-act="play" aria-label="Play video">▶</button>` : ""}
      </div>
      <p class="photos-viewer-note" hidden></p>
      <div class="photos-viewer-actions">
        ${deleted
          ? `<span class="photos-viewer-left">${daysLeft(p.deleted_at)} days left</span><button type="button" data-act="restore">Put back</button>`
          : `${canPhone ? `<button type="button" data-act="share">Share</button>` : ""}
             ${canPhone && p.kind === "photo" ? `<button type="button" data-act="markup">Markup</button>` : ""}
             ${canPhone && p.kind === "photo" && deps.sendToReceipts ? `<button type="button" data-act="receipt" aria-label="Send to Receipts">Receipt</button>` : ""}
             ${p.kind === "photo" && deps.askLiv ? `<button type="button" data-act="ask" aria-label="Ask Liv about this photo">Ask Liv</button>` : ""}
             ${moveButton(p)}
             <button type="button" data-act="fav" aria-pressed="${!!p.favorite}" aria-label="${p.favorite ? "Unfavourite" : "Favourite"}">${p.favorite ? "♥" : "♡"}</button>
             <button type="button" data-act="delete" class="is-danger">${isOthers(p) ? "Remove" : "Delete"}</button>`}
      </div>`;
    if (!thumb && p.has_thumb) {
      const got = await libFor(p).thumbs([p.id]);
      const blob = got.get(p.id);
      if (blob && token === viewToken) viewer.querySelector(".photos-viewer-img").src = keepUrl(p.id, blob);
    }
    if (canPhone && !deleted && p.kind === "photo") {
      const localId = await localIdOf(p.id);
      if (token !== viewToken) return;
      if (!localId) { note("This photo isn't on this iPhone, so it shows small."); return; }
      try {
        const { path } = await plugin.image({ id: localId, size: 2048 });
        if (token === viewToken && viewer) viewer.querySelector(".photos-viewer-img").src = convertFileSrc(path);
      } catch { if (token === viewToken) note("Couldn't open the full photo."); }
    } else if (!canPhone && !deleted) {
      note(p.kind === "video" ? "Videos play on your iPhone." : "Full size is on your iPhone.");
    }
  }

  function note(text) {
    const n = viewer?.querySelector(".photos-viewer-note");
    if (n) { n.textContent = text; n.hidden = false; }
  }

  const localIds = new Map();
  async function localIdOf(id) {
    if (!canPhone) return null;
    if (localIds.has(id)) return localIds.get(id);
    deviceKey ||= (await plugin.deviceKey().catch(() => null))?.key || null;
    const lid = await library.localIdFor(id, deviceKey).catch(() => null);
    localIds.set(id, lid);
    return lid;
  }

  async function onViewerClick(e) {
    const b = e.target.closest("[data-act]");
    if (!b || at < 0) return;
    const p = list[at];
    const act = b.dataset.act;
    if (act === "close") { closeViewer(); return; }
    b.disabled = true;
    try {
      if (act === "play") {
        const lid = await localIdOf(p.id);
        if (!lid) { toast("This video isn't on this iPhone."); return; }
        await plugin.playVideo({ id: lid });
      } else if (act === "share") {
        const lid = await localIdOf(p.id);
        if (!lid) { toast("This photo isn't on this iPhone."); return; }
        await plugin.share({ ids: [lid] });
      } else if (act === "fav") {
        const on = !p.favorite;
        const lid = await localIdOf(p.id);
        if (lid) await plugin.favorite({ id: lid, on });
        await libFor(p).update(p.id, { favorite: on });
        refreshAfterChange(p.id);
      } else if (act === "markup") {
        const lid = await localIdOf(p.id);
        if (!lid) { toast("This photo isn't on this iPhone."); return; }
        const { saved } = await plugin.markup({ id: lid });
        if (saved) { await refreshThumb(p.id, lid); showAt(at); }
      } else if (act === "receipt") {
        const lid = await localIdOf(p.id);
        if (!lid) { toast("This photo isn't on this iPhone."); return; }
        const { path } = await plugin.image({ id: lid, size: 2048 });
        const blob = await (await fetch(convertFileSrc(path))).blob();
        const file = new File([blob], `receipt-${p.id}.jpg`, { type: blob.type && blob.type.startsWith("image/") ? blob.type : "image/jpeg" });
        closeViewer();
        deps.sendToReceipts(file);
      } else if (act === "ask") {
        // Full size from this iPhone when it has the photo; otherwise the thumbnail.
        const lid = await localIdOf(p.id);
        let blob = null;
        if (lid) { const { path } = await plugin.image({ id: lid, size: 2048 }); blob = await (await fetch(convertFileSrc(path))).blob(); }
        else { const u = urlFor(p.id); blob = u ? await (await fetch(u)).blob() : (await libFor(p).thumbs([p.id])).get(p.id) || null; }
        if (!blob) { toast("Couldn't get this photo."); return; }
        const file = new File([blob], `photo-${String(p.taken_at || "").slice(0, 10) || p.id}.jpg`, { type: blob.type && blob.type.startsWith("image/") ? blob.type : "image/jpeg" });
        closeViewer();
        deps.askLiv(file);
      } else if (act === "to-household" || act === "to-personal") {
        const to = act === "to-household" ? householdScope : (userId ? `u-${userId}` : null);
        if (!to) return;
        await libFor(p).update(p.id, { scope: to });
        toast(act === "to-household" ? "Moved to Household." : "Moved to Personal.");
        if (act === "to-household" && layerOn) await houseLib.refresh().catch(() => {});
        if (act === "to-personal" && view === "personal") await library.refresh().catch(() => {});
        afterRemoval();
      } else if (act === "delete") {
        await deletePhoto(p);
      } else if (act === "restore") {
        await libFor(p).update(p.id, { deleted_at: null });
        const lid = await localIdOf(p.id);
        toast(canPhone && !lid ? "Put back in Liv. Its original is in the Photos app's Recently Deleted; put it back there too." : "Put back.");
        localIds.delete(p.id);
        afterRemoval();
      }
    } catch (error) {
      const code = String(error?.code || "");
      if (code !== "CANCELLED") toast(code === "DENIED" ? "Photo access is off. Turn it on for Live in iPhone Settings › Privacy › Photos." : "That didn't work. Try again.");
    } finally {
      if (b.isConnected) b.disabled = false;
    }
  }

  // Delete everywhere (decision 11): on the phone that has it, iOS asks and the photo
  // goes to its Recently Deleted; elsewhere it goes now in Liv and from the phone the
  // next time Photos opens there.
  async function deletePhoto(p) {
    if (isOthers(p)) {
      // Someone else's photo in Household: it leaves Household only (owner, 2026-12-13).
      if (!confirm("Remove this photo from Household? It stays on the phone it came from.")) return;
      await libFor(p).update(p.id, { deleted_at: new Date().toISOString() });
      afterRemoval();
      return;
    }
    const lid = await localIdOf(p.id);
    if (lid) {
      const res = await plugin.deletePhotos({ ids: [lid] }); // rejects CANCELLED if the person says no
      if (!(res?.deleted || []).length && !(res?.missing || []).length) return;
      await libFor(p).update(p.id, { deleted_at: new Date().toISOString() });
      await library.markMissing([p.id], deviceKey).catch(() => {});
      localIds.delete(p.id);
    } else {
      const msg = canPhone
        ? "Delete this photo? It isn't on this iPhone; it's removed from the phone that has it the next time Liv opens there."
        : "Delete this photo? It's removed from your iPhone (and iCloud) the next time Photos opens in Liv there.";
      if (!confirm(msg)) return;
      await libFor(p).update(p.id, { deleted_at: new Date().toISOString() });
    }
    afterRemoval();
  }

  // A Household photo someone else added (removing it never touches their phone).
  function isOthers(p) {
    return !!(p.added_by && userId && p.added_by !== userId && (view === "household" || p._house));
  }
  function moveButton(p) {
    if (view === "personal" && !p._house && householdScope) return `<button type="button" data-act="to-household">To Household</button>`;
    if ((view === "household" || p._house) && userId && p.added_by === userId) return `<button type="button" data-act="to-personal">To Personal</button>`;
    return "";
  }

  function afterRemoval() {
    const keep = at;
    rebuild();
    if (!list.length) { closeViewer(); return; }
    showAt(Math.min(keep, list.length - 1));
  }

  function refreshAfterChange(id) {
    const keepId = id;
    rebuild();
    const i = list.findIndex((x) => x.id === keepId);
    if (i >= 0) showAt(i); else if (list.length) showAt(Math.min(at, list.length - 1)); else closeViewer();
  }

  // After Markup: a new thumbnail from the edited photo, uploaded now (the sync would
  // also do it, but only where the server has the change step, §18).
  async function refreshThumb(id, lid) {
    try {
      const shot = await plugin.thumbs({ ids: [lid] });
      const b64 = shot?.items?.[0]?.b64;
      if (!b64) return;
      const bytes = b64ToBytes(b64);
      const [signed] = await presign("put", [{ tier: "photos", fileId: id, part: "thumb", size: bytes.length }]);
      const res = await putFetch(signed.url, { method: "PUT", headers: signed.headers || {}, body: bytes });
      if (!res.ok) return;
      await library.update(id, { has_thumb: true, thumb_bytes: bytes.length });
      await library.dropThumb(id);
      forgetUrl(id);
      drawn = "";
      draw();
    } catch { /* the old thumbnail stays until the next sync */ }
  }

  // Deletes made on the laptop, carried out on this phone (one iOS confirmation). If
  // the person says no here, the photos come back in Liv: nothing is deleted from the
  // phone without its owner choosing it there.
  async function carryOutPhoneDeletes() {
    if (!canPhone || typeof plugin.deletePhotos !== "function") return;
    deviceKey ||= (await plugin.deviceKey().catch(() => null))?.key || null;
    const pending = await library.pendingPhoneDeletes(deviceKey).catch(() => []);
    if (!pending.length) return;
    try {
      const res = await plugin.deletePhotos({ ids: pending.map((x) => x.localId) });
      const done = new Set([...(res?.deleted || []), ...(res?.missing || [])]);
      await library.markMissing(pending.filter((x) => done.has(x.localId)).map((x) => x.id), deviceKey);
    } catch (error) {
      if (String(error?.code || "") === "CANCELLED") {
        for (const x of pending) await library.update(x.id, { deleted_at: null }).catch(() => {});
        toast(`Kept on your iPhone, so ${pending.length === 1 ? "that photo is" : "those photos are"} back in Liv.`);
        rebuild();
      }
    }
  }

  // Favourites set in Liv elsewhere (the laptop) reach this phone's library when Photos
  // opens here. The phone's favourite then matches Liv's, so its next change carries the
  // same value back (photo_sync_update keeps Liv's newer choice meanwhile).
  async function takeLivFavourites() {
    if (!canPhone || typeof plugin.favorite !== "function") return;
    deviceKey ||= (await plugin.deviceKey().catch(() => null))?.key || null;
    if (!deviceKey) return;
    const metaKey = `${scope}|favourites|${deviceKey}`;
    const meta = (await cache.getMeta(metaKey).catch(() => null)) || {};
    const changes = await library.favouritesSince(meta.since || null, deviceKey).catch(() => []);
    let since = meta.since || null;
    for (const c of changes) {
      if (c.localId) {
        try { await plugin.favorite({ id: c.localId, on: c.favorite }); } catch { return; } // try again next open
      }
      since = c.at;
    }
    if (since !== meta.since) await cache.setMeta(metaKey, { since }).catch(() => {});
  }

  // ---- show / hide --------------------------------------------------------------

  async function show(nextScope, opts = {}) {
    visible = true;
    view = opts.view === "household" ? "household" : "personal";
    householdScope = opts.householdScope || null;
    setHeadControls();
    if (nextScope !== scope) {
      scope = nextScope;
      localIds.clear();
      for (const id of [...urls.keys()]) forgetUrl(id);
    }
    if (!syncSub && plugin && typeof plugin.addListener === "function") {
      syncSub = true;
      try { await plugin.addListener("photoSyncDone", () => { if (visible) library.refresh().then((n) => { if (n) rebuild(); }).catch(() => {}); }); } catch { /* refreshed on the next open */ }
    }
    opening?.abort();
    opening = new AbortController();
    const signal = opening.signal;
    try {
      const { changed } = await library.open(scope, { signal, onCached: (items) => { if (items.length) rebuild(); } });
      if (signal.aborted) return;
      if (view === "personal" && layerOn && householdScope) await houseLib.open(householdScope, { signal }).catch(() => {});
      if (signal.aborted) return;
      rebuild();
      carryOutPhoneDeletes();
      takeLivFavourites();
      applyShareRules().catch(() => {});
    } catch {
      if (!list.length) { empty.hidden = false; empty.textContent = "Couldn't load your photos. Check the connection and open Photos again."; }
    }
  }

  function hide() {
    visible = false;
    opening?.abort();
    closeViewer();
  }

  function destroy() {
    hide();
    resize.disconnect();
    window.removeEventListener("scroll", onScroll);
    for (const id of [...urls.keys()]) forgetUrl(id);
    cache.close();
    root.innerHTML = "";
  }

  return { show, hide, destroy };
}
