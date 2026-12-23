// AGENT MAPS. Each domain agent in .claude/agents/ opens with a short
// "## Where to look" section — a code map, so a session working on a page goes
// straight to the right functions instead of grepping the ~55k-line app.js blind
// (owner, 2026-12-15). This guard keeps the maps true as the code moves:
//
//   1. every domain agent has "## Where to look" within its first 40 lines, and the
//      section is at most 20 lines long;
//   2. every backticked identifier in it (`renderNewsPage`, `createNewsModule()`) is
//      defined somewhere in the repo's code — a function, class, const/let/var,
//      destructured name or method (JS/MJS/TS), a Swift func/type, or a SQL table,
//      view or function. Files (`news-ui.js`), routes (`#news`), areas (`"news"`),
//      dotted names (`state.newsPrefs`) and phrases are not checked here (the
//      coverage test checks files);
//   3. every `// @agent <domain>: <what>` marker in app.js names an existing agent,
//      and no app.js line uses "@agent" in any other shape;
//   4. a marker an agent's map cites (`// @agent news: reader`, or `@agent news` for
//      all of them) exists in app.js, and an agent with markers in app.js cites them.
//
// Fix a failure in the agent's "Where to look" (or the marker) in the same PR as the
// code change. Don't loosen the checks.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const AGENTS_DIR = join(root, ".claude/agents");
const NON_DOMAIN_AGENTS = new Set(["reviewer"]);
const HEADING = "## Where to look";
const MAX_START_LINE = 40;
const MAX_SECTION_LINES = 20;

const agents = readdirSync(AGENTS_DIR).filter((f) => f.endsWith(".md")).map((f) => ({
  name: f.replace(/\.md$/, ""),
  file: f,
  lines: readFileSync(join(AGENTS_DIR, f), "utf8").split("\n"),
}));
const agentNames = new Set(agents.map((a) => a.name));
const domainAgents = agents.filter((a) => !NON_DOMAIN_AGENTS.has(a.name));

function whereToLook(a) {
  const start = a.lines.findIndex((l) => l.trim() === HEADING);
  if (start < 0) return null;
  let end = a.lines.findIndex((l, i) => i > start && /^#{1,2} /.test(l));
  if (end < 0) end = a.lines.length;
  const body = a.lines.slice(start + 1, end);
  while (body.length && !body[body.length - 1].trim()) body.pop();
  return { start: start + 1, body };
}

// ---- Where identifiers are defined ------------------------------------------------
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "data", "test", "mothballed", "Pods", "build", "DerivedData", "public"]);
const CODE_FILE = /\.(js|mjs|cjs|ts|swift|sql)$/;
const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "function", "return", "with", "else", "do", "try", "new", "typeof", "await"]);

