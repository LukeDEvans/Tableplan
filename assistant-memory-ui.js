// assistant-memory-ui.js — Settings › Assistant › Memory (AI_ASSISTANT_DESIGN.md
// decision #13: every fact visible, editable and deletable; #14: Household memory is
// read by every member and changed only by the household's admin; #21: Personal
// memory is shown only after Face ID, on this person's own device).

import { parseImport } from "./assistant-memory-import.js";
import { topicCounts } from "./assistant-memory-recall.js";

const AREA_WORDS = { finance: "Finance", mail: "Mail", health: "Health" };

export function renderMemorySection(host, { memory, escapeHtml, infoHeading, isHouseholdAdmin, serverKey = async () => null }) {
  if (!host || !memory) return;
  const box = document.createElement("div");
  box.className = "ai-settings-section liv-memory-section";
  host.appendChild(box);

  const row = (f, layer, canEdit) => `
    <div class="liv-memory-row" data-id="${escapeHtml(f.id)}" data-layer="${layer}">
      <span class="liv-memory-text">${escapeHtml(f.text)}${f.area ? ` <span class="liv-memory-tag">${escapeHtml(AREA_WORDS[f.area] || f.area)}</span>` : ""}</span>
      ${canEdit ? `<button type="button" class="secondary-btn liv-memory-edit">Edit</button><button type="button" class="secondary-btn liv-memory-delete">Delete</button>` : ""}
    </div>`;

  let access; // undefined: not looked yet; null: off; a row: on
  let importing = null; // { items, left } while a file is being reviewed
  let openTopic = null;

  // A large memory is folded by topic; loose ends and core facts stay on top.
  function personalHtml(personal) {
    if (!personal.length) return `<p class="muted-label">Nothing yet.</p>`;
    const loose = personal.filter((f) => f.kind === "loose");
    const facts = personal.filter((f) => f.kind !== "loose");
    const part = (title, list) => (list.length ? `<h6 class="liv-memory-sub">${escapeHtml(title)}</h6>${list.map((f) => row(f, "personal", true)).join("")}` : "");
    if (facts.length <= 20) return part("Loose ends", loose) + (loose.length ? part("What Liv knows", facts) : facts.map((f) => row(f, "personal", true)).join(""));
    const core = facts.filter((f) => f.core);
    const rest = facts.filter((f) => !f.core);
    return part("Loose ends", loose) + part("Always in mind", core) + topicCounts(rest).map(([t, n]) => `
      <button type="button" class="liv-memory-topic" data-topic="${escapeHtml(t)}" aria-expanded="${openTopic === t}"><span>${escapeHtml(t[0].toUpperCase() + t.slice(1))}</span><span>${n}</span></button>
      ${openTopic === t ? rest.filter((f) => (f.topic || "other") === t).map((f) => row(f, "personal", true)).join("") : ""}`).join("");
  }

  function importHtml() {
    if (!importing) return `<div class="liv-memory-tools"><button type="button" class="secondary-btn liv-memory-import">Bring in memories</button><input type="file" class="liv-memory-file" accept=".json,.md,.txt,application/json,text/plain,text/markdown" hidden></div>`;
    const { items, left } = importing;
    return `<div class="liv-memory-review">
      <p><strong>${items.length} to bring in.</strong> Untick any you don't want, and pick who each is about.</p>
      ${items.map((x, i) => `<div class="liv-memory-row"><input type="checkbox" data-import="${i}" ${x.skip ? "" : "checked"} aria-label="Bring in: ${escapeHtml(x.text)}" />
        <span class="liv-memory-text">${escapeHtml(x.text)}${x.topic ? ` <span class="liv-memory-tag">${escapeHtml(x.topic)}</span>` : ""}${x.area ? ` <span class="liv-memory-tag">${escapeHtml(AREA_WORDS[x.area] || x.area)}</span>` : ""}</span>
        <select data-import-about="${i}" aria-label="Who it's about" ${x.area || !isHouseholdAdmin() ? "disabled" : ""}><option value="me"${x.about === "me" ? " selected" : ""}>You</option><option value="household"${x.about === "household" ? " selected" : ""}>Household</option></select></div>`).join("")}
      ${left.length ? `<details><summary>${left.length} left out</summary>${left.map((x) => `<p class="muted-label">${escapeHtml(x.text)} (${escapeHtml(x.why)})</p>`).join("")}</details>` : ""}
      <p class="liv-memory-warning" data-import-error hidden></p>
      <div class="liv-memory-tools"><button type="button" class="primary-btn liv-memory-import-save">Save to memory</button><button type="button" class="secondary-btn liv-memory-import-cancel">Cancel</button></div>
    </div>`;
  }

  function bindExtras() {
    box.querySelectorAll(".liv-memory-topic").forEach((b) => b.addEventListener("click", () => { openTopic = openTopic === b.dataset.topic ? null : b.dataset.topic; draw(); }));
    const file = box.querySelector(".liv-memory-file");
    box.querySelector(".liv-memory-import")?.addEventListener("click", () => file.click());
    file?.addEventListener("change", async () => {
      const f = file.files?.[0];
      if (!f) return;
      const { personal, household } = memory.facts;
      importing = parseImport(await f.text(), { known: [...personal, ...household].map((x) => x.text) });
      if (!isHouseholdAdmin()) importing.items.forEach((x) => { x.about = "me"; });
      draw();
    });
    box.querySelectorAll("[data-import]").forEach((c) => c.addEventListener("change", () => { importing.items[Number(c.dataset.import)].skip = !c.checked; }));
    box.querySelectorAll("[data-import-about]").forEach((s) => s.addEventListener("change", () => { importing.items[Number(s.dataset.importAbout)].about = s.value; }));
    box.querySelector(".liv-memory-import-cancel")?.addEventListener("click", () => { importing = null; draw(); });
    box.querySelector(".liv-memory-import-save")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = "Saving…";
      const out = await memory.addMany(importing.items.filter((x) => !x.skip)).catch(() => ({ ok: false, message: "Couldn't save all of them. Bring the file in again: the ones Liv already has are left out." }));
      if (out.ok) { importing = null; draw(); return; }
      btn.disabled = false; btn.textContent = "Save to memory";
      const err = box.querySelector("[data-import-error]");
      err.hidden = false; err.textContent = out.message;
    });
    const sw = box.querySelector(".liv-memory-server");
    sw?.addEventListener("change", async () => {
      sw.disabled = true;
      const status = box.querySelector("[data-server-status]");
      const say = (t) => { status.hidden = !t; status.textContent = t; };
      try {
        if (!sw.checked) { await memory.stopServer(); access = null; draw(); return; }
        const key = await serverKey();
        if (!key?.box_pub) { sw.checked = false; sw.disabled = false; say("Liv's server isn't set up for this yet."); return; }
        const out = await memory.allowServer({ boxPub: bytes(key.box_pub), kemPub: bytes(key.kem_pub) });
        if (!out.ok) { sw.checked = false; sw.disabled = false; say(out.message); return; }
        access = await memory.serverAccess();
        draw();
      } catch { sw.checked = Boolean(access); sw.disabled = false; say("Couldn't change that just now."); }
    });
    box.querySelector(".liv-history-clear")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      if (btn.dataset.armed !== "1") { btn.dataset.armed = "1"; btn.textContent = "Delete all kept chats?"; return; }
      btn.disabled = true;
      await memory.forgetHistory().then(() => { btn.textContent = "Deleted"; }, () => { btn.disabled = false; btn.textContent = "Couldn't delete"; });
    });
  }
  const bytes = (b64) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));

  function draw() {
    const { personal, household } = memory.facts;
    const admin = isHouseholdAdmin();
    box.innerHTML = `
      ${infoHeading({ tag: "h4", title: "Memory", id: "livMemoryInfo", text: "What Liv remembers from your chats. About you: private to you — encrypted with your Personal Safe, so only your own devices can read it (not even the app owner), unless you turn on “Use my memory when Liv is closed”. Past chats are kept the same way, so Liv can look back at them. About your household: shared with everyone in it; only the household's admin can change it. Facts from Finance, Mail or Health are tagged and used only while that switch is on. Tell Liv \"forget that\" in a chat, or delete here." })}
      ${memory.warning ? `<p class="liv-memory-warning">⚠ ${escapeHtml(memory.warning)}</p>` : ""}
      <h5 class="liv-memory-head">About you</h5>
      ${memory.unlocked
        ? personalHtml(personal)
        : `<button type="button" class="secondary-btn liv-memory-unlock">Unlock with Face ID</button>`}
      <h5 class="liv-memory-head">About your household</h5>
      ${household.length ? household.map((f) => row(f, "household", admin)).join("") : `<p class="muted-label">Nothing yet.</p>`}
      ${memory.unlocked ? `
        ${importHtml()}
        <div class="ai-settings-row">
          <div>${infoHeading({ tag: "strong", title: "Use my memory when Liv is closed", id: "livMemoryServerInfo", text: "Lets Liv's server open everything she remembers about you, and your past chats, so the nightly check-in and your standing jobs can use it. Facts from Finance, Mail and Health still follow their switches. It stays encrypted where it's stored, but anyone who broke into the server could read it. Never includes your Safe. Turn it off any time: the server's copy of the key is deleted. Only yours; everyone chooses for themselves." })}</div>
          <input type="checkbox" class="live-toggle liv-memory-server" aria-label="Use my memory when Liv is closed" ${access ? "checked" : ""} ${access === undefined ? "disabled" : ""} />
        </div>
        <p class="liv-memory-warning" data-server-status hidden></p>
        <button type="button" class="secondary-btn liv-history-clear">Delete kept chats</button>` : ""}
      ${admin ? `<div class="liv-memory-add"><input type="text" class="liv-memory-add-input" maxlength="500" placeholder="Add a household fact" aria-label="Add a household fact" /><button type="button" class="secondary-btn liv-memory-add-btn">Add</button></div>` : ""}`;
    bindExtras();
    if (memory.unlocked && access === undefined) memory.serverAccess().then((r) => { access = r; const sw = box.querySelector(".liv-memory-server"); if (sw) { sw.checked = Boolean(r); sw.disabled = false; } }, () => { /* table not there yet: the switch stays off */ });
    box.querySelector(".liv-memory-unlock")?.addEventListener("click", async () => { await memory.load({ prompt: true }); draw(); });
    box.querySelector(".liv-memory-add-btn")?.addEventListener("click", async () => {
      const input = box.querySelector(".liv-memory-add-input");
      if (!input.value.trim()) return;
      await memory.addHousehold(input.value, { source: "told" });
      draw();
    });
    box.querySelectorAll(".liv-memory-delete").forEach((btn) => btn.addEventListener("click", async () => {
      const r = btn.closest(".liv-memory-row");
      btn.disabled = true;
      if (r.dataset.layer === "household") await memory.forgetHousehold(r.dataset.id); else await memory.forgetPersonal(r.dataset.id);
      draw();
    }));
    box.querySelectorAll(".liv-memory-edit").forEach((btn) => btn.addEventListener("click", () => {
      const r = btn.closest(".liv-memory-row");
      const text = r.querySelector(".liv-memory-text");
      const current = [...(r.dataset.layer === "household" ? memory.facts.household : memory.facts.personal)].find((f) => f.id === r.dataset.id)?.text || "";
      text.innerHTML = `<input type="text" class="liv-memory-edit-input" maxlength="500" aria-label="Edit fact" value="${escapeHtml(current)}" />`;
      btn.textContent = "Save";
      btn.addEventListener("click", async () => {
        const v = r.querySelector(".liv-memory-edit-input").value.trim();
        if (v.length >= 2) { if (r.dataset.layer === "household") await memory.editHousehold(r.dataset.id, v); else await memory.editPersonal(r.dataset.id, v); }
        draw();
      }, { once: true });
    }, { once: true }));
  }

  box.innerHTML = `<p class="muted-label">Loading memory…</p>`;
  memory.load({ prompt: false }).then(draw).catch(() => { box.innerHTML = `<p class="muted-label">Couldn't load Liv's memory.</p>`; });
}
