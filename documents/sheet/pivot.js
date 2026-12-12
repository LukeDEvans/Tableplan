// Pivot tables (SPREADSHEET_DESIGN.md §5). Pure: a table with a header row and a
// pivot's settings in, the pivot's cells out. It runs inside the calculation engine as
// the hidden function PIVOT.TABLE (engine/functions/pivot.js), so a pivot recalculates
// with its source, spills from its corner cell, and shows #REF! when something is in
// the way — like any array formula.
//
// settings: {
//   rows:    [{ f, order?: "asc"|"desc", sortBy?: valueIndex, totals?: bool, group?: "year"|"quarter"|"month" }],
//   cols:    [{ f, order?, totals?, group? }],
//   values:  [{ f, fn: "SUM"|"COUNTA"|…, show?: "default"|"row"|"col"|"total", name?, calc?: "'Sales' - 'Cost'" }],
//   filters: [{ f, hide: [text…] }]
// }  where f is a field: the column's number in the source (0 = its first column).

import { isErr } from "./engine/values.js";

export const SUMMARIZE = ["SUM", "COUNTA", "COUNT", "COUNTUNIQUE", "AVERAGE", "MAX", "MIN", "MEDIAN", "PRODUCT", "STDEV", "STDEVP", "VAR", "VARP"];
export const SHOW_AS = [["default", "Default"], ["row", "% of row"], ["col", "% of column"], ["total", "% of grand total"]];

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const blank = (v) => v === null || v === undefined || v === "";
// how a value is named in a pivot (and in a filter's value list)
export const keyText = (v) => (blank(v) ? "" : isErr(v) ? v.code : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v));
// grouping folds case, as Sheets does
const groupKey = (v) => (typeof v === "string" ? `s:${v.toLowerCase()}` : isNum(v) ? `n:${v}` : `o:${keyText(v)}`);

function aggregate(fn, vals) {
  const nums = vals.filter(isNum);
  const n = nums.length;
  const mean = () => nums.reduce((a, b) => a + b, 0) / n;
  const ss = () => { const m = mean(); return nums.reduce((a, b) => a + (b - m) ** 2, 0); };
  switch (fn) {
    case "SUM": return n ? nums.reduce((a, b) => a + b, 0) : 0;
    case "COUNTA": return vals.filter((v) => !blank(v)).length;
    case "COUNT": return n;
    case "COUNTUNIQUE": return new Set(vals.filter((v) => !blank(v)).map(groupKey)).size;
    case "AVERAGE": return n ? mean() : null;
    case "MAX": return n ? nums.reduce((a, b) => (b > a ? b : a), -Infinity) : 0;
    case "MIN": return n ? nums.reduce((a, b) => (b < a ? b : a), Infinity) : 0;
    case "MEDIAN": { if (!n) return null; const s = [...nums].sort((a, b) => a - b); return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; }
    case "PRODUCT": return n ? nums.reduce((a, b) => a * b, 1) : 0;
    case "STDEV": return n > 1 ? Math.sqrt(ss() / (n - 1)) : null;
    case "STDEVP": return n ? Math.sqrt(ss() / n) : null;
    case "VAR": return n > 1 ? ss() / (n - 1) : null;
    case "VARP": return n ? ss() / n : null;
    default: return null;
  }
}

const fnLabel = (fn) => fn;
export const valueLabel = (v, headers) => v.name || (v.calc ? `${fnLabel(v.fn || "SUM")} of ${String(v.calc).slice(0, 60)}` : `${fnLabel(v.fn || "SUM")} of ${headers[v.f] ?? `Column ${v.f + 1}`}`);

// Grouping a date field (a date serial, as the sheet stores dates) by year, quarter or
// month, as Sheets' "Create pivot date group". Labels sort in time order as text too.
export const DATE_GROUPS = [["", "Each value"], ["year", "Year"], ["quarter", "Year-Quarter"], ["month", "Year-Month"]];
export function dateGroup(v, how) {
  if (!how || !isNum(v)) return v;
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  if (how === "year") return y;
  if (how === "quarter") return `${y}-Q${Math.floor(m / 3) + 1}`;
  if (how === "month") return `${y}-${String(m + 1).padStart(2, "0")}`;
  return v;
}

