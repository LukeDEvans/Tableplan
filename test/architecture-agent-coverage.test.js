// AGENT COVERAGE. Keeps the per-domain subagents in .claude/agents/ current as the
// app changes, instead of relying on periodic audits (the 2026-10-13 audit found
// agents that still described removed features and missed whole pages).
//
// Each domain agent carries an "## Ownership (checked by CI)" section with two lines:
//   - files: `path`, `glob*`, …   (repo-root paths; `*` matches within one name)
//   - state: `key`, `prefix*`, …  (STATE_SECTIONS keys)
// This guard fails when:
//   1. a module, calendar/, music/, messaging/, photos/ or documents/ (and documents/editor/, documents/sheet/engine/) file or Netlify function exists that no agent claims and
//      that isn't listed in SHARED_FILES below;
//   2. a STATE_SECTIONS key exists that no agent claims and isn't in SHARED_STATE;
//   3. an ownership entry matches nothing (the file or key was renamed or removed);
//   4. an agent's text names a file that doesn't exist anywhere in the repo;
//   5. an agent file is missing its frontmatter (name = file name, description, tools).
//
// Fix a failure by updating the owning agent in the same PR — or, for something
// genuinely cross-domain, by adding it to SHARED_FILES / SHARED_STATE with a reason.
// Don't loosen the checks.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, basename } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const AGENTS_DIR = join(root, ".claude/agents");

// Agents that review rather than own a domain.
const NON_DOMAIN_AGENTS = new Set(["reviewer"]);

// Cross-domain files nobody owns on purpose. Changing one is a shared-infra change
// (CLAUDE.md "Shared infrastructure — flag, don't silently change").
const SHARED_FILES = {
  "app.js": "the shared shell; each agent owns only its domain's sections",
  "server.js": "local dev server",
  "sw.js": "service worker",
  "build-info.js": "app-wide build stamp + newer-build check (Settings version line)",
  "vite.config.mjs": "build config",
  "vitest.config.mjs": "test config",
  "supabase-config.js": "Supabase client config",
  "binary-safe-fetch.js": "the Supabase client's fetch: byte uploads bypass CapacitorHttp (every domain's storage uploads)",
  "state-sync.js": "state + sync",
  "stamped-lists.js": "state + sync: add/remove stamps for small union-merged lists (radio, Next Stop)",
  "settings-sync.js": "synced-settings stamps",
  "native-bridge.js": "Capacitor bridge",
  "push-device.js": "notifications/push (shared infra): this iPhone's alert + VoIP push tokens, used by reminders and calls",
  "link-out.js": "the one hand-off to streaming apps, used by Watch and Scores (STREAMING_HANDOFF_DESIGN.md)",
  "out-catalog.js": "banks, stores, billers, papers, travel and maps opened through link-out.js, used by Finance, Shop, News, Calendar, Contacts and Explore (APP_LINKS_DESIGN.md)",
  "platform-capabilities.js": "platform detection",
  "dock-space.js": "bottom-dock sizing for every page",
  "status-tap-scroll.js": "app-wide status-bar tap",
  "input-clear.js": "app-wide text-box clear button (CLAUDE.md UI conventions)",
  "sortable.js": "shared drag/sort",
  "sortable-core.js": "shared drag/sort",
  "swipe-deck.js": "shared card-deck gesture",
  "live-icons.js": "app-wide icon set",
  "async-operation.js": "shared status contract",
  "provenance.js": "shared record provenance",
  "history-log.js": "shared live_history log",
  "search-index.js": "app-wide search index",
  "today-projection.js": "cross-domain 'today' view",
  "ai-context.js": "assistant context",
  "assistant-queries.js": "assistant",
  "assistant-suggestions.js": "assistant",
  "assistant-tools.js": "assistant",
  "assistant-gateway.js": "assistant (model gateway, AI_ASSISTANT_DESIGN.md)",
  "assistant-web.js": "assistant (read-only web: search + page reader, liv-web Edge Function)",
  "assistant-undo.js": "assistant",
  "assistant-agent-loop.js": "assistant (server-side agent loop, step 2)",
  "assistant-tool-layer.js": "assistant (which tools run on the server / device / need an OK, step 2)",
  "assistant-settings-ui.js": "assistant (Settings › Assistant › Liv: tone, model, budget shares, model versions)",
  "diagnostics.js": "app diagnostics",
  "data-export.js": "whole-app export",
  "auth-account-reset.js": "auth",
  "auth-second-step.js": "auth (authenticator code + iPhone Face ID lock)",
  "profile.js": "the user's own profile window + photo (account-level, every domain reads it)",
  "device-location.js": "shared location (weather, travel, stores)",
  "save-file.js": "shared file hand-off",
  "local-text-detect.js": "shared on-device text recognition",
  "document-scan.js": "shared document-extraction seam",
  "netlify/functions/_claude.js": "shared Claude API helper",
  "netlify/functions/_state-sections.js": "server-side state access",
  "netlify/functions/_group-lookup.js": "server-side \"the user's group\" lookup, ordered like the client (auth/state)",
  "netlify/functions/_oauth-state.js": "signed OAuth state (Gmail + Google Calendar)",
  "netlify/functions/_auth-user.js": "every function's sign-in check; refuses a token that skipped the authenticator code (auth)",
  "netlify/functions/chat.js": "assistant",
  "netlify/functions/daily-briefing.js": "daily housekeeping (TTS audio cleanup, secure-message pruning); the briefing was stopped 2026-12-02",
  "netlify/functions/push-subscribe.js": "notifications/push",
  "netlify/functions/accept-invite.js": "household invites (auth)",
  "netlify/functions/send-invite.js": "household invites (auth)",
  "netlify/functions/household-role.js": "household roles (auth): admin-checked role change",
  "netlify/functions/admin-data.js": "admin: app owner's Users / Households tools",
  "netlify/functions/_app-owner.js": "app owner check (auth): who may use the Admin tools",
  "netlify/functions/_invite.js": "household invites (auth): shared by send-invite and admin-data",
};

