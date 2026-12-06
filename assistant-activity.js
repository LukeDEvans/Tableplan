// assistant-activity.js — Settings › Assistant › Activity (AI_ASSISTANT_DESIGN.md #33):
// everything Liv did for the person, by day — Liv's server-side changes and Duet's
// (assistant_my_changes) plus the app's own on-device actions (state.aiActionLog) —
// with Undo where the change can still be undone. Pure grouping + a small renderer.

const DAY = 24 * 3600 * 1000;

function dayLabel(iso, now) {
  const d = new Date(iso);
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / DAY);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
}

// serverRows: assistant_my_changes rows; localLog: state.aiActionLog entries.
// Reads (tools that changed nothing) are left out of the local log's view.
export function activityByDay(serverRows = [], localLog = [], now = new Date()) {
  const items = [
    ...serverRows.map((r) => ({ key: `s:${r.id}`, id: r.id, at: r.created_at, source: r.source || "Liv", text: String(r.summary || r.tool || "").trim(), canUndo: Boolean(r.can_undo), undone: Boolean(r.undone_at) })),
    ...localLog.filter((e) => e && e.ts && e.result && !/^(No |Nothing |Couldn't|✕)/.test(String(e.result)))
      .map((e) => ({ key: `l:${e.id}`, id: null, at: e.ts, source: "Liv (this device)", text: String(e.result).split("\n")[0].trim(), canUndo: false, undone: false })),
  ].filter((i) => i.text && !Number.isNaN(Date.parse(i.at)));
  items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const groups = [];
  for (const it of items) {
    const label = dayLabel(it.at, now);
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(it);
  }
  return groups;
}

export function renderActivitySection(host, { loadServer, localLog, undo, escapeHtml, infoHeading }) {
  if (!host) return;
  const box = document.createElement("div");
  box.className = "ai-settings-section liv-activity-section";
  host.appendChild(box);
  const time = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  async function draw() {
    box.innerHTML = `${infoHeading({ tag: "h4", title: "Activity", id: "livActivityInfo", text: "Everything Liv — and Duet, if you've connected it — changed for you, newest first. Undo puts a change back while nothing newer has touched the same thing." })}<p class="muted-label">Loading…</p>`;
    let rows = [];
    try { rows = await loadServer(); } catch { rows = []; }
    const groups = activityByDay(rows, localLog());
    box.innerHTML = `${infoHeading({ tag: "h4", title: "Activity", id: "livActivityInfo", text: "Everything Liv — and Duet, if you've connected it — changed for you, newest first. Undo puts a change back while nothing newer has touched the same thing." })}
      ${groups.length ? groups.slice(0, 14).map((g) => `
        <h5 class="liv-memory-head">${escapeHtml(g.label)}</h5>
        ${g.items.slice(0, 60).map((i) => `
          <div class="liv-activity-row${i.undone ? " is-undone" : ""}" data-id="${escapeHtml(i.id || "")}">
            <span class="liv-activity-time">${escapeHtml(time(i.at))}</span>
            <span class="liv-activity-text">${escapeHtml(i.text)} <span class="liv-activity-src">${escapeHtml(i.source)}</span></span>
            ${i.undone ? `<span class="muted-label">undone</span>` : i.canUndo ? `<button type="button" class="secondary-btn liv-activity-undo">Undo</button>` : ""}
          </div>`).join("")}`).join("") : `<p class="muted-label">Nothing yet.</p>`}`;
    box.querySelectorAll(".liv-activity-undo").forEach((btn) => btn.addEventListener("click", async () => {
      btn.disabled = true;
      const ok = await undo(btn.closest(".liv-activity-row").dataset.id);
      if (ok) draw(); else { btn.disabled = false; btn.textContent = "Couldn't undo"; }
    }));
  }
  draw();
}
