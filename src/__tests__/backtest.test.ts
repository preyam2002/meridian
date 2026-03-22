import { describe, it, expect, vi } from "vitest";

// Mock the funding data fetcher to avoid network calls
vi.mock("../data/funding.js", () => ({
  fetchFundingRates: vi.fn(async (marketName: string) => {
    // Generate 30 days of hourly funding data
    const entries = [];
    const now = new Date("2026-03-22").getTime() / 1000;
    const isPositiveMarket = ["1MBONK-PERP", "DOGE-PERP", "SUI-PERP"].includes(marketName);
    const baseApr = isPositiveMarket ? 15 : -5;

    for (let i = 0; i < 30 * 24; i++) {
      const ts = now - i * 3600;
      const noise = (Math.random() - 0.5) * 4;
      const apr = baseApr + noise;
      entries.push({
        slot: 100000 - i,
        ts,
        marketIndex: 0,
        marketName,
        fundingRate: apr / (24 * 365 * 100),
        fundingRateApr: apr,
        oraclePriceTwap: 100,
      });
    }
    return entries;
  }),
}));

import { runBacktest, exportBacktestJson } from "../backtest/engine.js";
import type { BacktestConfig } from "../types.js";

const testConfig: BacktestConfig = {
  startDate: new Date("2026-02-20"),
  endDate: new Date("2026-03-22"),
  initialCapital: 100_000,
  markets: [
    { name: "SOL-PERP", marketIndex: 0, maxWeightPct: 20 },
    { name: "1MBONK-PERP", marketIndex: 1, maxWeightPct: 15 },
    { name: "DOGE-PERP", marketIndex: 2, maxWeightPct: 15 },
  ],
};

describe("runBacktest", () => {
  it("returns valid BacktestOutput shape", async () => {
    const output = await runBacktest(testConfig);

    expect(output.result).toBeDefined();
    expect(output.dailyLog).toBeDefined();
    expect(output.dailyLog.length).toBeGreaterThan(0);

    const r = output.result;
    expect(typeof r.totalReturn).toBe("number");
    expect(typeof r.annualizedReturn).toBe("number");
    expect(typeof r.sharpeRatio).toBe("number");
    expect(typeof r.maxDrawdown).toBe("number");
    expect(typeof r.winRate).toBe("number");
    expect(typeof r.fundingPnl).toBe("number");
    expect(typeof r.lendingPnl).toBe("number");
    expect(typeof r.tradingPnl).toBe("number");
    expect(r.dailyReturns.length).toBeGreaterThan(0);
  });

  it("produces positive lending PnL", async () => {
    const { result } = await runBacktest(testConfig);
    expect(result.lendingPnl).toBeGreaterThan(0);
  });

  it("skips markets with negative funding", async () => {
    const { dailyLog } = await runBacktest(testConfig);
    // SOL-PERP has -5% APR base, should be skipped most days
    for (const day of dailyLog) {
      const solEntry = day.marketBreakdown.find((m) => m.market === "SOL-PERP");
      if (solEntry && solEntry.regime === "active") {
        // If it's active, funding must be above threshold
        expect(solEntry.fundingApr).toBeGreaterThan(0);
      }
    }
  });

  it("caps per-market weight at 30%", async () => {
    const { dailyLog } = await runBacktest(testConfig);
    for (const day of dailyLog) {
      for (const m of day.marketBreakdown) {
        expect(m.weight).toBeLessThanOrEqual(0.3);
      }
    }
  });

  it("max drawdown stays within limits", async () => {
    const { result } = await runBacktest(testConfig);
    expect(result.maxDrawdown).toBeLessThan(5); // Circuit breaker threshold
  });
});

describe("exportBacktestJson", () => {
  it("returns complete dashboard-ready JSON", async () => {
    const output = await runBacktest(testConfig);
    const json = exportBacktestJson(output.result, output.dailyLog, testConfig);

    expect(json.config).toBeDefined();
    expect(json.config.markets).toHaveLength(3);
    expect(json.metrics.totalReturn).toBe(output.result.totalReturn);
    expect(json.equityCurve.length).toBeGreaterThan(0);
    expect(json.marketAttribution.length).toBeGreaterThan(0);
    expect(json.dailyBreakdown.length).toBeGreaterThan(0);

    // Each equity curve point has required fields
    const point = json.equityCurve[0];
    expect(typeof point.date).toBe("string");
    expect(typeof point.equity).toBe("number");
    expect(typeof point.deployedPct).toBe("number");
  });
});
