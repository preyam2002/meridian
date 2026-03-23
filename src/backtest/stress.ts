import type { BacktestConfig, BacktestResult, FundingRateEntry } from "../types.js";
import { config } from "../config.js";
import {
  fetchBacktestData,
  simulateStrategy,
  getStrategyParams,
  type SimDay,
} from "./engine.js";

// ── Types ──

export interface DrawdownPeriod {
  startDate: string;
  troughDate: string;
  recoveryDate: string | null; // null if not yet recovered
  maxDepthPct: number;
  durationDays: number;
  recoveryDays: number | null;
}

export interface StressScenarioResult {
  scenario: string;
  description: string;
  result: BacktestResult;
  dailyLog: SimDay[];
}

// ── Helpers ──

function cloneDailyRates(
  original: Map<string, Map<string, FundingRateEntry[]>>,
): Map<string, Map<string, FundingRateEntry[]>> {
  const clone = new Map<string, Map<string, FundingRateEntry[]>>();
  for (const [date, marketMap] of original) {
    const marketClone = new Map<string, FundingRateEntry[]>();
    for (const [market, entries] of marketMap) {
      marketClone.set(
        market,
        entries.map((e) => ({ ...e })),
      );
    }
    clone.set(date, marketClone);
  }
  return clone;
}

// ── 1. Stress Test Scenarios ──

export async function stressTestScenarios(
  cfg: BacktestConfig,
): Promise<StressScenarioResult[]> {
  const { dailyRates, dates } = await fetchBacktestData(cfg);
  const startStr = cfg.startDate.toISOString().split("T")[0];
  const endStr = cfg.endDate.toISOString().split("T")[0];
  const filteredDates = dates.filter((d) => d >= startStr && d <= endStr);
  if (filteredDates.length === 0) filteredDates.push(...dates);

  const params = getStrategyParams("balanced");
  const results: StressScenarioResult[] = [];

  // --- Scenario A: Funding Flip ---
  {
    const modified = cloneDailyRates(dailyRates);
    const last7 = filteredDates.slice(-7);
    for (const date of last7) {
      const dayMap = modified.get(date);
      if (!dayMap) continue;
      for (const [, entries] of dayMap) {
        for (const entry of entries) {
          if (entry.fundingRateApr > 0) {
            entry.fundingRateApr = -entry.fundingRateApr;
            entry.fundingRate = -entry.fundingRate;
          }
        }
      }
    }
    const sim = simulateStrategy(cfg, modified, filteredDates, params);
    results.push({
      scenario: "Funding Flip",
      description: "Positive funding flipped to negative for last 7 days",
      result: sim.result,
      dailyLog: sim.dailyLog,
    });
  }

  // --- Scenario B: Sustained Bear ---
  {
    const modified = cloneDailyRates(dailyRates);
    for (const [, dayMap] of modified) {
      for (const [, entries] of dayMap) {
        for (const entry of entries) {
          entry.fundingRateApr = -Math.abs(entry.fundingRateApr);
          entry.fundingRate = -Math.abs(entry.fundingRate);
        }
      }
    }
    const sim = simulateStrategy(cfg, modified, filteredDates, params);
    results.push({
      scenario: "Sustained Bear",
      description: "All funding rates inverted (pure bear market)",
      result: sim.result,
      dailyLog: sim.dailyLog,
    });
  }

  // --- Scenario C: Flash Spike ---
  {
    const modified = cloneDailyRates(dailyRates);
    // Pick a day in the middle of the period for the spike
    const midIdx = Math.floor(filteredDates.length / 2);
    const spikeDate = filteredDates[midIdx];
    const dayMap = modified.get(spikeDate);
    if (dayMap) {
      for (const [, entries] of dayMap) {
        for (const entry of entries) {
          entry.fundingRateApr = 50;
          entry.fundingRate = 50 / (24 * 365 * 100);
        }
      }
    }
    const sim = simulateStrategy(cfg, modified, filteredDates, params);
    results.push({
      scenario: "Flash Spike",
      description: "All markets spike to 50% APR for one day",
      result: sim.result,
      dailyLog: sim.dailyLog,
    });
  }

  // --- Scenario D: High Correlation ---
  {
    const modified = cloneDailyRates(dailyRates);
    for (const [, dayMap] of modified) {
      // Use the first market's rates as the template for all markets
      let templateEntries: FundingRateEntry[] | undefined;
      for (const [, entries] of dayMap) {
        if (entries.length > 0) {
          templateEntries = entries;
          break;
        }
      }
      if (!templateEntries) continue;
      for (const [marketName, entries] of dayMap) {
        for (let i = 0; i < entries.length; i++) {
          const tmpl = templateEntries[i % templateEntries.length];
          entries[i].fundingRateApr = tmpl.fundingRateApr;
          entries[i].fundingRate = tmpl.fundingRate;
        }
      }
    }
    const sim = simulateStrategy(cfg, modified, filteredDates, params);
    results.push({
      scenario: "High Correlation",
      description: "All markets have identical funding rates (perfect correlation)",
      result: sim.result,
      dailyLog: sim.dailyLog,
    });
  }

  // --- Scenario E: Volatility Shock ---
  {
    const modified = cloneDailyRates(dailyRates);
    const last10 = filteredDates.slice(-10);
    for (const date of last10) {
      const dayMap = modified.get(date);
      if (!dayMap) continue;
      for (const [, entries] of dayMap) {
        // Compute mean for the day's entries in this market, then scale deviations by 3x
        const aprValues = entries.map((e) => e.fundingRateApr);
        const dayMean =
          aprValues.length > 0
            ? aprValues.reduce((a, b) => a + b, 0) / aprValues.length
            : 0;
        for (const entry of entries) {
          const deviation = entry.fundingRateApr - dayMean;
          entry.fundingRateApr = dayMean + deviation * 3;
          entry.fundingRate = entry.fundingRateApr / (24 * 365 * 100);
        }
      }
    }
    const sim = simulateStrategy(cfg, modified, filteredDates, params);
    results.push({
      scenario: "Volatility Shock",
      description: "Funding rate volatility 3x for last 10 days",
      result: sim.result,
      dailyLog: sim.dailyLog,
    });
  }

  return results;
}

