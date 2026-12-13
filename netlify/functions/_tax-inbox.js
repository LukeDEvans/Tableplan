// _tax-inbox.js — tax forms that arrive by email (TAX_DESIGN.md §2 #4).
//
// The inbox sweep notes each new email whose attachment is a tax form (W-2, 1099,
// 1098, …) in the service-only row taxinbox_<userId>, from the subject, sender and
// the attachment's file name alone: no AI call, no attachment download here. The app
// then files those attachments into Household › Document › Taxes <year> the next time
// it opens (the Document storage needs the signed-in person, as with the receipts
// outbox) and drops them from the row. Gated by mailAiSettings.taxDocuments (default
// on: only an explicit false turns it off).
//
// Row shape: { items: [{ id, messageId, attachmentId, filename, mimeType, size,
//   form, year, issuer, subject, from, at }] } — newest first, at most MAX_ITEMS.

const { updateRawRow, SUPABASE_URL, serviceHeaders } = require("./_state-sections.js");

const MAX_ITEMS = 60;
const MAX_BYTES = 25 * 1024 * 1024;
const KEEP_MIME = /^(application\/pdf|image\/(jpeg|png|heic|heif|webp)|application\/octet-stream)$/i;

let _forms = null;
async function forms() {
  if (!_forms) _forms = await import("../../taxes/tax-forms.js");
  return _forms;
}

const rowId = (userId) => `taxinbox_${userId}`;
const taxDocumentsEnabled = (mailAi) => mailAi?.taxDocuments !== false;

// Every attachment part of a Gmail message payload: { filename, attachmentId, mimeType, size }.
function attachmentParts(payload, out = []) {
  if (!payload) return out;
  if (payload.filename && payload.body?.attachmentId) {
    out.push({ filename: String(payload.filename), attachmentId: payload.body.attachmentId, mimeType: payload.mimeType || "", size: Number(payload.body.size) || 0 });
  }
  for (const p of payload.parts || []) attachmentParts(p, out);
  return out;
}

// The tax-form attachments of one message → items for the row (may be []).
async function taxItemsForMessage({ messageId, payload, subject = "", from = "", date = "" }, { now = new Date() } = {}) {
  const { recognizeTaxForm, isFiledReturn } = await forms();
  const at = date && !Number.isNaN(Date.parse(date)) ? new Date(date) : now;
  const items = [];
  for (const a of attachmentParts(payload)) {
    if (!KEEP_MIME.test(a.mimeType) && !/\.(pdf|jpe?g|png|heic)$/i.test(a.filename)) continue;
    if (a.size > MAX_BYTES) continue;
    const found = recognizeTaxForm({ subject, from, filename: a.filename }, { now: at });
    if (!found || isFiledReturn(found)) continue;
    items.push({
      id: `${messageId}:${a.attachmentId}`.slice(0, 200), messageId, attachmentId: a.attachmentId,
      filename: a.filename.slice(0, 200), mimeType: a.mimeType, size: a.size,
      form: found.form, year: found.year, issuer: found.issuer, subject: String(subject).slice(0, 200),
      from: String(from).slice(0, 200), at: at.toISOString(),
    });
  }
  return items;
}

async function addTaxItems(serviceKey, userId, items) {
  if (!items.length) return;
  await updateRawRow(serviceKey, rowId(userId), (s) => {
    const existing = Array.isArray(s?.items) ? s.items : [];
    const seen = new Set(existing.map((x) => x.id));
    return { items: [...items.filter((x) => !seen.has(x.id)), ...existing].slice(0, MAX_ITEMS) };
  });
}

async function listTaxItems(serviceKey, userId) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/tableplan_states?id=eq.${encodeURIComponent(rowId(userId))}&select=state`, { headers: serviceHeaders(serviceKey) });
  if (!r.ok) return [];
  const rows = await r.json();
  return Array.isArray(rows[0]?.state?.items) ? rows[0].state.items : [];
}

// Filed (or dismissed) items leave the row.
async function removeTaxItems(serviceKey, userId, ids) {
  const drop = new Set((ids || []).map(String));
  if (!drop.size) return listTaxItems(serviceKey, userId);
  let left = [];
  await updateRawRow(serviceKey, rowId(userId), (s) => {
    left = (Array.isArray(s?.items) ? s.items : []).filter((x) => !drop.has(x.id));
    return { items: left };
  });
  return left;
}

module.exports = { attachmentParts, taxItemsForMessage, addTaxItems, listTaxItems, removeTaxItems, taxDocumentsEnabled, MAX_ITEMS };
