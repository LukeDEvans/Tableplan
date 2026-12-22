// Mail › Unsubscribe and Block sender (owner, 2026-12-20).
//
// Unsubscribe reads the sender's own List-Unsubscribe header (RFC 2369) and,
// when it also has List-Unsubscribe-Post (RFC 8058), does the one-click POST
// from the server, the same way Gmail's own Unsubscribe button works. Without
// one-click it sends the mailto: request, or hands the https page back for the
// person to open. The URL always comes from the email re-read on the server,
// never from the client, and the POST only goes to a public https address.
//
// Block sender makes a real Gmail filter: mail from that address skips the
// inbox and gets the "Filtered" label (the owner chose archive under a label over
// Trash). Filters Liv made are recognised by that exact shape, so the
// Blocked senders list and Unblock never touch a filter the owner made himself.

const dns = require("node:dns").promises;
const net = require("node:net");

const FILTERED_LABEL = "Filtered";

// "Name <a@b.com>" or "a@b.com" → "a@b.com" (lower-case), or "" when there's none.
function senderAddress(from) {
  const s = String(from || "");
  const angled = s.match(/<\s*([^<>\s@]+@[^<>\s@]+)\s*>/);
  const bare = angled ? angled[1] : (s.match(/[^\s<>"',;:]+@[^\s<>"',;:]+\.[^\s<>"',;:]+/) || [])[0];
  const addr = String(bare || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) ? addr : "";
}

// "Name <a@b.com>" → "Name"; falls back to the address.
function senderName(from) {
  const s = String(from || "").trim();
  const name = s.replace(/<[^>]*>/, "").trim().replace(/^"+|"+$/g, "").trim();
  return name || senderAddress(s);
}

// List-Unsubscribe: <mailto:x@y.com?subject=u>, <https://…> → { https, mailto }.
function parseListUnsubscribe(header) {
  const out = { https: "", mailto: "" };
  const parts = String(header || "").match(/<[^>]+>/g) || [];
  for (const raw of parts) {
    const u = raw.slice(1, -1).trim();
    if (!out.https && /^https:\/\//i.test(u)) {
      try { out.https = new URL(u).toString(); } catch { /* skip a broken URL */ }
    } else if (!out.mailto && /^mailto:/i.test(u)) {
      out.mailto = u;
    }
  }
  return out;
}

// RFC 8058: one-click needs both an https URL and this exact Post header.
function isOneClick(postHeader) {
  return /List-Unsubscribe\s*=\s*One-Click/i.test(String(postHeader || ""));
}

// What the email offers, best first.
function unsubscribePlan(headers) {
  const h = headers || {};
  const { https, mailto } = parseListUnsubscribe(h["list-unsubscribe"]);
  if (https && isOneClick(h["list-unsubscribe-post"])) return { method: "one-click", url: https };
  if (mailto) return { method: "mailto", mailto, url: https };
  if (https) return { method: "page", url: https };
  return { method: "none" };
}

// mailto:a@b.com?subject=x&body=y → { to, subject, body }, or null if unusable.
function parseMailto(mailto) {
  const m = String(mailto || "").match(/^mailto:([^?]*)(?:\?(.*))?$/i);
  if (!m) return null;
  let to = "";
  try { to = decodeURIComponent(m[1]).split(",")[0].trim(); } catch { return null; }
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) return null;
  const q = new URLSearchParams(m[2] || "");
  const clean = (v, max) => String(v || "").replace(/[\r\n]+/g, " ").slice(0, max);
  return { to, subject: clean(q.get("subject"), 200) || "unsubscribe", body: clean(q.get("body"), 1000) || "unsubscribe" };
}

// Private, loopback, link-local and other non-public addresses.
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === "::1" || v === "::") return true;
    if (v.startsWith("::ffff:")) return isPrivateIp(v.slice(7));
    return /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith("ff");
  }
  return true;
}

// The one-click POST goes only to a public https host on the default port.
async function isSafePublicUrl(url, lookup = dns.lookup) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" || (u.port && u.port !== "443") || u.username || u.password) return false;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host || /^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) return false;
  if (net.isIP(host)) return !isPrivateIp(host);
  try {
    const addrs = await lookup(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch { return false; }
}

// RFC 8058 POST. No redirects followed; any 2xx counts as done.
async function oneClickUnsubscribe(url, { fetchImpl = fetch, lookup } = {}) {
  if (!(await isSafePublicUrl(url, lookup))) return { ok: false, reason: "unsafe" };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
      redirect: "manual",
      signal: ctl.signal,
    });
    return { ok: r.status >= 200 && r.status < 300, status: r.status };
  } catch {
    return { ok: false, reason: "network" };
  } finally {
    clearTimeout(timer);
  }
}

// A filter Liv's Block sender made: one from: address, and it only files the
// mail under Filtered and out of the inbox.
function isLivBlockFilter(filter, filteredLabelId) {
  const c = filter?.criteria || {};
  const a = filter?.action || {};
  const otherCriteria = Object.keys(c).filter((k) => k !== "from");
  return Boolean(filteredLabelId) && Boolean(senderAddress(c.from)) && otherCriteria.length === 0 &&
    (a.addLabelIds || []).length === 1 && a.addLabelIds[0] === filteredLabelId &&
    (a.removeLabelIds || []).includes("INBOX") && !a.forward;
}

function blockFilterBody(address, filteredLabelId) {
  return { criteria: { from: address }, action: { addLabelIds: [filteredLabelId], removeLabelIds: ["INBOX"] } };
}

module.exports = {
  FILTERED_LABEL, senderAddress, senderName, parseListUnsubscribe, isOneClick, unsubscribePlan,
  parseMailto, isPrivateIp, isSafePublicUrl, oneClickUnsubscribe, isLivBlockFilter, blockFilterBody,
};