// ── 2. Drawdown Recovery Analysis ──

export function drawdownRecovery(dailyLog: SimDay[]): DrawdownPeriod[] {
  if (dailyLog.length === 0) return [];

  const periods: DrawdownPeriod[] = [];
  let peak = dailyLog[0].equity;
  let peakIdx = 0;
  let inDrawdown = false;
  let troughEquity = peak;
  let troughIdx = 0;

  for (let i = 0; i < dailyLog.length; i++) {
    const eq = dailyLog[i].equity;

    if (eq >= peak) {
      // If we were in a drawdown and just recovered
      if (inDrawdown) {
        const depthPct = ((peak - troughEquity) / peak) * 100;
        periods.push({
          startDate: dailyLog[peakIdx].date,
          troughDate: dailyLog[troughIdx].date,
          recoveryDate: dailyLog[i].date,
          maxDepthPct: depthPct,
          durationDays: i - peakIdx,
          recoveryDays: i - troughIdx,
        });
        inDrawdown = false;
      }
      peak = eq;
      peakIdx = i;
      troughEquity = eq;
      troughIdx = i;
    } else {
      // Below previous peak
      if (!inDrawdown) {
        inDrawdown = true;
        troughEquity = eq;
        troughIdx = i;
      }
      if (eq < troughEquity) {
        troughEquity = eq;
        troughIdx = i;
      }
    }
  }

  // Handle ongoing drawdown (never recovered)
  if (inDrawdown) {
    const depthPct = ((peak - troughEquity) / peak) * 100;
    periods.push({
      startDate: dailyLog[peakIdx].date,
      troughDate: dailyLog[troughIdx].date,
      recoveryDate: null,
      maxDepthPct: depthPct,
      durationDays: dailyLog.length - 1 - peakIdx,
      recoveryDays: null,
    });
  }

  // Sort by depth descending
  return periods.sort((a, b) => b.maxDepthPct - a.maxDepthPct);
}

// ── 3. Max Consecutive Losses ──

export function maxConsecutiveLosses(dailyLog: SimDay[]): number {
  let maxStreak = 0;
  let currentStreak = 0;

  for (const day of dailyLog) {
    if (day.netReturn < 0) {
      currentStreak++;
      if (currentStreak > maxStreak) maxStreak = currentStreak;
    } else {
      currentStreak = 0;
    }
  }

  return maxStreak;
}