// A calculated field: arithmetic (+ − × ÷, brackets, numbers) over the source's
// columns by header name — 'Quoted name' or a bare one-word name, case ignored —
// worked out on each source row, then summarized like any value. Pure; no eval.
export function compileCalc(text, headers) {
  const src = String(text || "").replace(/^=/, "");
  const toks = [];
  for (let i = 0; i < src.length;) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) { const m = /^[0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?/.exec(src.slice(i)); if (!m) throw new SyntaxError("Bad number"); toks.push({ n: Number(m[0]) }); i += m[0].length; continue; }
    if ("+-*/()".includes(ch)) { toks.push({ op: ch }); i++; continue; }
    if (ch === "'") { let j = i + 1, name = ""; while (j < src.length) { if (src[j] === "'" && src[j + 1] === "'") { name += "'"; j += 2; continue; } if (src[j] === "'") break; name += src[j++]; } if (src[j] !== "'") throw new SyntaxError("Missing closing quote"); toks.push({ name }); i = j + 1; continue; }
    const m = /^[A-Za-z_][\w]*/.exec(src.slice(i));
    if (m) { toks.push({ name: m[0] }); i += m[0].length; continue; }
    throw new SyntaxError(`Unexpected "${ch}"`);
  }
  const lower = headers.map((h) => String(h).toLowerCase());
  let k = 0;
  const peek = () => toks[k];
  const expr = () => { let a = term(); while (peek()?.op === "+" || peek()?.op === "-") { const op = toks[k++].op, b = term(), x = a; a = op === "+" ? (row) => add(x(row), b(row)) : (row) => add(x(row), neg(b(row))); } return a; };
  const term = () => { let a = unary(); while (peek()?.op === "*" || peek()?.op === "/") { const op = toks[k++].op, b = unary(), x = a; a = op === "*" ? (row) => mul(x(row), b(row)) : (row) => div(x(row), b(row)); } return a; };
  const unary = () => { if (peek()?.op === "-") { k++; const a = unary(); return (row) => neg(a(row)); } if (peek()?.op === "+") { k++; return unary(); } return atom(); };
  const atom = () => {
    const t = toks[k++];
    if (!t) throw new SyntaxError("The formula ends too soon");
    if (t.n !== undefined) return () => t.n;
    if (t.op === "(") { const a = expr(); if (toks[k++]?.op !== ")") throw new SyntaxError("Missing )"); return a; }
    if (t.name !== undefined) { const f = lower.indexOf(t.name.toLowerCase()); if (f < 0) throw new SyntaxError(`No column named "${t.name}"`); return (row) => row[f]; }
    throw new SyntaxError("Unexpected symbol");
  };
  const fn = expr();
  if (k !== toks.length) throw new SyntaxError("Unexpected symbol");
  return fn;
}
const numOf = (v) => (isNum(v) ? v : blank(v) ? 0 : null);
const add = (a, b) => { const x = numOf(a), y = numOf(b); return x === null || y === null ? null : x + y; };
const mul = (a, b) => { const x = numOf(a), y = numOf(b); return x === null || y === null ? null : x * y; };
const div = (a, b) => { const x = numOf(a), y = numOf(b); return x === null || y === null || y === 0 ? null : x / y; };
const neg = (a) => { const x = numOf(a); return x === null ? null : -x; };

function compareKeys(a, b) {
  if (blank(a) !== blank(b)) return blank(a) ? 1 : -1; // blanks last
  if (isNum(a) && isNum(b)) return a - b;
  if (isNum(a) !== isNum(b)) return isNum(a) ? -1 : 1;
  return keyText(a).localeCompare(keyText(b), undefined, { numeric: true, sensitivity: "base" });
}

