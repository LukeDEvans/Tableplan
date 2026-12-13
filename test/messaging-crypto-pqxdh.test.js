// PQXDH (PQ_MIGRATION_DESIGN.md step 2): signed ML-KEM-1024 prekeys, the hybrid key
// derivation, the type-3 first message, and the ways it must refuse.

import { describe, it, expect, beforeAll } from "vitest";
import { ml_kem1024 } from "@noble/post-quantum/ml-kem.js";
import { loadSodium } from "../messaging/crypto/sodium.js";
import { generateDevice, generateSignedPrekey, generateOneTimePrekeys, generateIdentity } from "../messaging/crypto/keys.js";
import { utf8, fromUtf8, equalBytes } from "../messaging/crypto/bytes.js";
import { emptyRecord, startSession, encryptToDevice, decryptFromDevice, parseWire } from "../messaging/crypto/session.js";
import { x3dhInitiate, x3dhRespond } from "../messaging/crypto/x3dh.js";
import { generatePqPrekey, verifyPqPrekey, pqEncapsulate, pqDecapsulate, PQ_PUB_BYTES, PQ_CT_BYTES, PQ_LAST_MAX_AGE_MS } from "../messaging/crypto/pq.js";

beforeAll(async () => { await loadSodium(); });

function device(name) {
  const identity = generateIdentity();
  const keys = generateDevice();
  const spk = generateSignedPrekey(keys, 1);
  const opk = generateOneTimePrekeys(1, 1)[0];
  const last = generatePqPrekey(keys, "last", 1);
  const one = generatePqPrekey(keys, "one", 7);
  const desc = { userId: `u-${name}`, deviceId: name, identitySignPub: identity.signPub, signPub: keys.signPub, dhPub: keys.dhPub };
  const pqKeys = new Map([[`last:1`, last], [`one:7`, one]]);
  return {
    keys, spk, opk, last, one, desc, pqKeys, me: { ...desc, dhPriv: keys.dhPriv },
    pub: (k) => ({ kind: k.kind, id: k.id, pub: k.pub, sig: k.sig, createdAt: k.createdAt }),
    prekeys: (seen = new Set()) => ({
      signed: (id) => (id === spk.id ? spk : null),
      oneTime: (id) => (id === opk.id ? opk : null),
      pq: (kind, id) => pqKeys.get(`${kind}:${id}`) || null,
      seen: (spkId, ek) => seen.has(`${spkId}:${ek}`),
    }),
  };
}
const bundleOf = (d, pqKey) => ({ spk: { id: d.spk.id, pub: d.spk.pub, sig: d.spk.sig, createdAt: d.spk.createdAt }, opk: { id: d.opk.id, pub: d.opk.pub }, pqpk: pqKey ? d.pub(pqKey) : null });

describe("PQ prekeys", () => {
  it("ML-KEM-1024 sizes, and decapsulation from the stored seed", () => {
    const a = device("a");
    expect(a.last.pub.length).toBe(PQ_PUB_BYTES);
    expect(a.last.seed.length).toBe(64);
    const { ct, ss } = pqEncapsulate(a.last.pub);
    expect(ct.length).toBe(PQ_CT_BYTES);
    expect(equalBytes(pqDecapsulate(ct, a.last.seed), ss)).toBe(true);
    // The library itself, cross-checked: the seed's key pair is the one published.
    expect(equalBytes(ml_kem1024.keygen(a.last.seed).publicKey, a.last.pub)).toBe(true);
  });

  it("signatures bind the key, kind, id and time to the device", () => {
    const a = device("a");
    const b = device("b");
    expect(verifyPqPrekey(a.keys.signPub, a.pub(a.last))).toBe(true);
    expect(verifyPqPrekey(b.keys.signPub, a.pub(a.last))).toBe(false); // another device's key
    expect(verifyPqPrekey(a.keys.signPub, { ...a.pub(a.last), kind: "one" })).toBe(false);
    expect(verifyPqPrekey(a.keys.signPub, { ...a.pub(a.last), id: 2 })).toBe(false);
    expect(verifyPqPrekey(a.keys.signPub, { ...a.pub(a.last), pub: b.last.pub })).toBe(false); // swapped key, valid sig
    expect(verifyPqPrekey(a.keys.signPub, a.pub(a.last), a.last.createdAt + PQ_LAST_MAX_AGE_MS + 1)).toBe(false); // expired
  });
});

