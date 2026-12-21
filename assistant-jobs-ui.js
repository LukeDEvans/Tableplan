// assistant-jobs-ui.js — Settings › Assistant › Jobs (AI_ASSISTANT_DESIGN.md #28):
// the person's standing jobs, to pause, edit or delete. Jobs are set up by asking
// Liv; this screen manages them. Loaded on demand with the settings screen.
//
// renderJobsSection(host, { load, save, remove, escapeHtml, infoHeading })
//   load()              → the person's assistant_jobs rows
//   save(id, patch)     → PATCH their own row (RLS); patch includes next_run_at
//   remove(id)          → DELETE their own row

import { DAY_KEYS, JOB_LIMITS, JOB_STATUS_WORDS, normalizeJob, nextRunAt, scheduleText } from "./assistant-jobs.js";

const DAY_SHORT = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function whenText(iso, tz) {
  const ms = Date.parse(iso || "");
  if (!ms) return "";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
  } catch { return new Date(ms).toLocaleString(); }
}

// The patch for an edit or a pause/resume; next_run_at worked out here (the server
// works it out again after every run).
export function jobPatch(job, changes = {}, nowMs = Date.now()) {
  const watching = job.schedule?.watch === "calendar";
  const merged = watching
    ? { title: changes.title ?? job.title, instruction: changes.instruction ?? job.instruction, schedule: job.schedule, tz: job.tz }
    : { title: changes.title ?? job.title, instruction: changes.instruction ?? job.instruction, days: changes.days ?? job.schedule?.days, time: changes.time ?? job.schedule?.time, checkin: job.schedule?.checkin, tz: job.tz };
  const { job: clean, error } = normalizeJob(merged);
  if (error) return { error };
  const paused = typeof changes.paused === "boolean" ? changes.paused : Boolean(job.paused);
  // A watching job looks again soon after it's resumed.
  const next = paused ? null : watching ? (job.paused ? nowMs : Date.parse(job.next_run_at || "") || nowMs) : nextRunAt(clean.schedule, clean.tz, nowMs);
  return { patch: { title: clean.title, instruction: clean.instruction, schedule: clean.schedule, paused, next_run_at: next ? new Date(next).toISOString() : null, updated_at: new Date(nowMs).toISOString() } };
}

