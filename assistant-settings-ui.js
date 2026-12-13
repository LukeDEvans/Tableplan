// assistant-settings-ui.js — Settings › Liv (AI_ASSISTANT_DESIGN.md).
//
//   Tone            per person (decision 17) — state.livPrefs.tone (personal
//                   `recreate` row, TRACKED_SETTINGS "fields")
//   Model           manual override, the app owner only (decision 8) —
//                   state.livPrefs.model; the server re-checks ownership
//   Budget          per-person shares of the $15 (decision #20), owner only —
//                   assistant_budget_shares; blank = an even split of what's left
//   Model versions  the pinned versions (decision #23), owner only, with a
//                   one-tap revert to the previous version
//
// Later sections (Memory, Jobs, Activity) mount into the same host through
// `extraSections`. Pure helpers are exported for tests; the DOM part takes its
// dependencies injected (ARCHITECTURE.md module pattern).

export const LIV_TONES = Object.freeze([
  ["chatty", "Warm and chatty"],
  ["concise", "Warm but concise"],
  ["irish", "Warm, light Irish wording"],
  ["dry", "Dry and concise"],
]);
export const LIV_MODEL_CHOICES = Object.freeze([
  ["", "Automatic"],
  ["haiku", "Haiku (quick)"],
  ["sonnet", "Sonnet"],
  ["opus", "Opus"],
  ["local", "Home server"],
]);
export const BUDGET_TOTAL = 15;

export function livPrefs(state) {
  const p = state?.livPrefs && typeof state.livPrefs === "object" ? state.livPrefs : {};
  return {
    tone: LIV_TONES.some(([k]) => k === p.tone) ? p.tone : "chatty",
    model: LIV_MODEL_CHOICES.some(([k]) => k === p.model) ? p.model : "",
  };
}

// What the client adds to each gateway request (the server validates both).
export function livRequestPrefs(state, { owner = false } = {}) {
  const p = livPrefs(state);
  return { tone: p.tone, ...(owner && p.model ? { model: p.model } : {}) };
}

// Same rule as the gateway's personShare, for display: explicit shares win, the
// rest split evenly.
export function displayShares(people = [], shares = {}, total = BUDGET_TOTAL) {
  const explicit = {};
  for (const [k, v] of Object.entries(shares || {})) if (v !== "" && v != null && Number.isFinite(Number(v))) explicit[k] = Math.max(0, Number(v));
  const unset = people.filter((p) => !(p.user_id in explicit));
  const left = Math.max(0, total - Object.values(explicit).reduce((a, b) => a + b, 0));
  const even = unset.length ? Math.round((left / unset.length) * 100) / 100 : 0;
  return people.map((p) => ({ ...p, share: p.user_id in explicit ? explicit[p.user_id] : even, explicit: p.user_id in explicit }));
}

export function sharesOverTotal(shares = {}, total = BUDGET_TOTAL) {
  const sum = Object.values(shares).filter((v) => v !== "" && v != null).reduce((a, v) => a + (Number(v) || 0), 0);
  return sum > total + 0.001;
}

