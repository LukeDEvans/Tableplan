// taxes/mask.js — PURE: identifiers out before any AI call (TAX_DESIGN.md §2 #9).
//
// The owner, 2026-12-04: the AI sees every tax document and amount, but SSNs / ITINs and
// bank account and routing numbers are swapped for placeholders ("SSN-1",
// "ACCOUNT-2") before text reaches a model, and only Liv puts the real values back
// (into the filled PDFs, on Liv's side). The map never leaves the device/server that
// made it and is never logged.
//
// maskText(text, map?) → { text, map }   map: { "SSN-1": "123-45-6789", … } (reused
//   across calls so the same number keeps the same placeholder in one return)
// unmaskText(text, map) → text            placeholders back to the real values
// hasUnmasked(text) → bool                a last check before anything is sent

const PATTERNS = [
  // SSN / ITIN: 123-45-6789, 123 45 6789. ITINs start with 9. Not 000/666/9xx-for-SSN
  // rules: anything shaped like one is masked (a false positive costs nothing).
  { kind: "SSN", re: /\b(\d{3})[- ](\d{2})[- ](\d{4})\b/g },
  // Nine digits labelled as an SSN/TIN ("SSN: 123456789", "recipient's TIN 123456789").
  { kind: "SSN", re: /\b((?:ssn|social security(?: number)?|itin|tin|taxpayer identification number)[^0-9\n]{0,24})(\d{9})\b/gi, group: 2 },
  // Routing numbers (labelled) and account numbers (labelled; 4–17 digits, with dashes).
  { kind: "ROUTING", re: /\b((?:routing|aba|rtn)(?: number| no\.?| #)?[^0-9\n]{0,12})(\d{9})\b/gi, group: 2 },
  { kind: "ACCOUNT", re: /\b((?:account|acct)(?: number| no\.?| #)?[^0-9\n]{0,12})((?:\d[ -]?){4,17}\d)\b/gi, group: 2 },
];

// An SSN partly shown ("XXX-XX-6789", "***-**-6789") is already masked; leave it.
const ALREADY = /^[x*]/i;

export function maskText(text, map = {}) {
  let out = String(text ?? "");
  const next = { ...map };
  const reverse = new Map(Object.entries(next).map(([k, v]) => [canon(v), k]));
  const count = (kind) => Object.keys(next).filter((k) => k.startsWith(`${kind}-`)).length;
  const placeholder = (kind, value) => {
    const c = canon(value);
    if (reverse.has(c)) return reverse.get(c);
    const k = `${kind}-${count(kind) + 1}`;
    next[k] = value;
    reverse.set(c, k);
    return k;
  };
  for (const p of PATTERNS) {
    out = out.replace(p.re, (...m) => {
      const whole = m[0];
      if (p.group) {
        const value = m[p.group];
        if (ALREADY.test(value)) return whole;
        return m[1] + placeholder(p.kind, value);
      }
      return placeholder(p.kind, whole);
    });
  }
  return { text: out, map: next };
}

// Digits only, so "123-45-6789" and "123 45 6789" share a placeholder.
function canon(v) { return String(v).replace(/\D/g, ""); }

export function unmaskText(text, map = {}) {
  return String(text ?? "").replace(/\b(SSN|ROUTING|ACCOUNT)-(\d{1,3})\b/g, (m) => (Object.prototype.hasOwnProperty.call(map, m) ? map[m] : m));
}

// Mask every string inside an object (a fact set, a form's fields) the same way.
export function maskDeep(value, map = {}) {
  let m = map;
  const walk = (v) => {
    if (typeof v === "string") { const r = maskText(v, m); m = r.map; return r.text; }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const out = walk(value);
  return { value: out, map: m };
}

// True when something that looks like an SSN is still in the text (a guard right
// before a model call: refuse to send rather than leak).
export function hasUnmasked(text) {
  return /\b\d{3}[- ]\d{2}[- ]\d{4}\b/.test(String(text ?? ""));
}
