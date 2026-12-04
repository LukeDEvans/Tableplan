// taxes/pdf-text.js — the words in a PDF, read on the device (TAX_DESIGN.md §2 #9).
//
// Tax software's PDFs and most emailed W-2s / 1099s have a text layer: pdf.js reads
// it here, so nothing leaves the device until it's masked. A scanned PDF has no text;
// its pages are drawn to images for the phone's own text recognition (the caller's
// `recognize(blobs)`), and when that isn't available (a laptop) the caller says so.
//
// pdfText(bytes) → { text, pages, scanned }   (scanned: no text layer found)
// pdfPageImages(bytes, { maxPages }) → [Blob]  (JPEG per page, for recognition)
// linesFromItems(items) — pure: pdf.js text items → lines in reading order (tested)

let pdfjsPromise = null;
async function pdfjs() {
  pdfjsPromise ||= (async () => {
    const lib = await import("pdfjs-dist");
    const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  })().catch((e) => { pdfjsPromise = null; throw e; });
  return pdfjsPromise;
}

// Items on the same baseline (within 3pt) join left to right with a space; lines
// run top to bottom. Box labels and their amounts usually share a line, which is
// what the reader needs.
export function linesFromItems(items) {
  const rows = [];
  for (const it of items || []) {
    const s = String(it?.str ?? "").trim();
    if (!s) continue;
    const x = Number(it.transform?.[4]) || 0;
    const y = Number(it.transform?.[5]) || 0;
    let row = rows.find((r) => Math.abs(r.y - y) <= 3);
    if (!row) { row = { y, parts: [] }; rows.push(row); }
    row.parts.push({ x, s });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.s).join(" ")).join("\n");
}

export async function pdfText(bytes, { maxPages = 40 } = {}) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
  try {
    const out = [];
    const n = Math.min(doc.numPages, maxPages);
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      out.push(linesFromItems(content.items));
    }
    const text = out.join("\n\n");
    return { text, pages: doc.numPages, scanned: text.replace(/\s+/g, "").length < 40 };
  } finally {
    doc.destroy();
  }
}

export async function pdfPageImages(bytes, { maxPages = 6, scale = 2 } = {}) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
  try {
    const blobs = [];
    for (let i = 1; i <= Math.min(doc.numPages, maxPages); i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
      blobs.push(await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85)));
      canvas.width = canvas.height = 0;
    }
    return blobs.filter(Boolean);
  } finally {
    doc.destroy();
  }
}