describe("PQXDH key agreement", () => {
  it("both sides agree, and the result differs from classic X3DH with the same DH keys", () => {
    const a = device("a"), b = device("b");
    const eph = { pub: null, priv: null };
    const init = x3dhInitiate({ me: a.me, them: b.desc, spk: bundleOf(b).spk, opk: bundleOf(b).opk, pqpk: b.pub(b.last) });
    expect(init.pq.ct.length).toBe(PQ_CT_BYTES);
    const resp = x3dhRespond({ me: b.me, initiator: a.desc, spk: b.spk, opk: b.opk, ephemeralPub: init.ephemeralPub, pq: { seed: b.last.seed, ct: init.pq.ct } });
    expect(equalBytes(init.sk, resp.sk)).toBe(true);
    const classic = x3dhRespond({ me: b.me, initiator: a.desc, spk: b.spk, opk: b.opk, ephemeralPub: init.ephemeralPub });
    expect(equalBytes(classic.sk, init.sk)).toBe(false);
    void eph;
  });

  it("refuses a PQ prekey whose signature doesn't check out", () => {
    const a = device("a"), b = device("b"), c = device("c");
    expect(() => x3dhInitiate({ me: a.me, them: b.desc, spk: bundleOf(b).spk, pqpk: { ...b.pub(b.last), pub: c.last.pub } })).toThrow(/post-quantum prekey/);
  });

  it("a whole session over a type-3 first message, with a one-time PQ key used once", () => {
    const a = device("a"), b = device("b");
    let ra = startSession(emptyRecord(), { me: a.me, them: b.desc, bundle: bundleOf(b, b.one) });
    expect(ra.sessions[0].pq).toBe(true);
    let s = encryptToDevice(ra, utf8("hello, quantum world"));
    ra = s.record;
    const parsed = parseWire(s.wire);
    expect(parsed.pq.kind).toBe("one");
    expect(parsed.pq.id).toBe(7);
    const r = decryptFromDevice(emptyRecord(), { me: b.me, them: a.desc, wire: s.wire, prekeys: b.prekeys() });
    expect(fromUtf8(r.plaintext)).toBe("hello, quantum world");
    expect(r.pq).toBe(true);
    expect(r.usedPqOneTimeId).toBe(7);
    expect(r.usedOneTimePrekeyId).toBe(b.opk.id);
    // Reply and continue in both directions.
    const back = encryptToDevice(r.record, utf8("got it"));
    const r2 = decryptFromDevice(ra, { me: a.me, them: b.desc, wire: back.wire, prekeys: a.prekeys() });
    expect(fromUtf8(r2.plaintext)).toBe("got it");
    s = encryptToDevice(r2.record, utf8("and again"));
    expect(parseWire(s.wire).type).toBe("normal");
    expect(fromUtf8(decryptFromDevice(back.record, { me: b.me, them: a.desc, wire: s.wire, prekeys: b.prekeys() }).plaintext)).toBe("and again");
  });

  it("the last-resort key isn't reported as used, and is reusable", () => {
    const a = device("a"), b = device("b");
    const ra = startSession(emptyRecord(), { me: a.me, them: b.desc, bundle: { ...bundleOf(b, b.last), opk: null } });
    const s = encryptToDevice(ra, utf8("x"));
    const r = decryptFromDevice(emptyRecord(), { me: b.me, them: a.desc, wire: s.wire, prekeys: b.prekeys() });
    expect(r.usedPqOneTimeId).toBe(null);
    expect(b.prekeys().pq("last", 1)).toBeTruthy();
  });

  it("fails when the PQ key is gone or the ciphertext was changed in transit", () => {
    const a = device("a"), b = device("b");
    const ra = startSession(emptyRecord(), { me: a.me, them: b.desc, bundle: bundleOf(b, b.one) });
    const s = encryptToDevice(ra, utf8("x"));
    const none = { ...b.prekeys(), pq: () => null };
    expect(() => decryptFromDevice(emptyRecord(), { me: b.me, them: a.desc, wire: s.wire, prekeys: none })).toThrow(/post-quantum prekey/);
    const bad = s.wire.slice();
    bad[2 + 32 + 32 + 4 + 4 + 1 + 4 + 100] ^= 1; // a byte of the KEM ciphertext
    expect(() => decryptFromDevice(emptyRecord(), { me: b.me, them: a.desc, wire: bad, prekeys: b.prekeys() })).toThrow();
    // Swapping the kind byte points at a different key: refused.
    const kind = s.wire.slice();
    kind[2 + 32 + 32 + 4 + 4] = 9;
    expect(() => parseWire(kind)).toThrow(/kind/);
  });

  it("without a PQ prekey it's classic X3DH exactly as before (type 2)", () => {
    const a = device("a"), b = device("b");
    const ra = startSession(emptyRecord(), { me: a.me, them: b.desc, bundle: bundleOf(b) });
    expect(ra.sessions[0].pq).toBe(false);
    const s = encryptToDevice(ra, utf8("classic"));
    expect(s.wire[1]).toBe(2);
    const r = decryptFromDevice(emptyRecord(), { me: b.me, them: a.desc, wire: s.wire, prekeys: b.prekeys() });
    expect(fromUtf8(r.plaintext)).toBe("classic");
    expect(r.pq).toBe(false);
  });
});
