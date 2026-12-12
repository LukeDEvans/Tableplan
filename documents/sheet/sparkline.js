// SPARKLINE in a cell (SPREADSHEET_DESIGN.md §5 charts; ISSUES 2026-11-10). The
// function's value is empty; the grid draws the little chart from the formula's own
// range, read from the values the page already has (no extra worker round trip).
//
//   sparklineOf(text, { tabByName, valueAt, rowCount }) → { kind, values, opts } | null
//   drawSparkline(ctx, spark, { x, y, w, h, color, ink })
//
// Options (Sheets' names, case ignored): charttype line | bar | column | winloss,
// color / color1 / color2 / negcolor / highcolor / lowcolor / firstcolor / lastcolor,
// linewidth, max, min, ymax, ymin, rtl, empty ("zero" | "ignore").

import { parse } from "./engine/parser.js";

const CSS_COLORS = { red: "#d93025", green: "#188038", blue: "#1a73e8", orange: "#f9ab00", purple: "#9334e6", black: "#202124", gray: "#80868b", grey: "#80868b" };
const color = (v) => {
  const s = String(v ?? "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s) || /^#[0-9a-f]{3}$/.test(s)) return s;
  return CSS_COLORS[s] || null;
};
const MAX_POINTS = 1000;

export const isSparklineText = (t) => typeof t === "string" && /^=\s*SPARKLINE\s*\(/i.test(t);

export function sparklineOf(text, { tab, tabByName, valueAt, rowCount = () => 0, colCount = () => 0 }) {
  if (!isSparklineText(text)) return null;
  let tree;
  try { tree = parse(text); } catch { return null; }
  if (tree?.t !== "fn" || String(tree.name).toUpperCase() !== "SPARKLINE") return null;
  const [ref, optNode] = tree.args || [];
  if (ref?.t !== "ref") return null;
  const t = ref.sheet ? tabByName(ref.sheet) : tab;
  if (!t) return null;
  const r1 = ref.r1 ?? 0, c1 = ref.c1 ?? 0;
  const r2 = ref.r2 ?? rowCount(t) - 1, c2 = ref.c2 ?? colCount(t) - 1;
  const opts = {};
  if (optNode?.t === "arr") {
    for (const row of optNode.rows || []) {
      const k = row[0]?.t === "str" ? row[0].v.toLowerCase() : null;
      const v = row[1];
      if (k && v) opts[k] = v.t === "num" || v.t === "str" || v.t === "bool" ? v.v : null;
    }
  }
  const values = [];
  // one row or one column; a block is read row by row (as Sheets)
  for (let r = r1; r <= r2 && values.length < MAX_POINTS; r++) {
    for (let c = c1; c <= c2 && values.length < MAX_POINTS; c++) {
      const v = valueAt(t, r, c);
      values.push(typeof v === "number" && Number.isFinite(v) ? v : typeof v === "boolean" ? Number(v) : null);
    }
  }
  const kind = ["bar", "column", "winloss"].includes(String(opts.charttype || "").toLowerCase()) ? String(opts.charttype).toLowerCase() : "line";
  return { kind, values, opts };
}

export function drawSparkline(ctx, spark, { x, y, w, h, accent = "#1a73e8", ink = "#202124" }) {
  const o = spark.opts || {};
  const pad = 2;
  const X = x + pad, Y = y + pad, W = Math.max(0, w - pad * 2), H = Math.max(0, h - pad * 2);
  let vals = spark.values.map((v) => (v === null && String(o.empty || "").toLowerCase() === "zero" ? 0 : v));
  if (o.rtl === true || String(o.rtl).toLowerCase() === "true") vals = vals.reverse();
  const nums = vals.filter((v) => v !== null);
  if (!nums.length || W < 4 || H < 4) return;
  const c1 = color(o.color1 ?? o.color) || accent;
  const c2 = color(o.color2) || ink;
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();

  if (spark.kind === "bar") {
    // one bar of up to two values across the cell: the first value against max
    const max = Number(o.max) || nums.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    let at = X;
    nums.slice(0, 2).forEach((v, i) => {
      const bw = Math.max(0, Math.min(W, (Math.max(0, v) / max) * W));
      ctx.fillStyle = i === 0 ? c1 : c2;
      ctx.fillRect(at, Y + H * 0.2, Math.min(bw, X + W - at), H * 0.6);
      at += bw;
    });
    ctx.restore();
    return;
  }

  const n = vals.length;
  const step = W / Math.max(1, n);
  if (spark.kind === "column" || spark.kind === "winloss") {
    const win = spark.kind === "winloss";
    const lo = win ? -1 : Math.min(0, Number.isFinite(Number(o.ymin)) && o.ymin !== undefined ? Number(o.ymin) : Math.min(...nums));
    const hi = win ? 1 : Math.max(0, Number.isFinite(Number(o.ymax)) && o.ymax !== undefined ? Number(o.ymax) : Math.max(...nums));
    const span = hi - lo || 1;
    const zeroY = Y + H * (hi / span);
    const maxV = Math.max(...nums), minV = Math.min(...nums);
    vals.forEach((v0, i) => {
      if (v0 === null) return;
      const v = win ? Math.sign(v0) : v0;
      const top = Y + H * ((hi - Math.max(v, 0)) / span), bot = Y + H * ((hi - Math.min(v, 0)) / span);
      let fill = c1;
      if (v0 < 0) fill = color(o.negcolor) || (win ? c2 : c1);
      if (i === 0 && color(o.firstcolor)) fill = color(o.firstcolor);
      if (i === n - 1 && color(o.lastcolor)) fill = color(o.lastcolor);
      if (v0 === maxV && color(o.highcolor)) fill = color(o.highcolor);
      if (v0 === minV && color(o.lowcolor)) fill = color(o.lowcolor);
      ctx.fillStyle = fill;
      ctx.fillRect(X + i * step + step * 0.12, win ? (v0 >= 0 ? Y : zeroY) : top, Math.max(1, step * 0.76), win ? H / 2 : Math.max(1, bot - top));
    });
    ctx.restore();
    return;
  }

  // line
  const lo = Number.isFinite(Number(o.ymin)) && o.ymin !== undefined ? Number(o.ymin) : Math.min(...nums);
  const hi = Number.isFinite(Number(o.ymax)) && o.ymax !== undefined ? Number(o.ymax) : Math.max(...nums);
  const span = hi - lo || 1;
  const px = (i) => X + (n === 1 ? W / 2 : (i / (n - 1)) * W);
  const py = (v) => Y + H - ((v - lo) / span) * H;
  ctx.strokeStyle = c1;
  ctx.lineWidth = Math.max(0.5, Math.min(6, Number(o.linewidth) || 1.5));
  ctx.lineJoin = "round";
  ctx.beginPath();
  let pen = false;
  vals.forEach((v, i) => { if (v === null) { pen = false; return; } if (!pen) { ctx.moveTo(px(i), py(v)); pen = true; } else ctx.lineTo(px(i), py(v)); });
  ctx.stroke();
  ctx.restore();
}
