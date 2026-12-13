// The two SSRF guards (netlify/functions/_import-url.js for the Netlify importers,
// assistant-web.js for Liv's web reading) must refuse the same addresses
// (ISSUES.md P3, 2026-12-13: the Netlify copy now has the stronger rules too).
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import * as W from "../assistant-web.js";
const N = createRequire(import.meta.url)("../netlify/functions/_import-url.js");

const IPS = [
  "127.0.0.1", "10.1.2.3", "100.64.0.1", "169.254.169.254", "172.16.5.5", "192.168.1.1", "192.0.2.10",
  "198.51.100.7", "203.0.113.9", "224.0.0.1", "255.255.255.255", "0.0.0.0", "8.8.8.8", "1.1.1.1",
  "::1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:808:808", "fc00::1", "fe80::1", "ff02::1",
  "2001:db8::1", "64:ff9b::a00:1", "2606:4700:4700::1111", "[::1]",
];
const HOSTS = [
  "localhost", "printer.local", "db.internal", "1.0.0.127.in-addr.arpa", "2130706433", "0x7f000001",
  "intranet", "example.com", "news.ycombinator.com", "127.0.0.1", "[::1]", "8.8.8.8",
];

describe("SSRF guards agree", () => {
  it.each(IPS)("isBlockedIp(%s)", (ip) => {
    expect(N.isBlockedIp(ip.replace(/^\[|\]$/g, ""))).toBe(W.isBlockedIp(ip));
  });
  it.each(HOSTS)("isBlockedHostname(%s)", (h) => {
    expect(N.isBlockedHostname(h)).toBe(W.isBlockedHostname(h));
  });
  it("public addresses still pass", () => {
    for (const ip of ["8.8.8.8", "2606:4700:4700::1111"]) expect(N.isBlockedIp(ip)).toBe(false);
    expect(N.isBlockedHostname("example.com")).toBe(false);
  });
});
