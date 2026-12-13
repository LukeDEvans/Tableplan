// assistant-doc-picker.js — Chat with Liv: attach a file kept in Document (decision #25:
// Liv Photos and Documents as attachment sources; ISSUES P3 2026-12-06).
//
// A sheet over the chat lists the everyday files on the Document pages this person
// can open (Household, Personal, Business), newest first, with a search box. Only
// files Liv can read are listed (attachmentKind: photos, PDF, Word, Excel,
// PowerPoint, CSV, text). Never the Safe: this reads doc_pfiles through the everyday
// library only. Picking one fetches its bytes and hands a File to the chat, which
// reads it on the device like any other attachment.
//
// deps: openSheet({ title, className }) → { body, close }, pages: [{ scope, label }],
//       library() → everyday library (documents/everyday.js), attachmentKind(name, mime),
//       esc(text), onPick(File), toast(text)

const LIST_MAX = 60;

export const pickable = (files, attachmentKind) => (files || [])
  .filter((f) => f && f.kind === "file" && attachmentKind(f.name || "", f.mime || ""));

// The name a picked file gets: its own, with an extension the readers recognise when
// the stored name has none (a scan saved as "Lease" with mime application/pdf).
const EXT = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "text/plain": "txt", "text/csv": "csv" };
export function fileNameFor(name, mime) {
  const n = String(name || "Document").trim() || "Document";
  if (/\.[A-Za-z0-9]{2,5}$/.test(n)) return n;
  const ext = EXT[String(mime || "").toLowerCase()];
  return ext ? `${n}.${ext}` : n;
}

export function filterFiles(files, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return files;
  return files.filter((f) => String(f.name || "").toLowerCase().includes(q) || (f.tags || []).some((t) => String(t).toLowerCase().includes(q)));
}

export async function openDocumentPicker(deps) {
  const { openSheet, pages, library, attachmentKind, esc, onPick, toast } = deps;
  if (!pages?.length) { toast("Document isn't available here."); return; }
  const sheet = openSheet({ title: "Attach from Document", className: "chat-doc-picker" });
  let scope = pages[0].scope;
  let files = [];
  let lib = null;
  sheet.body.innerHTML = `
    ${pages.length > 1 ? `<div class="chat-doc-pages" role="tablist">${pages.map((p, i) => `<button type="button" role="tab" class="chat-doc-page${i ? "" : " is-active"}" data-doc-scope="${esc(p.scope)}" aria-selected="${i ? "false" : "true"}">${esc(p.label)}</button>`).join("")}</div>` : ""}
    <input type="search" class="chat-doc-search" placeholder="Search Document" aria-label="Search Document" autocomplete="off">
    <p class="chat-doc-status" aria-live="polite">Loading…</p>
    <ul class="chat-doc-list"></ul>`;
  const listEl = sheet.body.querySelector(".chat-doc-list");
  const status = sheet.body.querySelector(".chat-doc-status");
  const search = sheet.body.querySelector(".chat-doc-search");

  const when = (f) => {
    const d = f.documentDate ? new Date(...f.documentDate.split("-").map((x, i) => Number(x) - (i === 1 ? 1 : 0))) : f.createdAt ? new Date(f.createdAt) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
  };
  function draw() {
    const shown = filterFiles(files, search.value).slice(0, LIST_MAX);
    status.textContent = files.length ? (shown.length ? "" : "Nothing matches.") : "No files Liv can read here yet.";
    status.hidden = !status.textContent;
    listEl.innerHTML = shown.map((f) => `<li><button type="button" class="chat-doc-item" data-doc-id="${esc(f.id)}">
      <span class="chat-doc-name">${esc(f.name || "Document")}</span>
      <span class="chat-doc-meta">${esc([when(f), f.pages > 1 ? `${f.pages} pages` : ""].filter(Boolean).join(" · "))}</span></button></li>`).join("");
  }
  async function load() {
    status.hidden = false; status.textContent = "Loading…"; listEl.innerHTML = "";
    const want = scope;
    try {
      lib ||= await library();
      const all = await lib.files(want);
      if (want !== scope) return;
      files = pickable(all, attachmentKind);
      draw();
    } catch (e) {
      if (want === scope) status.textContent = `Couldn't load Document: ${e?.message || "error"}`;
    }
  }

  sheet.body.addEventListener("click", async (e) => {
    const tab = e.target.closest("[data-doc-scope]");
    if (tab) {
      scope = tab.dataset.docScope;
      for (const b of sheet.body.querySelectorAll("[data-doc-scope]")) { const on = b === tab; b.classList.toggle("is-active", on); b.setAttribute("aria-selected", String(on)); }
      load();
      return;
    }
    const item = e.target.closest("[data-doc-id]");
    if (!item) return;
    item.disabled = true;
    try {
      const { bytes, name, mime } = await lib.open(scope, item.dataset.docId);
      const type = mime && mime !== "application/octet-stream" ? mime : "";
      onPick(new File([bytes], fileNameFor(name, mime), type ? { type } : {}));
      sheet.close();
    } catch (err) {
      item.disabled = false;
      toast(err?.message || "Couldn't open that file.");
    }
  });
  search.addEventListener("input", draw);
  await load();
}
