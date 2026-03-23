import { describe, it, expect, vi } from "vitest";

// Mock the funding data fetcher to avoid network calls
vi.mock("../data/funding.js", () => ({
  fetchFundingRates: vi.fn(async (marketName: string) => {
    const entries = [];
    const now = new Date("2026-03-22").getTime() / 1000;
    const isPositiveMarket = ["1MBONK-PERP", "DOGE-PERP", "SUI-PERP"].includes(marketName);
    const baseApr = isPositiveMarket ? 15 : 5;

    for (let i = 0; i < 30 * 24; i++) {
      const ts = now - i * 3600;
      // Use deterministic "noise" based on index so tests are reproducible
      const noise = Math.sin(i * 0.1 + marketName.length) * 3;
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

import {
  stressTestScenarios,
  drawdownRecovery,
  maxConsecutiveLosses,
  type DrawdownPeriod,
} from "../backtest/stress.js";
import { simulateStrategy, fetchBacktestData, getStrategyParams } from "../backtest/engine.js";
import type { SimDay } from "../backtest/engine.js";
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

// ── Helper: build mock SimDay array from equity values ──

function buildMockDailyLog(equities: number[]): SimDay[] {
  return equities.map((equity, i) => {
    const prev = i > 0 ? equities[i - 1] : equity;
    return {
      date: `2026-03-${String(i + 1).padStart(2, "0")}`,
      equity,
      fundingPnl: 0,
      lendingPnl: 0,
      tradingCosts: 0,
      netReturn: equity - prev,
      deployedPct: 50,
      marketBreakdown: [],
      regimeState: "neutral" as const,
      dynamicThreshold: 3,
    };
  });
}

// ── drawdownRecovery Tests ──

describe("drawdownRecovery", () => {
  it("returns empty for monotonically increasing equity", () => {
    const log = buildMockDailyLog([100, 101, 102, 103, 104, 105]);
    const result = drawdownRecovery(log);
    expect(result).toHaveLength(0);
  });

  it("correctly identifies a V-shaped drawdown", () => {
    // Peak at 110, drops to 100, recovers to 110
    const log = buildMockDailyLog([100, 105, 110, 107, 103, 100, 104, 108, 110]);
    const result = drawdownRecovery(log);
    expect(result.length).toBeGreaterThanOrEqual(1);

    const deepest = result[0];
    expect(deepest.maxDepthPct).toBeCloseTo((10 / 110) * 100, 1);
    expect(deepest.recoveryDate).not.toBeNull();
    expect(deepest.recoveryDays).not.toBeNull();
    expect(deepest.recoveryDays!).toBeGreaterThan(0);
  });

  it("marks ongoing drawdown with null recovery", () => {
    // Peaks at 110 then falls and never recovers
    const log = buildMockDailyLog([100, 105, 110, 108, 106, 104]);
    const result = drawdownRecovery(log);
    expect(result.length).toBe(1);
    expect(result[0].recoveryDate).toBeNull();
    expect(result[0].recoveryDays).toBeNull();
  });

  it("sorts drawdowns by depth descending", () => {
    // Two drawdowns: shallow then deep
    const log = buildMockDailyLog([
      100, 102, 101, 103, // shallow dip from 102 to 101
      110, 105, 100, 112, // deeper dip from 110 to 100
    ]);
    const result = drawdownRecovery(log);
    for (let i = 1; i < result.length; i++) {
      expect(result[i - 1].maxDepthPct).toBeGreaterThanOrEqual(result[i].maxDepthPct);
    }
  });

  it("returns empty for single-day log", () => {
    const log = buildMockDailyLog([100]);
    expect(drawdownRecovery(log)).toHaveLength(0);
  });
});

// ── maxConsecutiveLosses Tests ──

describe("maxConsecutiveLosses", () => {
  it("returns 0 for all-positive days", () => {
    const log = buildMockDailyLog([100, 101, 102, 103, 104]);
    expect(maxConsecutiveLosses(log)).toBe(0);
  });

  it("finds correct streak of consecutive losses", () => {
    // netReturn: 0, +1, -1, -1, -1, +2 => streak of 3
    const log = buildMockDailyLog([100, 101, 100, 99, 98, 100]);
    expect(maxConsecutiveLosses(log)).toBe(3);
  });

  it("handles all-negative days", () => {
    const log = buildMockDailyLog([100, 99, 98, 97, 96]);
    expect(maxConsecutiveLosses(log)).toBe(4);
  });

  it("returns 0 for empty log", () => {
    expect(maxConsecutiveLosses([])).toBe(0);
  });
});

// ── stressTestScenarios Tests ──

describe("stressTestScenarios", () => {
  it("returns results for all 5 scenarios", async () => {
    const results = await stressTestScenarios(testConfig);
    expect(results).toHaveLength(5);
    const names = results.map((r) => r.scenario);
    expect(names).toContain("Funding Flip");
    expect(names).toContain("Sustained Bear");
    expect(names).toContain("Flash Spike");
    expect(names).toContain("High Correlation");
    expect(names).toContain("Volatility Shock");
  });

  it("each scenario has valid BacktestResult metrics", async () => {
    const results = await stressTestScenarios(testConfig);
    for (const s of results) {
      expect(typeof s.result.totalReturn).toBe("number");
      expect(typeof s.result.sharpeRatio).toBe("number");
      expect(typeof s.result.maxDrawdown).toBe("number");
      expect(typeof s.result.winRate).toBe("number");
      expect(s.dailyLog.length).toBeGreaterThan(0);
    }
  });

  it("Sustained Bear scenario has lower returns than baseline", async () => {
    const { dailyRates, dates } = await fetchBacktestData(testConfig);
    const startStr = testConfig.startDate.toISOString().split("T")[0];
    const endStr = testConfig.endDate.toISOString().split("T")[0];
    const filteredDates = dates.filter((d) => d >= startStr && d <= endStr);
    if (filteredDates.length === 0) filteredDates.push(...dates);

    const params = getStrategyParams("balanced");
    const baseline = simulateStrategy(testConfig, dailyRates, filteredDates, params);

    const scenarios = await stressTestScenarios(testConfig);
    const bear = scenarios.find((s) => s.scenario === "Sustained Bear")!;

    // In a sustained bear, all funding is negative, so funding PnL should be
    // much lower. The strategy sits in lending, so total return should be lower.
    expect(bear.result.fundingPnl).toBeLessThanOrEqual(baseline.result.fundingPnl);
  });

  it("Flash Spike scenario daily log contains the spike day", async () => {
    const scenarios = await stressTestScenarios(testConfig);
    const spike = scenarios.find((s) => s.scenario === "Flash Spike")!;
    // The spike day should exist in the daily log with high funding
    const highFundingDays = spike.dailyLog.filter((d) =>
      d.marketBreakdown.some((m) => m.fundingApr >= 45),
    );
    expect(highFundingDays.length).toBeGreaterThanOrEqual(1);
  });
});