// Cross-domain or agent-less state keys.
const SHARED_STATE = {
  tombstones: "sync",
  familyMembers: "household profile, read by every domain",
  collapsedSections: "app setting",
  apiUsage: "app-wide usage tracking",
  aiSettings: "assistant",
  livPrefs: "assistant (Liv tone + owner's model override, per person)",
  configSettingStamps: "config section stamps",
  recreateSettingStamps: "stamps for the whole recreate section (language, leisure, display, views)",
};

const globRe = (g) => new RegExp("^" + g.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "$");
const matchesAny = (name, globs) => globs.some((g) => globRe(g).test(name));

function listFiles(dir, re) {
  return readdirSync(join(root, dir)).filter((f) => re.test(f) && statSync(join(root, dir, f)).isFile()).map((f) => (dir === "." ? f : `${dir}/${f}`));
}
const CODE = /\.(js|mjs)$/;
const candidateFiles = [...listFiles(".", CODE), ...listFiles("calendar", CODE), ...listFiles("music", CODE), ...listFiles("messaging", CODE), ...listFiles("messaging/crypto", CODE), ...listFiles("documents", CODE), ...listFiles("documents/crypto", CODE), ...listFiles("documents/editor", CODE), ...listFiles("documents/passwords", CODE), ...listFiles("documents/sheet", CODE), ...listFiles("documents/sheet/engine", CODE), ...listFiles("documents/sheet/engine/functions", CODE), ...listFiles("photos", CODE), ...listFiles("taxes", CODE), ...listFiles("taxes/rules", CODE), ...listFiles("netlify/functions", CODE)];

function stateKeys() {
  const src = readFileSync(join(root, "app.js"), "utf8");
  const m = src.match(/const STATE_SECTIONS = \{([\s\S]*?)\n\};/);
  if (!m) throw new Error("STATE_SECTIONS not found in app.js");
  return [...m[1].replace(/\/\/.*$/gm, "").matchAll(/"([A-Za-z0-9_]+)"/g)].map((x) => x[1]);
}