export function renderJobsSection(host, { load, save, remove, escapeHtml, infoHeading }) {
  if (!host) return;
  const box = document.createElement("div");
  box.className = "ai-settings-section liv-jobs-section";
  host.appendChild(box);
  const heading = () => infoHeading({ tag: "h4", title: "Jobs", id: "livJobsInfo", text: `Things Liv does on a schedule, set up by asking her (e.g. "Fridays at noon, build the shop list from next week's meal plan"). They run on Liv's server while you're away; anything that needs your OK waits in your chat. A job's instructions are kept on the server so it can run; what it finds comes back to your chat sealed to your own key. Up to ${JOB_LIMITS.perPerson}. Their cost counts toward your share.` });
  let jobs = [];
  let editing = null;

  function row(j) {
    const status = j.last_status ? `${JOB_STATUS_WORDS[j.last_status] || j.last_status}${j.last_run_at ? ` · ${whenText(j.last_run_at, j.tz)}` : ""}` : "Hasn't run yet";
    const next = j.paused ? "Paused" : j.schedule?.watch === "calendar" ? "Watching" : j.next_run_at ? `Next: ${whenText(j.next_run_at, j.tz)}` : "Not scheduled";
    if (editing === j.id) {
      return `<div class="liv-job-row is-editing" data-id="${escapeHtml(j.id)}">
        <label class="liv-job-field">Name <input type="text" class="liv-job-title" maxlength="${JOB_LIMITS.title}" value="${escapeHtml(j.title)}"></label>
        <label class="liv-job-field">What to do <textarea class="liv-job-instruction" rows="3" maxlength="${JOB_LIMITS.instruction}">${escapeHtml(j.instruction)}</textarea></label>
        ${j.schedule?.watch === "calendar" ? `<p class="muted-label">${escapeHtml(scheduleText(j.schedule))} — checked every 2 hours.</p>` : `<div class="liv-job-days" role="group" aria-label="Days">${DAY_KEYS.map((k, i) => `<button type="button" class="liv-job-day${(j.schedule?.days || []).includes(i) ? " is-on" : ""}" data-day="${i}" aria-pressed="${(j.schedule?.days || []).includes(i)}" aria-label="${DAY_LONG[i]}">${DAY_SHORT[i]}</button>`).join("")}</div>
        <label class="liv-job-field liv-job-time-field">Time <input type="time" class="liv-job-time" value="${escapeHtml(j.schedule?.time || "12:00")}"></label>`}
        <p class="liv-job-error muted-label" hidden></p>
        <div class="liv-job-actions"><button type="button" class="primary-btn liv-job-save">Save</button><button type="button" class="secondary-btn liv-job-cancel">Cancel</button></div>
      </div>`;
    }
    return `<div class="liv-job-row${j.paused ? " is-paused" : ""}" data-id="${escapeHtml(j.id)}">
      <div class="liv-job-main">
        <strong class="liv-job-name">${escapeHtml(j.title)}</strong>
        <span class="liv-job-when">${escapeHtml(scheduleText(j.schedule))} · ${escapeHtml(next)}</span>
        <span class="liv-job-what">${escapeHtml(String(j.instruction).slice(0, 200))}</span>
        <span class="muted-label">${escapeHtml(status)}</span>
      </div>
      <div class="liv-job-actions">
        <button type="button" class="secondary-btn liv-job-pause">${j.paused ? "Resume" : "Pause"}</button>
        <button type="button" class="secondary-btn liv-job-edit">Edit</button>
        <button type="button" class="secondary-btn liv-job-delete">Delete</button>
      </div>
    </div>`;
  }

  function paint() {
    box.innerHTML = `${heading()}${jobs.length ? jobs.map(row).join("") : `<p class="muted-label">No jobs yet. Ask Liv to set one up.</p>`}`;
  }

  async function draw() {
    box.innerHTML = `${heading()}<p class="muted-label">Loading…</p>`;
    try { jobs = (await load()) || []; } catch { jobs = []; }
    paint();
  }

  box.addEventListener("click", async (e) => {
    const rowEl = e.target.closest(".liv-job-row");
    const job = rowEl && jobs.find((j) => j.id === rowEl.dataset.id);
    if (!job) return;
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.classList.contains("liv-job-day")) {
      btn.classList.toggle("is-on");
      btn.setAttribute("aria-pressed", String(btn.classList.contains("is-on")));
      return;
    }
    if (btn.classList.contains("liv-job-edit")) { editing = job.id; paint(); return; }
    if (btn.classList.contains("liv-job-cancel")) { editing = null; paint(); return; }
    if (btn.classList.contains("liv-job-delete")) {
      if (btn.dataset.armed !== "1") { btn.dataset.armed = "1"; btn.textContent = "Delete?"; return; }
      btn.disabled = true;
      if (await remove(job.id)) { jobs = jobs.filter((j) => j.id !== job.id); paint(); } else { btn.disabled = false; btn.textContent = "Couldn't delete"; }
      return;
    }
    let changes = null;
    if (btn.classList.contains("liv-job-pause")) changes = { paused: !job.paused };
    if (btn.classList.contains("liv-job-save")) {
      changes = {
        title: rowEl.querySelector(".liv-job-title").value,
        instruction: rowEl.querySelector(".liv-job-instruction").value,
        ...(job.schedule?.watch === "calendar" ? {} : {
          days: [...rowEl.querySelectorAll(".liv-job-day.is-on")].map((b) => Number(b.dataset.day)),
          time: rowEl.querySelector(".liv-job-time").value,
        }),
      };
    }
    if (!changes) return;
    const { patch, error } = jobPatch(job, changes);
    if (error) {
      const err = rowEl.querySelector(".liv-job-error");
      if (err) { err.hidden = false; err.textContent = error; }
      return;
    }
    btn.disabled = true;
    if (await save(job.id, patch)) {
      Object.assign(job, patch);
      editing = null;
      paint();
    } else {
      btn.disabled = false;
      btn.textContent = "Couldn't save";
    }
  });

  draw();
}