// ── 4. CLI Output ──

export async function runStressTests(): Promise<void> {
  const markets = config.strategy.markets;

  console.log("\n======================================================");
  console.log("  MERIDIAN -- STRESS TEST & DRAWDOWN ANALYSIS");
  console.log("======================================================\n");

  const baseConfig: BacktestConfig = {
    startDate: new Date("2026-02-20"),
    endDate: new Date("2026-03-22"),
    initialCapital: 100_000,
    markets,
  };

  // Run baseline first
  console.log("--- BASELINE ---\n");
  const { dailyRates, dates } = await fetchBacktestData(baseConfig);
  const startStr = baseConfig.startDate.toISOString().split("T")[0];
  const endStr = baseConfig.endDate.toISOString().split("T")[0];
  const filteredDates = dates.filter((d) => d >= startStr && d <= endStr);
  if (filteredDates.length === 0) filteredDates.push(...dates);

  const params = getStrategyParams("balanced");
  const baseline = simulateStrategy(baseConfig, dailyRates, filteredDates, params);

  console.log(`  Annualized Return: ${baseline.result.annualizedReturn.toFixed(2)}%`);
  console.log(`  Sharpe Ratio:      ${baseline.result.sharpeRatio.toFixed(2)}`);
  console.log(`  Max Drawdown:      ${baseline.result.maxDrawdown.toFixed(3)}%`);
  console.log(`  Win Rate:          ${baseline.result.winRate.toFixed(1)}%`);

  // Run stress scenarios
  console.log("\n--- STRESS SCENARIOS ---\n");
  const scenarios = await stressTestScenarios(baseConfig);

  const hdr =
    "  Scenario".padEnd(24) +
    "Annual %".padEnd(12) +
    "Sharpe".padEnd(10) +
    "Drawdown".padEnd(12) +
    "Win %";
  console.log(hdr);
  console.log("  " + "-".repeat(62));

  for (const s of scenarios) {
    console.log(
      `  ${s.scenario}`.padEnd(24) +
        `${s.result.annualizedReturn.toFixed(2)}%`.padEnd(12) +
        `${s.result.sharpeRatio.toFixed(2)}`.padEnd(10) +
        `${s.result.maxDrawdown.toFixed(3)}%`.padEnd(12) +
        `${s.result.winRate.toFixed(1)}%`,
    );
  }

  // Drawdown recovery analysis on baseline
  console.log("\n--- DRAWDOWN RECOVERY ANALYSIS ---\n");
  const drawdowns = drawdownRecovery(baseline.dailyLog);

  if (drawdowns.length === 0) {
    console.log("  No drawdown periods found (monotonically increasing equity).");
  } else {
    const ddHdr =
      "  Start".padEnd(16) +
      "Trough".padEnd(16) +
      "Recovery".padEnd(16) +
      "Depth %".padEnd(12) +
      "Duration".padEnd(12) +
      "Recovery";
    console.log(ddHdr);
    console.log("  " + "-".repeat(78));

    for (const dd of drawdowns) {
      console.log(
        `  ${dd.startDate}`.padEnd(16) +
          `${dd.troughDate}`.padEnd(16) +
          `${dd.recoveryDate ?? "ongoing"}`.padEnd(16) +
          `${dd.maxDepthPct.toFixed(3)}%`.padEnd(12) +
          `${dd.durationDays}d`.padEnd(12) +
          `${dd.recoveryDays != null ? dd.recoveryDays + "d" : "N/A"}`,
      );
    }
  }

  // Max consecutive losses
  console.log("\n--- CONSECUTIVE LOSS ANALYSIS ---\n");
  const maxLosses = maxConsecutiveLosses(baseline.dailyLog);
  console.log(`  Baseline max consecutive losing days: ${maxLosses}`);

  for (const s of scenarios) {
    const losses = maxConsecutiveLosses(s.dailyLog);
    console.log(`  ${s.scenario.padEnd(22)} max consecutive losing days: ${losses}`);
  }

  console.log("\n======================================================\n");
}

// Direct execution
runStressTests().catch(console.error);