function definedNames() {
  const out = new Set();
  const add = (n) => n && out.add(n);
  (function walk(dir) {
    for (const f of readdirSync(dir)) {
      if (SKIP_DIRS.has(f)) continue;
      const p = join(dir, f);
      const st = statSync(p);
      if (st.isDirectory()) { walk(p); continue; }
      if (!CODE_FILE.test(f) || st.size > 3_000_000) continue;
      const src = readFileSync(p, "utf8");
      if (f.endsWith(".sql")) {
        for (const m of src.matchAll(/create\s+(?:or\s+replace\s+)?(?:table|view|function|materialized\s+view)\s+(?:if\s+not\s+exists\s+)?(?:"?\w+"?\.)?"?(\w+)/gi)) add(m[1]);
        continue;
      }
      if (f.endsWith(".swift")) {
        for (const m of src.matchAll(/\b(?:func|class|struct|enum|protocol|let|var|typealias|actor)\s+([A-Za-z_]\w*)/g)) add(m[1]);
        continue;
      }
      for (const m of src.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)/g)) add(m[1]);
      for (const m of src.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
      for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
      for (const m of src.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
        for (const part of m[1].split(",")) add(part.split("=")[0].split(":").pop().trim().replace(/^\.\.\./, ""));
      }
      for (const m of src.matchAll(/^\s*(?:static\s+)?(?:async\s+)?\*?\s*([A-Za-z_$][\w$]*)\s*\([^)\n]*\)\s*\{/gm)) {
        if (!KEYWORDS.has(m[1])) add(m[1]);
      }
      for (const m of src.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
        for (const part of m[1].split(",")) add(part.trim().split(/\s+as\s+/).pop());
      }
    }
  })(root);
  return out;
}

const appSrc = readFileSync(join(root, "app.js"), "utf8").split("\n");
const MARKER = /^\s*\/\/ @agent ([a-z][a-z0-9-]*): (\S.*)$/;
const markers = appSrc.map((l, i) => ({ l, i })).filter(({ l }) => l.includes("@agent")).map(({ l, i }) => {
  const m = l.match(MARKER);
  return m ? { line: i + 1, domain: m[1], what: m[2].trim() } : { line: i + 1, bad: l.trim() };
});

const IDENT = /^[A-Za-z_$][\w$]*(?:\(\))?$/;
const citesOf = (body) => [...body.join("\n").matchAll(/`([^`]+)`/g)].map((x) => x[1].trim());

describe("agent maps (.claude/agents \"Where to look\")", () => {
  it("every domain agent opens with a short Where to look section", () => {
    const problems = [];
    for (const a of domainAgents) {
      const s = whereToLook(a);
      if (!s) { problems.push(`${a.file}: no "${HEADING}" section`); continue; }
      if (s.start > MAX_START_LINE) problems.push(`${a.file}: "${HEADING}" starts at line ${s.start} (keep it within the first ${MAX_START_LINE})`);
      if (s.body.length > MAX_SECTION_LINES) problems.push(`${a.file}: "${HEADING}" is ${s.body.length} lines (max ${MAX_SECTION_LINES})`);
      if (!s.body.some((l) => l.trim())) problems.push(`${a.file}: "${HEADING}" is empty`);
    }
    expect(problems).toEqual([]);
  });

  it("every identifier a map names is defined in the code", () => {
    const defined = definedNames();
    const missing = [];
    for (const a of domainAgents) {
      const s = whereToLook(a);
      if (!s) continue;
      for (const tok of citesOf(s.body)) {
        if (!IDENT.test(tok)) continue;
        const name = tok.replace(/\(\)$/, "");
        if (!defined.has(name)) missing.push(`${a.file}: \`${tok}\``);
      }
    }
    expect(missing, "Renamed or removed — fix the agent's Where to look").toEqual([]);
  });

  it("every @agent marker in app.js is well formed and names an existing agent", () => {
    const bad = markers.filter((m) => m.bad).map((m) => `app.js:${m.line}: use "// @agent <domain>: <what>" — ${m.bad}`);
    const unknown = markers.filter((m) => m.domain && !agentNames.has(m.domain)).map((m) => `app.js:${m.line}: no agent "${m.domain}"`);
    expect([...bad, ...unknown]).toEqual([]);
  });

  it("markers a map cites exist, and an agent with markers cites them", () => {
    const problems = [];
    for (const a of domainAgents) {
      const s = whereToLook(a);
      const cites = s ? citesOf(s.body).filter((t) => /^(\/\/ )?@agent /.test(t)) : [];
      for (const c of cites) {
        const m = c.match(/^(?:\/\/ )?@agent ([a-z][a-z0-9-]*)(?::\s*(.*))?$/);
        if (!m) { problems.push(`${a.file}: malformed marker cite \`${c}\``); continue; }
        const [, domain, what] = m;
        const hit = markers.some((k) => k.domain === domain && (!what || k.what.startsWith(what.trim())));
        if (!hit) problems.push(`${a.file}: cites \`${c}\` but app.js has no such marker`);
      }
      const own = markers.filter((k) => k.domain === a.name);
      if (own.length && !cites.some((c) => c.includes(`@agent ${a.name}`))) {
        problems.push(`${a.file}: app.js has ${own.length} "// @agent ${a.name}:" marker(s) — cite them in Where to look (\`@agent ${a.name}\`)`);
      }
    }
    expect(problems).toEqual([]);
  });
});
