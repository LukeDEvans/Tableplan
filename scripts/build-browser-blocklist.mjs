#!/usr/bin/env node
// Builds Liv's browser block list (BROWSER_DESIGN.md §6) from EasyList's host lists:
//   EasyPrivacy tracking servers (third-party and general) and EasyList ad servers.
// Only the plain "||host^" / "||host^$third-party" rules are taken; each becomes a
// WebKit content rule that blocks requests to that host (and its subdomains) when a
// page from another site loads it. Output: ios/App/App/LivBlocklist.deflate — the
// rules as JSON, raw-DEFLATE compressed (LivBrowserPlugin.swift reads it with
// NSData.decompressed(using: .zlib)).
//
// Licence: EasyList and EasyPrivacy are dual-licensed GPLv3 / CC BY-SA 3.0
// (https://easylist.to/pages/licence.html). The list is redistributed unchanged in
// substance, with attribution in ios/App/App/LivBlocklist-NOTICE.txt.
//
// Usage (the lists come from EasyList's GitHub):
//   mkdir -p /tmp/bl && cd /tmp/bl
//   for f in easyprivacy/easyprivacy_trackingservers_thirdparty.txt \
//            easyprivacy/easyprivacy_trackingservers.txt easylist/easylist_adservers.txt; do
//     curl -sSO https://raw.githubusercontent.com/easylist/easylist/master/$f; done
//   node scripts/build-browser-blocklist.mjs /tmp/bl/*.txt
import { readFileSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOST_RULE = /^\|\|([a-z0-9.-]+)\^(\$third-party)?$/;

// Hosts Liv itself needs, never blocked even if a list names them.
const KEEP = new Set(["supabase.co", "netlify.app", "apple.com", "icloud.com"]);

export function hostsFrom(texts) {
  const out = new Set();
  for (const text of texts) {
    for (const raw of String(text).split(/\r?\n/)) {
      const m = HOST_RULE.exec(raw.trim());
      if (!m) continue;
      const host = m[1].replace(/^\.+|\.+$/g, "");
      if (!host.includes(".") || KEEP.has(host)) continue;
      out.add(host);
    }
  }
  return [...out].sort();
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function rulesFor(hosts) {
  const rules = hosts.map((h) => ({
    trigger: { "url-filter": `^[^:]+://+([^:/]+\\.)?${esc(h)}[:/]`, "load-type": ["third-party"] },
    action: { type: "block" },
  }));
  rules.push({ trigger: { "url-filter": ".*", "load-type": ["third-party"] }, action: { type: "block-cookies" } });
  return rules;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error("usage: build-browser-blocklist.mjs <list.txt>…"); process.exit(1); }
  const hosts = hostsFrom(files.map((f) => readFileSync(f, "utf8")));
  const json = JSON.stringify(rulesFor(hosts));
  const out = join(root, "ios/App/App/LivBlocklist.deflate");
  writeFileSync(out, deflateRawSync(Buffer.from(json), { level: 9 }));
  console.log(`${hosts.length} hosts → ${out} (${(json.length / 1e6).toFixed(1)} MB JSON)`);
}