// table: rows of values, the first being headers. → rows of output values (null = empty).
export function computePivot(table, settings) {
  const headers = (table[0] || []).map((h) => keyText(h));
  const width = headers.length;
  const S = { rows: [], cols: [], values: [], filters: [], ...settings };
  const bad = [...S.rows, ...S.cols, ...S.values, ...S.filters].find((x) => !(Number.isInteger(x?.f) && x.f >= 0 && x.f < width));
  if (bad) throw new RangeError("A pivot field is outside the source range.");
  // filters drop rows first
  let data = table.slice(1).filter((row) => row.some((v) => !blank(v)));
  for (const flt of S.filters) {
    const hide = new Set((flt.hide || []).map(String));
    if (hide.size) data = data.filter((row) => !hide.has(keyText(row[flt.f])));
  }
  const values = S.values.length ? S.values : [];
  const k = values.length;

  // group keys along rows and columns (a path of values per level)
  const level = (fields) => {
    const tree = new Map(); // key → { value, kids: Map, rows: [] }
    for (const row of data) {
      let node = { kids: tree };
      for (const fd of fields) {
        const v = dateGroup(row[fd.f], fd.group), gk = groupKey(v);
        if (!node.kids.has(gk)) node.kids.set(gk, { value: blank(v) ? null : v, kids: new Map(), rows: [] });
        node = node.kids.get(gk);
        node.rows.push(row);
      }
    }
    return tree;
  };
  const rowTree = level(S.rows), colTree = level(S.cols);

  // calculated fields, compiled once (a bad one gives #VALUE!-free blanks and a note)
  const calcs = values.map((v) => { if (!v.calc) return null; try { return compileCalc(v.calc, headers); } catch (e) { throw new SyntaxError(`Calculated field: ${e.message}`); } });
  // the totals each group is sorted by (by a value's grand total, or by its key)
  const cellValue = (rows, vi) => aggregate(values[vi].fn || "SUM", rows.map((r) => (calcs[vi] ? calcs[vi](r) : r[values[vi].f])));
  const sortKids = (map, fd) => {
    const list = [...map.values()];
    const dir = fd.order === "desc" ? -1 : 1;
    if (Number.isInteger(fd.sortBy) && values[fd.sortBy]) list.sort((a, b) => dir * ((cellValue(a.rows, fd.sortBy) ?? -Infinity) - (cellValue(b.rows, fd.sortBy) ?? -Infinity)));
    else list.sort((a, b) => dir * compareKeys(a.value, b.value));
    return list;
  };

  // flatten the row tree into output lines: { path, rows, kind: "item"|"subtotal" }
  const rowLines = [];
  const walkRows = (map, depth, path) => {
    for (const node of sortKids(map, S.rows[depth])) {
      const p = [...path, node.value];
      if (depth === S.rows.length - 1) rowLines.push({ path: p, rows: node.rows, kind: "item" });
      else {
        walkRows(node.kids, depth + 1, p);
        if (S.rows[depth].totals !== false) rowLines.push({ path: p, rows: node.rows, kind: "subtotal", depth });
      }
    }
  };
  if (S.rows.length) walkRows(rowTree, 0, []);
  const rowGrand = !S.rows.length || S.rows[0].totals !== false;

  const colCombos = [];
  const walkCols = (map, depth, path) => {
    for (const node of sortKids(map, S.cols[depth])) {
      const p = [...path, node.value];
      if (depth === S.cols.length - 1) colCombos.push({ path: p, rows: node.rows });
      else walkCols(node.kids, depth + 1, p);
    }
  };
  if (S.cols.length) walkCols(colTree, 0, []);
  const colGrand = S.cols.length > 0 && S.cols[0].totals !== false;

  // a set of rows → in which column combo (for the body)
  const inCombo = (row, combo) => S.cols.every((fd, i) => groupKey(dateGroup(row[fd.f], fd.group)) === groupKey(combo.path[i]));
  const columns = []; // { combo|null (grand), vi }
  for (const combo of colCombos) for (let vi = 0; vi < k; vi++) columns.push({ combo, vi });
  if (colGrand || !S.cols.length) for (let vi = 0; vi < k; vi++) columns.push({ combo: null, vi });

  const nRowFields = Math.max(1, S.rows.length);
  const out = [];
  // header rows: one per column grouping (its keys over their columns), then one naming
  // the row groupings and the values; with one value, its name sits in the corner
  const valueNames = values.map((v) => valueLabel(v, headers));
  for (let j = 0; j < S.cols.length; j++) {
    const line = Array(nRowFields).fill(null);
    if (j === 0 && k === 1) line[0] = valueNames[0];
    let prev = null;
    for (const col of columns) {
      if (col.combo === null) { line.push(j === 0 && col.vi === 0 ? "Grand Total" : null); continue; }
      const key = col.combo.path.slice(0, j + 1).map(groupKey).join("\u0001");
      line.push(col.vi === 0 && key !== prev ? col.combo.path[j] : null);
      if (col.vi === 0) prev = key;
    }
    out.push(line);
  }
  const nameLine = S.rows.map((fd) => headers[fd.f] ?? null);
  while (nameLine.length < nRowFields) nameLine.push(null);
  for (const col of columns) nameLine.push(k > 1 || !S.cols.length ? valueNames[col.vi] ?? null : null);
  out.push(nameLine);
  if (!k) return out.length ? out : [[null]];

  // grand totals per value (for "% of grand total")
  const grandRows = data;
  const rowTotal = (rows, vi) => cellValue(rows, vi);
  const showAs = (v, vi, rows, combo) => {
    const mode = values[vi].show || "default";
    if (mode === "default" || !isNum(v)) return v;
    let base;
    if (mode === "total") base = cellValue(grandRows, vi);
    else if (mode === "row") base = rowTotal(rows, vi);
    else base = cellValue(combo ? grandRows.filter((r) => inCombo(r, combo)) : grandRows, vi);
    return isNum(base) && base !== 0 ? v / base : null;
  };
  const lineCells = (rows) => columns.map(({ combo, vi }) => {
    const sub = combo ? rows.filter((r) => inCombo(r, combo)) : rows;
    const v = sub.length || values[vi].fn === "SUM" || values[vi].fn === "COUNTA" || values[vi].fn === "COUNT" ? cellValue(sub, vi) : null;
    return showAs(sub.length ? v : null, vi, rows, combo);
  });

  // body
  let prevPath = [];
  for (const L of rowLines) {
    const line = Array(nRowFields).fill(null);
    if (L.kind === "subtotal") line[L.depth] = `${keyText(L.path[L.depth])} Total`;
    else L.path.forEach((v, i) => { if (i >= prevPath.length || groupKey(prevPath[i]) !== groupKey(v) || L.path.slice(0, i).some((x, j) => groupKey(x) !== groupKey(prevPath[j]))) line[i] = v; });
    if (L.kind === "item") prevPath = L.path;
    out.push([...line, ...lineCells(L.rows)]);
  }
  if (rowGrand) {
    const line = Array(nRowFields).fill(null);
    line[0] = "Grand Total";
    out.push([...line, ...lineCells(data)]);
  }
  // pad to a rectangle
  const w = out.reduce((m, r) => Math.max(m, r.length), 0);
  return out.map((r) => [...r, ...Array(w - r.length).fill(null)]);
}
