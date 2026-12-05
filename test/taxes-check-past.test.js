import { describe, it, expect } from "vitest";
import { checkFiledReturn } from "../taxes/check-past.js";

describe("checking a filed 2025 return", () => {
  it("matches the 2025 tax table and schedules", () => {
    // MFJ taxable 100,000 (≥ $100k: schedule): 2,385 + 8,772 + 22% × 3,050 = 11,828
    const r = checkFiledReturn({ taxYear: 2025, filingStatus: "mfj", lines: { taxableIncome: 100000, tax: 11828 }, minnesota: { taxableIncome: 95000, tax: 5772 } });
    expect(r.federal).toEqual({ expected: 11828, filed: 11828, gap: 0 });
    // MN MFJ 95,000: 5.35% × 47,620 + 6.8% × 47,380 = 2,547.67 + 3,221.84 = 5,769.51 → 5,770
    expect(r.minnesota.expected).toBe(5770);
    expect(r.minnesota.gap).toBe(2);
  });
  it("uses the table midpoints under $100,000 and capital-gains rates", () => {
    // single taxable 50,020 → table midpoint 50,025: 1,192.50 + 4,386 + 22% × 1,550 = 5,919.50 → 5,920
    expect(checkFiledReturn({ taxYear: 2025, filingStatus: "single", lines: { taxableIncome: 50020, tax: 5920 } }).federal.gap).toBe(0);
    // 10,000 of qualified dividends inside 50,020 of taxable: 1,670 of them in the 15% band
    const q = checkFiledReturn({ taxYear: 2025, filingStatus: "single", lines: { taxableIncome: 50020, qualifiedDividends: 10000, tax: 0 } }).federal.expected;
    // ordinary part 40,020 by the table (4,565) + 15% × 1,670 = 4,815.50
    expect(q).toBe(4815.5);
  });
  it("no tables, no check", () => {
    expect(checkFiledReturn({ taxYear: 2022, filingStatus: "mfj", lines: { taxableIncome: 1 } })).toBeNull();
  });
});
