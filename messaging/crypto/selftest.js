// A self-test of the crypto core that runs wherever the app runs — Chrome, the
// laptop app, and the iPhone's web view — so "it works in every environment" is
// checked, not assumed (MESSAGING_DESIGN.md §4). Used by scripts/qa-messaging-crypto.mjs
// in headless Chromium, and later from Settings → Messaging on the phone.

import { loadSodium } from "./sodium.js";
import { hkdf } from "./kdf.js";
import { fromHex, toHex, utf8, fromUtf8 } from "./bytes.js";
import { generateDevice, generateSignedPrekey, generateOneTimePrekeys, generateIdentity, certifyDevice, verifyDeviceCert, safetyNumber } from "./keys.js";
import { startSession, encryptToDevice, decryptFromDevice } from "./session.js";
import { generatePqPrekey } from "./pq.js";

export async function runCryptoSelfTest() {
  const started = Date.now();
  const checks = [];
  const check = (name, fn) => {
    try {
      const ok = fn();
      checks.push({ name, ok: ok !== false });
    } catch (e) {
      checks.push({ name, ok: false, error: String(e && e.message || e) });
    }
  };

  await loadSodium();

  check("HKDF matches RFC 5869 case 1", () =>
    toHex(hkdf(fromHex("000102030405060708090a0b0c"), new Uint8Array(22).fill(0x0b), fromHex("f0f1f2f3f4f5f6f7f8f9"), 42))
      === "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");

  const ia = generateIdentity();
  const ib = generateIdentity();
  const a = generateDevice();
  const b = generateDevice();
  const da = { userId: "self-test-a", deviceId: "a", identitySignPub: ia.signPub, signPub: a.signPub, dhPub: a.dhPub };
  const db = { userId: "self-test-b", deviceId: "b", identitySignPub: ib.signPub, signPub: b.signPub, dhPub: b.dhPub };
  const meA = { ...da, dhPriv: a.dhPriv };
  const meB = { ...db, dhPriv: b.dhPriv };
  const cert = { ...da, kind: "phone", createdAt: 0 };
  check("device certificate verifies", () => verifyDeviceCert(ia.signPub, cert, certifyDevice(ia, a, cert)));
  check("safety number is 60 digits", () => /^\d{60}$/.test(safetyNumber({ userId: "x", signPub: ia.signPub }, { userId: "y", signPub: ib.signPub })));

  const spk = generateSignedPrekey(b, 1);
  const [opk] = generateOneTimePrekeys(1, 1);
  const prekeysB = { signed: (i) => (i === 1 ? spk : null), oneTime: (i) => (i === opk.id ? opk : null), seen: () => false };
  let recA = startSession(undefined, { me: meA, them: db, bundle: { spk: { id: 1, pub: spk.pub, sig: spk.sig, createdAt: spk.createdAt }, opk: { id: opk.id, pub: opk.pub } } });
  let recB;
  const sendA = (t) => { const r = encryptToDevice(recA, utf8(t)); recA = r.record; return r.wire; };
  const sendB = (t) => { const r = encryptToDevice(recB, utf8(t)); recB = r.record; return r.wire; };
  const recvB = (w) => { const r = decryptFromDevice(recB, { me: meB, them: da, wire: w, prekeys: prekeysB }); recB = r.record; return fromUtf8(r.plaintext); };
  const recvA = (w) => { const r = decryptFromDevice(recA, { me: meA, them: db, wire: w, prekeys: prekeysB }); recA = r.record; return fromUtf8(r.plaintext); };

  check("first message decrypts", () => recvB(sendA("hello")) === "hello");
  check("reply decrypts", () => recvA(sendB("hi back")) === "hi back");
  check("out-of-order messages decrypt", () => {
    const w1 = sendA("one"); const w2 = sendA("two"); const w3 = sendA("three");
    return recvB(w3) === "three" && recvB(w1) === "one" && recvB(w2) === "two";
  });
  check("replay is rejected", () => {
    const w = sendA("once");
    recvB(w);
    try { recvB(w); return false; } catch { return true; }
  });
  check("tampering is rejected", () => {
    const w = sendB("intact");
    const bad = w.slice(); bad[bad.length - 1] ^= 1;
    try { recvA(bad); return false; } catch { return recvA(w) === "intact"; }
  });
  check("100 alternating messages", () => {
    for (let i = 0; i < 50; i++) {
      if (recvB(sendA(`a${i}`)) !== `a${i}`) return false;
      if (recvA(sendB(`b${i}`)) !== `b${i}`) return false;
    }
    return true;
  });

  // PQXDH (ML-KEM-1024), so the post-quantum part is checked in WebKit too.
  check("PQXDH session (ML-KEM-1024)", () => {
    const pq = generatePqPrekey(b, "last", 1);
    const keys = { ...prekeysB, pq: (kind, id) => (kind === "last" && id === 1 ? pq : null) };
    const rec = startSession(undefined, { me: meA, them: db, bundle: { spk: { id: 1, pub: spk.pub, sig: spk.sig, createdAt: spk.createdAt }, opk: null, pqpk: { kind: "last", id: 1, pub: pq.pub, sig: pq.sig, createdAt: pq.createdAt } } });
    const w = encryptToDevice(rec, utf8("quantum")).wire;
    const r = decryptFromDevice(undefined, { me: meB, them: da, wire: w, prekeys: keys });
    return r.pq === true && fromUtf8(r.plaintext) === "quantum";
  });

  return { ok: checks.every((c) => c.ok), checks, ms: Date.now() - started };
}
