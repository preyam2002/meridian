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

import { runBacktest, exportBacktestJson, compareStrategies, walkForwardAnalysis, computeRollingMetrics, getStrategyParams } from "../backtest/engine.js";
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

  it("includes regime state and dynamic threshold in daily log", async () => {
    const { dailyLog } = await runBacktest(testConfig);
    for (const day of dailyLog) {
      expect(["risk-on", "neutral", "risk-off"]).toContain(day.regimeState);
      expect(typeof day.dynamicThreshold).toBe("number");
      expect(day.dynamicThreshold).toBeGreaterThanOrEqual(0);
    }
  });

  it("includes momentum in market breakdown", async () => {
    const { dailyLog } = await runBacktest(testConfig);
    for (const day of dailyLog) {
      for (const m of day.marketBreakdown) {
        expect(typeof m.momentum).toBe("number");
        expect(typeof m.volatility).toBe("number");
      }
    }
  });

  it("respects strategy mode parameter", async () => {
    const conservative = await runBacktest(testConfig, "conservative");
    const aggressive = await runBacktest(testConfig, "aggressive");
    // Aggressive should have higher or equal funding PnL (more deployed)
    expect(aggressive.result.fundingPnl).toBeGreaterThanOrEqual(conservative.result.fundingPnl * 0.8);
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

    const point = json.equityCurve[0];
    expect(typeof point.date).toBe("string");
    expect(typeof point.equity).toBe("number");
    expect(typeof point.deployedPct).toBe("number");
  });

  it("includes regime and momentum in daily breakdown", async () => {
    const output = await runBacktest(testConfig);
    const json = exportBacktestJson(output.result, output.dailyLog, testConfig);
    for (const day of json.dailyBreakdown) {
      expect(["risk-on", "neutral", "risk-off"]).toContain(day.regime);
      expect(typeof day.threshold).toBe("number");
      for (const m of day.markets) {
        expect(typeof m.momentum).toBe("number");
        expect(["active", "skipped"]).toContain(m.status);
      }
    }
  });
});

describe("compareStrategies", () => {
  it("returns results for all 3 modes", async () => {
    const results = await compareStrategies(testConfig);
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.mode)).toEqual(["conservative", "balanced", "aggressive"]);
    for (const r of results) {
      expect(typeof r.annualizedReturn).toBe("number");
      expect(typeof r.sharpeRatio).toBe("number");
      expect(r.winRate).toBeGreaterThanOrEqual(0);
      expect(r.winRate).toBeLessThanOrEqual(100);
    }
  });
});

describe("walkForwardAnalysis", () => {
  it("splits data into in-sample and out-of-sample", async () => {
    const wf = await walkForwardAnalysis(testConfig, 0.6);
    expect(wf.inSample).toBeDefined();
    expect(wf.outOfSample).toBeDefined();
    expect(typeof wf.overfit).toBe("boolean");
    expect(wf.inSampleDates).toContain("→");
    expect(wf.outOfSampleDates).toContain("→");
  });
});

describe("computeRollingMetrics", () => {
  it("computes rolling metrics over a window", () => {
    const data = Array.from({ length: 20 }, (_, i) => ({
      date: `2026-03-${String(i + 1).padStart(2, "0")}`,
      ret: 0.02 + Math.sin(i) * 0.01,
    }));
    const metrics = computeRollingMetrics(data, 7);
    expect(metrics.length).toBe(14); // 20 - 7 + 1
    for (const m of metrics) {
      expect(typeof m.rollingSharpe7d).toBe("number");
      expect(typeof m.rollingReturn7d).toBe("number");
      expect(typeof m.rollingVol7d).toBe("number");
    }
  });

  it("returns empty for data shorter than window", () => {
    const data = [{ date: "2026-03-01", ret: 0.01 }];
    const metrics = computeRollingMetrics(data, 7);
    expect(metrics).toHaveLength(0);
  });
});

describe("getStrategyParams", () => {
  it("returns valid params for each mode", () => {
    for (const mode of ["conservative", "balanced", "aggressive"] as const) {
      const p = getStrategyParams(mode);
      expect(p.mode).toBe(mode);
      expect(p.lendingRate).toBeGreaterThan(0);
      expect(p.maxDeploymentRatio).toBeGreaterThan(0);
      expect(p.maxDeploymentRatio).toBeLessThanOrEqual(1);
      expect(p.kellyFraction).toBeGreaterThan(0);
    }
  });

  it("conservative has lower deployment than aggressive", () => {
    const c = getStrategyParams("conservative");
    const a = getStrategyParams("aggressive");
    expect(c.maxDeploymentRatio).toBeLessThan(a.maxDeploymentRatio);
    expect(c.kellyFraction).toBeLessThan(a.kellyFraction);
  });
});
