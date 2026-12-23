// Liv's server Finance answers match the Finance page (owner, 2026-12-06): the page
// (the REAL finance module, ledger mode) and liv-mcp's financeRows run the same
// finance-labeled.js pipeline over the same state, ledger rows and receipts, and
// must hand Liv the same rows — categories, splits, transfers, dedupe, receipts.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createFinanceModule } from "../finance-ui.js";
import { financeRows } from "../supabase/functions/liv-mcp/server-reads.js";
import { normalizeReceipt, receiptForFinance } from "../receipt-domain.js";
import { summarizeTransactions } from "../assistant-queries.js";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
afterAll(() => { vi.useRealTimers(); });
beforeAll(() => { globalThis.location = { hostname: "app.example" }; });

const DAY = 86400000;
const iso = (d) => new Date(Date.now() - d * DAY).toISOString();
const row = (id, d, amount, description, extra = {}) => ({ id, account_id: "A1", origin: "simplefin", status: "active", posted: iso(d), amount, description, pending: false, updated_at: "2026-06-01T00:00:00Z", ...extra });

const rows = [
  row("tj1", 2, -40, "TRADER JOES 552"),
  row("tj2", 9, -31, "TRADER JOES 552"),
  row("cof", 3, -12.5, "COFFEE SHOP"),
  row("pay", 5, 2500, "ACME PAYROLL DIR DEP"),
  row("xfer-out", 6, -300, "ONLINE TRANSFER TO SAVINGS"),
  row("xfer-in", 6, 300, "ONLINE TRANSFER FROM CHECKING", { account_id: "A2" }),
  row("target", 4, -64.2, "TARGET T-2177 MPLS"),
  row("split1", 7, -100, "COSTCO WHSE"),
  row("pend", 8, -5, "SHELL OIL", { status: "superseded", superseded_by: "post", pending: true }),
  row("post", 7, -48.12, "SHELL OIL"),
  row("mystery", 1, -9, "NEW PLACE"),
  { id: "man1", account_id: null, origin: "manual", status: "active", posted: iso(2), amount: -20, description: "Farmers market", pending: false, updated_at: "2026-06-01T00:00:00Z" },
];

function makeState() {
  return {
    financeTxnSource: "store",
    financeBudgetGroups: [
      { id: "g", label: "Needs", categories: [{ id: "food", name: "Groceries", items: [] }, { id: "gas", name: "Gas", items: [] }] },
      { id: "w", label: "Wants", categories: [{ id: "fun", name: "Fun", items: [] }] },
    ],
    financeAccounts: [{ id: "acc", name: "Checking", linkedId: "A1" }, { id: "sav", name: "Savings", linkedId: "A2" }],
    financeTxnLabels: { cof: "cat:w:fun", pend: "cat:g:gas", split1: { split: [{ label: "cat:g:food", amount: 70 }, { label: "cat:w:fun", amount: 30 }] } },
    financeTxnRules: { "trader joes": { "cat:g:food": 3 } },
    financeManualTxns: [{ id: "man1", posted: iso(2), amount: -20, description: "Farmers market", account: "Cash" }],
  };
}
const receiptsRaw = [
  { id: "rc1", storeName: "Target", purchaseDate: iso(4).slice(0, 10), total: 64.2, tax: 0, financeTxnId: "target", lineItems: [{ id: "i1", rawText: "MILK", normalizedName: "Milk", totalPrice: 4.2, budgetCategory: "cat:g:food" }, { id: "i2", rawText: "BOARD GAME", normalizedName: "Board game", totalPrice: 60, budgetCategory: "cat:w:fun" }] },
  { id: "rc2", storeName: "Lunds", purchaseDate: iso(1).slice(0, 10), total: 23.47, tax: 0, lineItems: [{ id: "i3", rawText: "BREAD", normalizedName: "Bread", totalPrice: 23.47, budgetCategory: "cat:g:food" }] },
];

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };

