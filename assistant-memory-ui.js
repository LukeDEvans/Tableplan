// assistant-memory-ui.js — Settings › Assistant › Memory (AI_ASSISTANT_DESIGN.md
// decision #13: every fact visible, editable and deletable; #14: Household memory is
// read by every member and changed only by the household's admin; #21: Personal
// memory is shown only after Face ID, on this person's own device).

const AREA_WORDS = { finance: "Finance", mail: "Mail", health: "Health" };

export function renderMemorySection(host, { memory, escapeHtml, infoHeading, isHouseholdAdmin }) {
  if (!host || !memory) return;
  const box = document.createElement("div");
  box.className = "ai-settings-section liv-memory-section";
  host.appendChild(box);

  const row = (f, layer, canEdit) => `
    <div class="liv-memory-row" data-id="${escapeHtml(f.id)}" data-layer="${layer}">
      <span class="liv-memory-text">${escapeHtml(f.text)}${f.area ? ` <span class="liv-memory-tag">${escapeHtml(AREA_WORDS[f.area] || f.area)}</span>` : ""}</span>
      ${canEdit ? `<button type="button" class="secondary-btn liv-memory-edit">Edit</button><button type="button" class="secondary-btn liv-memory-delete">Delete</button>` : ""}
    </div>`;

  function draw() {
    const { personal, household } = memory.facts;
    const admin = isHouseholdAdmin();
    box.innerHTML = `
      ${infoHeading({ tag: "h4", title: "Memory", id: "livMemoryInfo", text: "What Liv remembers from your chats. About you: private to you — encrypted with your Personal Safe, so only your own devices can read it (not even the app owner). About your household: shared with everyone in it; only the household's admin can change it. Facts from Finance, Mail or Health are tagged and used only while that switch is on. Tell Liv \"forget that\" in a chat, or delete here." })}
      ${memory.warning ? `<p class="liv-memory-warning">⚠ ${escapeHtml(memory.warning)}</p>` : ""}
      <h5 class="liv-memory-head">About you</h5>
      ${memory.unlocked
        ? (personal.length ? personal.map((f) => row(f, "personal", true)).join("") : `<p class="muted-label">Nothing yet.</p>`)
        : `<button type="button" class="secondary-btn liv-memory-unlock">Unlock with Face ID</button>`}
      <h5 class="liv-memory-head">About your household</h5>
      ${household.length ? household.map((f) => row(f, "household", admin)).join("") : `<p class="muted-label">Nothing yet.</p>`}
      ${admin ? `<div class="liv-memory-add"><input type="text" class="liv-memory-add-input" maxlength="500" placeholder="Add a household fact" aria-label="Add a household fact" /><button type="button" class="secondary-btn liv-memory-add-btn">Add</button></div>` : ""}`;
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