function repoBasenames() {
  const out = new Set();
  const skip = new Set(["node_modules", "dist", ".git", "data"]);
  (function walk(dir) {
    for (const f of readdirSync(dir)) {
      if (skip.has(f)) continue;
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else out.add(f);
    }
  })(root);
  return out;
}

const agents = readdirSync(AGENTS_DIR).filter((f) => f.endsWith(".md")).map((f) => {
  const name = f.replace(/\.md$/, "");
  const text = readFileSync(join(AGENTS_DIR, f), "utf8");
  const line = (label) => {
    const m = text.match(new RegExp(`^- ${label}: (.*)$`, "m"));
    return m ? [...m[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]) : null;
  };
  return { name, file: f, text, files: line("files"), state: line("state") };
});
const domainAgents = agents.filter((a) => !NON_DOMAIN_AGENTS.has(a.name));

describe("agent coverage (.claude/agents)", () => {
  it("every agent has frontmatter: name matching the file, a description, tools", () => {
    for (const a of agents) {
      const fm = a.text.match(/^---\n([\s\S]*?)\n---/);
      expect(fm, `${a.file}: missing frontmatter`).toBeTruthy();
      expect(fm[1], `${a.file}: name must be "${a.name}"`).toMatch(new RegExp(`^name: ${a.name}$`, "m"));
      expect(fm[1], `${a.file}: missing description`).toMatch(/^description: \S/m);
      expect(fm[1], `${a.file}: missing tools`).toMatch(/^tools: \S/m);
    }
  });

  it("every domain agent has an Ownership section with files and state lines", () => {
    for (const a of domainAgents) {
      expect(a.files, `${a.file}: missing "- files:" ownership line`).toBeTruthy();
      expect(a.state, `${a.file}: missing "- state:" ownership line`).toBeTruthy();
    }
  });

  it("every module, calendar/ file and Netlify function is owned by an agent or listed as shared", () => {
    const owned = domainAgents.flatMap((a) => a.files || []);
    const unowned = candidateFiles.filter((f) => !SHARED_FILES[f] && !matchesAny(f, owned));
    expect(unowned, "Add these to the owning agent's \"- files:\" line (or SHARED_FILES with a reason)").toEqual([]);
  });

  it("every STATE_SECTIONS key is owned by an agent or listed as shared", () => {
    const owned = [...domainAgents.flatMap((a) => a.state || []), ...Object.keys(SHARED_STATE)];
    const unowned = stateKeys().filter((k) => !matchesAny(k, owned));
    expect(unowned, "Add these to the owning agent's \"- state:\" line (or SHARED_STATE with a reason)").toEqual([]);
  });

  it("no ownership entry is stale (each matches something that exists)", () => {
    const keys = stateKeys();
    const stale = [];
    for (const a of domainAgents) {
      for (const g of a.files || []) if (!candidateFiles.some((f) => globRe(g).test(f))) stale.push(`${a.file} files: ${g}`);
      for (const g of a.state || []) if (!keys.some((k) => globRe(g).test(k))) stale.push(`${a.file} state: ${g}`);
    }
    for (const f of Object.keys(SHARED_FILES)) if (!candidateFiles.includes(f)) stale.push(`SHARED_FILES: ${f}`);
    for (const g of Object.keys(SHARED_STATE)) if (!keys.some((k) => globRe(g).test(k))) stale.push(`SHARED_STATE: ${g}`);
    expect(stale, "Renamed or removed — update the agent (or the shared list)").toEqual([]);
  });

  it("every file an agent names exists somewhere in the repo", () => {
    const names = repoBasenames();
    const missing = [];
    for (const a of agents) {
      for (const [, tok] of a.text.matchAll(/`([^`\s]+\.(?:js|mjs|md|sql|swift))`/g)) {
        if (tok.includes("*")) continue;
        if (!names.has(basename(tok))) missing.push(`${a.file}: ${tok}`);
      }
    }
    expect(missing, "These files don't exist — fix the agent text").toEqual([]);
  });
});
