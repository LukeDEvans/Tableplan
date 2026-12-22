// taxes/foreign.js — PURE: money outside the U.S. — what has to be filed besides the
// return (owner, 2026-12-05: "foreign accounts and assets").
//
// - FBAR (FinCEN Form 114): anyone whose foreign financial accounts added up to more
//   than $10,000 at any time in the year. Filed with FinCEN on the BSA E-Filing site, not
//   with the return; due April 15, extended automatically to October 15. Each owner of a
//   joint account counts its full value; spouses whose accounts are all joint may file one.
// - Form 8938 (with the return): living in the U.S., foreign financial assets over
//   $50,000 on Dec 31 or $75,000 at any time ($100,000 / $150,000 married filing
//   jointly — joint assets counted once).
// - Schedule B part III: any foreign account means answering yes (and filing Schedule B).
// - Form 3520: gifts or inheritances from a foreign person over $100,000 in the year.
// Values are in U.S. dollars at the Treasury's year-end rate.

export const LIMITS = Object.freeze({
  fbar: 10000,
  form8938: { other: { yearEnd: 50000, anyTime: 75000 }, mfj: { yearEnd: 100000, anyTime: 150000 } },
  form3520Gifts: 100000,
});

const n = (v) => Math.max(0, Number(v) || 0);

// accounts: [{ owner: "taxpayer"|"spouse"|"joint", institution, country, maxValue, yearEndValue }]
// otherAssets: [{ owner, maxValue, yearEndValue }] (foreign stock held directly, a foreign
// partnership, a foreign pension's value) — 8938 only.
export function foreignChecks({ accounts = [], otherAssets = [], filingStatus = "mfj", foreignGifts = 0, year = 2026 } = {}) {
  const list = (accounts || []).filter((a) => a && (n(a.maxValue) || n(a.yearEndValue)));
  const assets = (otherAssets || []).filter((a) => a && (n(a.maxValue) || n(a.yearEndValue)));
  const owns = (a, who) => (a.owner || "taxpayer") === who || a.owner === "joint";
  const people = filingStatus === "mfj" || filingStatus === "mfs" ? ["taxpayer", "spouse"] : ["taxpayer"];

  // FBAR: the sum of each account's highest value, per person.
  const fbar = people.map((who) => {
    const mine = list.filter((a) => owns(a, who));
    const total = mine.reduce((t, a) => t + n(a.maxValue || a.yearEndValue), 0);
    return { who, total, required: total > LIMITS.fbar, accounts: mine.length };
  }).filter((x) => x.accounts);
  const allJoint = list.length > 0 && list.every((a) => a.owner === "joint");

  // Form 8938: joint return counts joint assets once; otherwise each spouse their own (joint halves).
  const all = [...list, ...assets];
  let f8938;
  if (filingStatus === "mfj") {
    const L = LIMITS.form8938.mfj;
    const yearEnd = all.reduce((t, a) => t + n(a.yearEndValue), 0);
    const anyTime = all.reduce((t, a) => t + n(a.maxValue || a.yearEndValue), 0);
    f8938 = [{ who: "joint", yearEnd, anyTime, required: yearEnd > L.yearEnd || anyTime > L.anyTime }];
  } else {
    const L = LIMITS.form8938.other;
    f8938 = people.map((who) => {
      const mine = all.filter((a) => owns(a, who));
      const part = (a) => (a.owner === "joint" ? 0.5 : 1);
      const yearEnd = mine.reduce((t, a) => t + n(a.yearEndValue) * part(a), 0);
      const anyTime = mine.reduce((t, a) => t + n(a.maxValue || a.yearEndValue) * part(a), 0);
      return { who, yearEnd, anyTime, required: yearEnd > L.yearEnd || anyTime > L.anyTime };
    });
  }
  return {
    any: list.length > 0 || assets.length > 0,
    scheduleBPart3: list.length > 0,
    fbar: { people: fbar, required: fbar.some((x) => x.required), oneJointFiling: allJoint, due: `${year + 1}-04-15`, extended: `${year + 1}-10-15` },
    form8938: { required: f8938.some((x) => x.required), parts: f8938 },
    form3520: n(foreignGifts) > LIMITS.form3520Gifts,
  };
}

// Plain lines for the screen.
export function foreignLines(c, { names = {}, money = (x) => `$${Math.round(x).toLocaleString("en-US")}` } = {}) {
  if (!c?.any && !c?.form3520) return [];
  const who = (k) => (k === "spouse" ? names.spouse || "Your spouse" : names.taxpayer || "You");
  const out = [];
  if (c.fbar.required) {
    const filers = c.fbar.people.filter((p) => p.required);
    out.push(`FBAR (FinCEN Form 114): ${filers.map((p) => `${who(p.who)} (${money(p.total)} at the most)`).join(" and ")} — filed online with FinCEN at bsaefiling.fincen.treas.gov, not with the tax return. Due April 15, extended on its own to October 15.${c.fbar.oneJointFiling && filers.length > 1 ? " All your foreign accounts are joint, so you can file one FBAR together." : ""} The penalties for missing it are steep.`);
  } else if (c.fbar.people.length) out.push(`No FBAR needed: foreign accounts stayed at ${money(LIMITS.fbar)} or under (counting each account's highest value).`);
  if (c.form8938.required) out.push("Form 8938 goes with the return: your foreign financial assets are over the reporting threshold.");
  if (c.scheduleBPart3) out.push("Schedule B part III: answer yes to foreign accounts (Schedule B is filed even if your interest is small).");
  if (c.form3520) out.push("Form 3520: you received over $100,000 from a person abroad — report it (no tax on the gift itself). It is filed separately from the return, by the return's due date (extensions included).");
  return out;
}