async function pageRows(state) {
  let n = 0;
  const forFinance = receiptsRaw.map((r) => receiptForFinance(normalizeReceipt(structuredClone(r), () => `x${n++}`)));
  const fin = createFinanceModule({
    state, elements: {}, persist: () => {}, createId: (p) => `${p}-${Math.random()}`, escapeHtml: (s) => String(s),
    showMailToast: () => {}, recordDeletion: () => {}, trackUsage: () => {},
    callNetlifyFunction: async (_fn, body) => (body.action === "accounts" ? { accounts: [{ id: "A1", org: "Bank", name: "Checking", transactions: [] }, { id: "A2", org: "Bank", name: "Savings", transactions: [] }], errors: [], fetchedAt: new Date().toISOString() } : {}),
    dateKeyFromDate: (d) => d.toISOString().slice(0, 10),
    setPageNotifCount: () => {}, setWeekToolsMode: () => {}, closeWeekJumpMenu: () => {},
    getCurrentProfileMember: () => null, renderContextSettingsDialog: () => {}, openContextSettingsDialog: () => {},
    prepareScanImage: async () => null, fileToDataUrl: async () => "",
    getActiveAppArea: () => "home", getSupabaseClient: () => null, getAuthSession: () => null, getContextSettingsKind: () => "",
    getFinanceStoreGroupId: () => "g1", canUseFinanceStore: () => true,
    fetchSupabaseJson: async (q) => (q.includes("or=") ? [] : rows.map((r) => ({ ...r }))),
    receiptsForFinance: () => forFinance,
    currentViewKey: () => "household",
  });
  await fin.refreshFinanceLive();
  await settle();
  return fin.financeAssistantTxns();
}

async function serverRows(state) {
  const db = {
    financeData: async () => ({ state: structuredClone(state), rows: rows.map((r) => ({ ...r })), receipts: structuredClone(receiptsRaw) }),
    householdMembers: async () => [],
  };
  return financeRows(db, { userId: "u1", groupId: "g1" }, { view: "household", now: new Date() });
}

const key = (list) => list.map((t) => `${t.posted}|${t.amount}|${t.description}|${t.category}|${t.pending}`).sort();

describe("Finance page and Liv's server read the same", () => {
  it("same rows, same categories", async () => {
    const page = await pageRows(makeState());
    const server = await serverRows(makeState());
    expect(server.error).toBeUndefined();
    expect(page.length).toBeGreaterThan(8);
    expect(key(server.txns)).toEqual(key(page));
    const cat = (desc) => server.txns.find((t) => t.description === desc)?.category;
    expect(cat("TRADER JOES 552")).toBe("Needs · Groceries");   // a rule
    expect(cat("COFFEE SHOP")).toBe("Wants · Fun");              // your label
    expect(cat("ACME PAYROLL DIR DEP")).toBe("Income");          // keyword
    expect(cat("ONLINE TRANSFER TO SAVINGS")).toBe("Account mgmt"); // a transfer
    expect(cat("COSTCO WHSE")).toBe("Split");
    expect(cat("TARGET T-2177 MPLS")).toBe("Split");             // itemized receipt
    expect(server.txns.find((t) => t.amount === -48.12)?.category).toBe("Needs · Gas"); // pending → posted
    expect(server.txns.some((t) => t.amount === -5)).toBe(false);
    // A receipt with no charge yet is a row of its own, filed by its items.
    expect(server.txns.find((t) => Math.abs(t.amount) === 23.47)?.category).toBe("Needs · Groceries");
  });

  it("same totals for a question", async () => {
    const page = await pageRows(makeState());
    const server = await serverRows(makeState());
    const ask = (txns) => summarizeTransactions(txns, { start: "2026-06-01", end: "2026-06-15" });
    expect(ask(server.txns)).toBe(ask(page));
  });

  it("refuses when the ledger isn't in use", async () => {
    const s = makeState(); delete s.financeTxnSource;
    expect((await serverRows(s)).error).toMatch(/once its transactions are stored/);
  });
});
