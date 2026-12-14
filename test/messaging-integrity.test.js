// Messages' crypto-chunk integrity check (MESSAGING_DESIGN.md §2): messaging/integrity.js
// and the CRYPTO_VERSION discipline in messaging/crypto/version.js.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import { checkCryptoIntegrity, INTEGRITY_STORE_KEY } from "../messaging/integrity.js";
import { CRYPTO_VERSION, SOURCE_HASH } from "../messaging/crypto/version.js";

function sourceHash() {
  const dir = "messaging/crypto";
  const files = readdirSync(dir).filter((f) => f.endsWith(".js") && f !== "version.js").sort();
  const h = createHash("sha256");
  for (const f of files) { h.update(f + "\n"); h.update(readFileSync(`${dir}/${f}`)); h.update("\n"); }
  h.update("libsodium-wrappers-sumo@" + JSON.parse(readFileSync("package.json", "utf8")).dependencies["libsodium-wrappers-sumo"]);
  return h.digest("hex");
}

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
}

function site(files, version) {
  const served = { ...files };
  const fetchImpl = async (url) => {
    if (url === "/crypto-integrity.json") return new Response(JSON.stringify({ version: site.version ?? version, files: Object.keys(served) }));
    const name = url.replace(/^\//, "");
    if (name in served) return new Response(served[name]);
    return new Response("", { status: 404 });
  };
  return { fetchImpl, served, setVersion: (v) => { site.version = v; } };
}

describe("CRYPTO_VERSION discipline", () => {
  it("SOURCE_HASH matches messaging/crypto/ and the pinned libsodium (bump CRYPTO_VERSION when this fails)", () => {
    const now = sourceHash();
    if (now !== SOURCE_HASH) {
      throw new Error(`messaging/crypto/ changed. Bump CRYPTO_VERSION (now ${CRYPTO_VERSION}) and set SOURCE_HASH to "${now}" in messaging/crypto/version.js.`);
    }
  });
});

describe("checkCryptoIntegrity", () => {
  const subtle = webcrypto.subtle;

  it("remembers the first run, stays quiet on the same code", async () => {
    site.version = undefined;
    const s = site({ "assets/msg-crypto-a.js": "code-a", "assets/sodium-a.js": "sodium" }, 1);
    const storage = memStorage();
    const first = await checkCryptoIntegrity({ fetchImpl: s.fetchImpl, storage, subtle });
    expect(first.status).toBe("first");
    expect(JSON.parse(storage.getItem(INTEGRITY_STORE_KEY)).version).toBe(1);
    const again = await checkCryptoIntegrity({ fetchImpl: s.fetchImpl, storage, subtle });
    expect(again.status).toBe("same");
  });

  it("accepts new code that comes with a new version", async () => {
    site.version = undefined;
    const s = site({ "assets/msg-crypto-a.js": "code-a" }, 1);
    const storage = memStorage();
    await checkCryptoIntegrity({ fetchImpl: s.fetchImpl, storage, subtle });
    s.served["assets/msg-crypto-a.js"] = "code-b";
    site.version = 2;
    const r = await checkCryptoIntegrity({ fetchImpl: s.fetchImpl, storage, subtle });
    expect(r.status).toBe("updated");
    expect((await checkCryptoIntegrity({ fetchImpl: s.fetchImpl, storage, subtle })).status).toBe("same");
  });

  it("flags new code under the same version until it's accepted", async () => {
    site.version = undefined;
    const s = site({ "assets/msg-crypto-a.js": "code-a" }, 1);
    const storage = memStorage();
    await checkCryptoIntegrity({ fetchImpl: s.fetchImpl, storage, subtle });
    s.served["assets/msg-crypto-a.js"] = "tampered";
    const r = await checkCryptoIntegrity({ fetchImpl: s.fetchImpl, storage, subtle });
    expect(r.status).toBe("changed");
    expect((await checkCryptoIntegrity({ fetchImpl: s.fetchImpl, storage, subtle })).status).toBe("changed"); // still warns
    r.accept();
    expect((await checkCryptoIntegrity({ fetchImpl: s.fetchImpl, storage, subtle })).status).toBe("same");
  });

  it("skips on the iPhone, without a build, and for file names it won't fetch", async () => {
    const storage = memStorage();
    expect((await checkCryptoIntegrity({ isNative: true, storage, subtle })).status).toBe("skipped");
    const none = async () => new Response("", { status: 404 });
    expect((await checkCryptoIntegrity({ fetchImpl: none, storage, subtle })).reason).toBe("no-manifest");
    const odd = async () => new Response(JSON.stringify({ version: 1, files: ["https://evil.example/x.js", "../secret"] }));
    expect((await checkCryptoIntegrity({ fetchImpl: odd, storage, subtle })).reason).toBe("bad-manifest");
    expect(storage.getItem(INTEGRITY_STORE_KEY)).toBeNull();
  });
});