export function createAssistantSettings(deps) {
  const { state, persist, isAppOwner, supabaseBaseUrl, supabaseHeaders, escapeHtml, infoHeading } = deps;

  const rest = (path, init = {}) => fetch(`${supabaseBaseUrl()}/rest/v1/${path}`, { ...init, headers: { ...supabaseHeaders(), "content-type": "application/json", ...(init.headers || {}) } });

  function setPref(key, value) {
    if (!state.livPrefs || typeof state.livPrefs !== "object") state.livPrefs = {};
    state.livPrefs[key] = value;
    persist();
  }

  function html() {
    const p = livPrefs(state);
    const owner = isAppOwner();
    return `
      <div class="ai-settings-section liv-settings">
        <div class="ai-settings-row">
          <div>${infoHeading({ tag: "strong", title: "Tone", id: "livToneInfo", text: "How Liv talks to you. Just yours — everyone picks their own. Typing “be brief” or “explain more” in a chat changes it for that chat only." })}</div>
          <select id="livToneSelect" aria-label="Liv's tone">
            ${LIV_TONES.map(([k, l]) => `<option value="${k}"${p.tone === k ? " selected" : ""}>${escapeHtml(l)}</option>`).join("")}
          </select>
        </div>
        ${owner ? `<div class="ai-settings-row">
          <div>${infoHeading({ tag: "strong", title: "Model", id: "livModelInfo", text: "Automatic sends quick requests to Haiku and harder ones to Sonnet. Pick one to use it for everything you ask. Only you have this choice; it doesn't change anyone else's." })}</div>
          <select id="livModelSelect" aria-label="Liv's model">
            ${LIV_MODEL_CHOICES.map(([k, l]) => `<option value="${k}"${p.model === k ? " selected" : ""}>${escapeHtml(l)}</option>`).join("")}
          </select>
        </div>` : ""}
      </div>
      ${owner ? `<div class="ai-settings-section liv-budget-section">
        ${infoHeading({ tag: "h4", title: "Budget", id: "livBudgetInfo", text: `Liv's AI budget is $${BUDGET_TOTAL} a month in total, divided per person. Leave a share blank to split what's left evenly. When someone reaches their share, Liv uses her quickest model for them until the 1st; everyone else is unaffected. You get a heads-up when the total passes $10.` })}
        <div id="livBudgetList" class="liv-budget-list"><p class="muted-label">Loading…</p></div>
      </div>
      <div class="ai-settings-section liv-pins-section">
        ${infoHeading({ tag: "h4", title: "Model versions", id: "livPinsInfo", text: "Liv uses exact model versions. When a new version comes out it's tested against Liv's eval set; if it scores at least as well with no safety failures, Liv switches on her own and lets you know. Undo puts the previous version back." })}
        <div id="livPinsList" class="liv-pins-list"><p class="muted-label">Loading…</p></div>
      </div>` : ""}
      <div id="livExtraSections"></div>`;
  }

  async function loadBudget(box) {
    let people = [], spent = [], shares = [];
    try {
      const [a, b, c] = await Promise.all([
        rest("rpc/assistant_people_for_owner", { method: "POST", body: "{}" }),
        rest("rpc/assistant_month_by_person", { method: "POST", body: "{}" }),
        rest("assistant_budget_shares?select=user_id,share_usd"),
      ]);
      if (!a.ok || !b.ok || !c.ok) throw new Error("load");
      [people, spent, shares] = await Promise.all([a.json(), b.json(), c.json()]);
    } catch {
      box.innerHTML = `<p class="muted-label">Budget shares aren't set up yet.</p>`;
      return;
    }
    const shareMap = Object.fromEntries(shares.map((s) => [s.user_id, Number(s.share_usd)]));
    const spentMap = Object.fromEntries(spent.map((s) => [s.user_id, Number(s.spent) || 0]));
    const rows = displayShares(people, shareMap);
    box.innerHTML = `${rows.map((r) => `
      <div class="liv-budget-row" data-user="${escapeHtml(r.user_id)}">
        <span class="liv-budget-name">${escapeHtml(r.display_name || "Someone")}</span>
        <span class="liv-budget-spent">$${(spentMap[r.user_id] || 0).toFixed(2)} of</span>
        <input type="number" inputmode="decimal" min="0" max="${BUDGET_TOTAL}" step="0.5" class="liv-budget-input" aria-label="Share for ${escapeHtml(r.display_name || "this person")}" value="${r.explicit ? r.share : ""}" placeholder="${r.share.toFixed(2)}" />
      </div>`).join("")}
      <p class="liv-budget-error" hidden>The shares add up to more than $${BUDGET_TOTAL}.</p>`;
    const err = box.querySelector(".liv-budget-error");
    box.querySelectorAll(".liv-budget-input").forEach((input) => input.addEventListener("change", async () => {
      const userId = input.closest(".liv-budget-row").dataset.user;
      const next = { ...shareMap };
      if (input.value === "") delete next[userId]; else next[userId] = Number(input.value);
      if (sharesOverTotal(next)) { err.hidden = false; input.value = shareMap[userId] ?? ""; return; }
      err.hidden = true;
      const ok = input.value === ""
        ? (await rest(`assistant_budget_shares?user_id=eq.${encodeURIComponent(userId)}`, { method: "DELETE" })).ok
        : (await rest("assistant_budget_shares", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ user_id: userId, share_usd: Number(input.value), updated_at: new Date().toISOString() }) })).ok;
      if (ok) loadBudget(box);
    }));
  }

  async function loadPins(box) {
    let pins = [];
    try {
      const r = await rest("assistant_model_pins?select=tier,model_id,previous_model_id,eval_score,switched_at&order=tier.asc");
      if (!r.ok) throw new Error("load");
      pins = await r.json();
    } catch {
      box.innerHTML = `<p class="muted-label">Model versions aren't set up yet.</p>`;
      return;
    }
    box.innerHTML = pins.map((p) => `
      <div class="liv-pin-row" data-tier="${escapeHtml(p.tier)}">
        <span class="liv-pin-model">${escapeHtml(p.model_id)}</span>
        <span class="muted-label">${p.eval_score != null ? `eval ${Math.round(Number(p.eval_score) * 100)}% · ` : ""}since ${escapeHtml(String(p.switched_at || "").slice(0, 10))}</span>
        ${p.previous_model_id ? `<button type="button" class="secondary-btn liv-pin-undo">Undo (back to ${escapeHtml(p.previous_model_id)})</button>` : ""}
        <button type="button" class="secondary-btn liv-pin-eval">Run evals</button>
      </div>`).join("") || `<p class="muted-label">No versions pinned.</p>`;
    box.insertAdjacentHTML("beforeend", `<div class="liv-eval-runs"><p class="muted-label">Loading eval runs…</p></div>`);
    loadEvalRuns(box.querySelector(".liv-eval-runs"));
    box.querySelectorAll(".liv-pin-eval").forEach((btn) => btn.addEventListener("click", async () => {
      const tier = btn.closest(".liv-pin-row").dataset.tier;
      btn.disabled = true;
      const out = await gateway({ op: "eval_run", tier }).catch(() => null);
      btn.textContent = out?.note ? "Started" : "Couldn't start";
      loadEvalRuns(box.querySelector(".liv-eval-runs"), out?.note);
    }));
    box.querySelectorAll(".liv-pin-undo").forEach((btn) => btn.addEventListener("click", async () => {
      const tier = btn.closest(".liv-pin-row").dataset.tier;
      const pin = pins.find((x) => x.tier === tier);
      if (!pin?.previous_model_id) return;
      btn.disabled = true;
      await rest(`assistant_model_pins?tier=eq.${encodeURIComponent(tier)}`, {
        method: "PATCH", headers: { prefer: "return=minimal" },
        body: JSON.stringify({ model_id: pin.previous_model_id, previous_model_id: pin.model_id, eval_score: null, switched_at: new Date().toISOString() }),
      });
      loadPins(box);
    }));
  }

  // Step 11: the gateway's eval status (owner only on the server too).
  async function gateway(body) {
    const r = await fetch(`${supabaseBaseUrl()}/functions/v1/liv-assistant`, { method: "POST", headers: { ...supabaseHeaders(), "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`gateway ${r.status}`);
    return r.json();
  }
  const STATUS = { queued: "waiting", running: "running", done: "done", skipped: "skipped", failed: "failed" };
  const KIND = { baseline: "measuring the current version", candidate: "testing a new version", manual: "check" };
  async function loadEvalRuns(box, note = "") {
    if (!box) return;
    let data = null;
    try { data = await gateway({ op: "evals" }); } catch { box.innerHTML = `<p class="muted-label">Eval runs couldn't be loaded.</p>`; return; }
    const runs = Array.isArray(data?.runs) ? data.runs : [];
    box.innerHTML = `${note ? `<p class="muted-label">${escapeHtml(note)}</p>` : ""}${runs.length ? runs.map((r) => {
      const sum = r.summary || {};
      const progress = r.status === "running" || r.status === "queued" ? `${r.cursor || 0}/${data.total}` : sum.total ? `${sum.passed}/${sum.total} (${Math.round((sum.score || 0) * 100)}%), ${sum.safetyFailed || 0} safety failures${sum.hard?.total ? `, harder set ${sum.hard.passed}/${sum.hard.total}` : ""}` : "";
      return `<div class="liv-eval-run"><span>${escapeHtml(r.model_id)} · ${escapeHtml(KIND[r.kind] || r.kind)} · ${escapeHtml(STATUS[r.status] || r.status)}</span><span class="muted-label">${escapeHtml(progress)}${Number(r.cost_usd) ? ` · $${Number(r.cost_usd).toFixed(2)}` : ""}${r.note ? ` · ${escapeHtml(r.note)}` : ""}</span></div>`;
    }).join("") : `<p class="muted-label">No eval runs yet. Liv checks for new versions every Monday; "Run evals" measures the current one (about ${data?.total || 110} requests, roughly $0.50–2, counted in the month's $15).</p>`}`;
  }

  // Renders into `host` (a div at the top of Settings › Assistant). `extra` is an
  // array of (hostEl) => void for later sections (Memory, Jobs, Activity).
  function render(host, extra = []) {
    if (!host) return;
    host.innerHTML = html();
    host.querySelector("#livToneSelect")?.addEventListener("change", (e) => setPref("tone", e.target.value));
    host.querySelector("#livModelSelect")?.addEventListener("change", (e) => setPref("model", e.target.value));
    const budget = host.querySelector("#livBudgetList");
    if (budget) loadBudget(budget);
    const pins = host.querySelector("#livPinsList");
    if (pins) loadPins(pins);
    const more = host.querySelector("#livExtraSections");
    for (const fn of extra) { try { fn(more); } catch (e) { console.error("[liv settings]", e); } }
  }

  return { render, setPref, prefs: () => livPrefs(state), requestPrefs: () => livRequestPrefs(state, { owner: isAppOwner() }) };
}
