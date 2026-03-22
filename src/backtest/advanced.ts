import { config } from "../config.js";
import { runBacktest, exportBacktestJson, type BacktestOutput } from "./engine.js";
import { sortinoRatio, percentile } from "../utils/stats.js";
import type { BacktestConfig, BacktestResult } from "../types.js";
import { writeFileSync } from "fs";

// ── Sensitivity Analysis ──

interface SensitivityResult {
  parameter: string;
  values: number[];
  results: { value: number; annualizedReturn: number; sharpe: number; maxDrawdown: number; winRate: number }[];
}

async function sensitivitySweep(
  baseConfig: BacktestConfig,
  paramName: string,
  values: number[],
  applyParam: (cfg: BacktestConfig, val: number) => BacktestConfig
): Promise<SensitivityResult> {
  const results: SensitivityResult["results"] = [];

  for (const val of values) {
    const cfg = applyParam({ ...baseConfig }, val);
    const { result } = await runBacktest(cfg);
    results.push({
      value: val,
      annualizedReturn: result.annualizedReturn,
      sharpe: result.sharpeRatio,
      maxDrawdown: result.maxDrawdown,
      winRate: result.winRate,
    });
  }

  return { parameter: paramName, values, results };
}

// ── Monte Carlo Simulation ──

interface MonteCarloResult {
  trials: number;
  medianReturn: number;
  p5Return: number;
  p25Return: number;
  p75Return: number;
  p95Return: number;
  probPositive: number;
  probAbove10Pct: number;
}

function monteCarlo(
  dailyReturns: number[],
  numDays: number,
  numTrials: number,
  initialCapital: number
): MonteCarloResult {
  const finalReturns: number[] = [];

  for (let trial = 0; trial < numTrials; trial++) {
    let equity = initialCapital;
    for (let day = 0; day < numDays; day++) {
      // Random sample from historical daily returns (bootstrap)
      const idx = Math.floor(Math.random() * dailyReturns.length);
      const dailyReturn = dailyReturns[idx] / 100;
      equity *= 1 + dailyReturn;
    }
    finalReturns.push(((equity - initialCapital) / initialCapital) * 100);
  }

  finalReturns.sort((a, b) => a - b);

  return {
    trials: numTrials,
    medianReturn: percentile(finalReturns, 50),
    p5Return: percentile(finalReturns, 5),
    p25Return: percentile(finalReturns, 25),
    p75Return: percentile(finalReturns, 75),
    p95Return: percentile(finalReturns, 95),
    probPositive: finalReturns.filter((r) => r > 0).length / numTrials,
    probAbove10Pct: finalReturns.filter((r) => r > 10).length / numTrials,
  };
}

// ── Scenario Analysis ──

interface ScenarioResult {
  name: string;
  description: string;
  annualizedReturn: number;
  sharpe: number;
  maxDrawdown: number;
  winRate: number;
}

// ── Main Advanced Backtest ──

export async function runAdvancedBacktest(): Promise<void> {
  const markets = config.strategy.markets;

  console.log("\n╔══════════════════════════════════════════╗");
  console.log("║    MERIDIAN — ADVANCED BACKTEST SUITE    ║");
  console.log("╚══════════════════════════════════════════╝\n");

  // ── 1. Base Backtest ──
  console.log("━━━ 1. BASE BACKTEST (30 days) ━━━\n");
  const baseConfig: BacktestConfig = {
    startDate: new Date("2026-02-20"),
    endDate: new Date("2026-03-22"),
    initialCapital: 100_000,
    markets,
  };
  const base = await runBacktest(baseConfig);
  printMetrics("30-Day Base", base.result);

  // Compute Sortino ratio from daily returns
  const dailyReturns = base.result.dailyReturns.map((d, i) =>
    i === 0 ? d.cumReturn : d.cumReturn - base.result.dailyReturns[i - 1].cumReturn
  );
  const sortino = sortinoRatio(dailyReturns);
  console.log(`  Sortino Ratio:   ${sortino === Infinity ? "∞" : sortino.toFixed(2)}\n`);

  // ── 2. Hackathon Window ──
  console.log("━━━ 2. HACKATHON WINDOW (Mar 9 - Mar 22) ━━━\n");
  const hackConfig: BacktestConfig = {
    startDate: new Date("2026-03-09"),
    endDate: new Date("2026-03-22"),
    initialCapital: 100_000,
    markets,
  };
  const hack = await runBacktest(hackConfig);
  printMetrics("Hackathon Window", hack.result);

  // ── 3. Sensitivity Analysis ──
  console.log("━━━ 3. SENSITIVITY ANALYSIS ━━━\n");

  // Note: we can't easily change backtest engine params externally,
  // so we'll simulate different capital levels and market subsets
  const capitalSizes = [10_000, 50_000, 100_000, 500_000, 1_000_000];
  console.log("Capital Sensitivity:");
  console.log("  Capital".padEnd(15) + "Annual %".padEnd(12) + "Sharpe".padEnd(10) + "Win %");
  console.log("  " + "─".repeat(45));
  for (const cap of capitalSizes) {
    const cfg = { ...baseConfig, initialCapital: cap };
    const { result } = await runBacktest(cfg);
    console.log(
      `  $${(cap / 1000).toFixed(0)}k`.padEnd(15) +
      `${result.annualizedReturn.toFixed(2)}%`.padEnd(12) +
      `${result.sharpeRatio.toFixed(1)}`.padEnd(10) +
      `${result.winRate.toFixed(0)}%`
    );
  }

  // Market subset analysis
  console.log("\nMarket Subset Sensitivity:");
  console.log("  Markets".padEnd(30) + "Annual %".padEnd(12) + "Sharpe".padEnd(10) + "Win %");
  console.log("  " + "─".repeat(50));

  const subsets = [
    { name: "All 8 Markets", markets },
    { name: "Top 3 (BONK,DOGE,SUI)", markets: markets.filter((m) => ["1MBONK-PERP", "DOGE-PERP", "SUI-PERP"].includes(m.name)) },
    { name: "Majors Only (SOL,BTC,ETH)", markets: markets.filter((m) => ["SOL-PERP", "BTC-PERP", "ETH-PERP"].includes(m.name)) },
    { name: "Alts Only", markets: markets.filter((m) => !["SOL-PERP", "BTC-PERP", "ETH-PERP"].includes(m.name)) },
  ];

  for (const subset of subsets) {
    if (subset.markets.length === 0) continue;
    const cfg = { ...baseConfig, markets: subset.markets };
    const { result } = await runBacktest(cfg);
    console.log(
      `  ${subset.name}`.padEnd(30) +
      `${result.annualizedReturn.toFixed(2)}%`.padEnd(12) +
      `${result.sharpeRatio.toFixed(1)}`.padEnd(10) +
      `${result.winRate.toFixed(0)}%`
    );
  }

  // ── 4. Monte Carlo Simulation ──
  console.log("\n━━━ 4. MONTE CARLO SIMULATION ━━━\n");

  if (dailyReturns.length >= 5) {
    const mc90 = monteCarlo(dailyReturns, 90, 10_000, 100_000);
    const mc365 = monteCarlo(dailyReturns, 365, 10_000, 100_000);

    console.log("90-Day Projection (10,000 trials):");
    console.log(`  Median Return:   ${mc90.medianReturn.toFixed(2)}%`);
    console.log(`  5th Percentile:  ${mc90.p5Return.toFixed(2)}%`);
    console.log(`  95th Percentile: ${mc90.p95Return.toFixed(2)}%`);
    console.log(`  P(positive):     ${(mc90.probPositive * 100).toFixed(1)}%`);
    console.log(`  P(>10%):         ${(mc90.probAbove10Pct * 100).toFixed(1)}%`);

    console.log("\n365-Day Projection (10,000 trials):");
    console.log(`  Median Return:   ${mc365.medianReturn.toFixed(2)}%`);
    console.log(`  5th Percentile:  ${mc365.p5Return.toFixed(2)}%`);
    console.log(`  95th Percentile: ${mc365.p95Return.toFixed(2)}%`);
    console.log(`  P(positive):     ${(mc365.probPositive * 100).toFixed(1)}%`);
    console.log(`  P(>10%):         ${(mc365.probAbove10Pct * 100).toFixed(1)}%`);
  } else {
    console.log("  Not enough daily data for Monte Carlo (need >= 5 days)");
  }

  // ── 5. Export Results ──
  console.log("\n━━━ 5. EXPORT ━━━\n");
  const json = exportBacktestJson(base.result, base.dailyLog, baseConfig);

  // Enrich JSON with Monte Carlo + sensitivity data for dashboard
  const enriched = {
    ...json,
    monteCarlo: dailyReturns.length >= 5 ? {
      "90d": monteCarlo(dailyReturns, 90, 10_000, 100_000),
      "365d": monteCarlo(dailyReturns, 365, 10_000, 100_000),
    } : null,
    sensitivity: {
      capital: await Promise.all(capitalSizes.map(async (cap) => {
        const cfg = { ...baseConfig, initialCapital: cap };
        const { result } = await runBacktest(cfg);
        return { capital: cap, annualizedReturn: result.annualizedReturn, sharpe: result.sharpeRatio, winRate: result.winRate };
      })),
      marketSubsets: await Promise.all(subsets.filter(s => s.markets.length > 0).map(async (subset) => {
        const cfg = { ...baseConfig, markets: subset.markets };
        const { result } = await runBacktest(cfg);
        return { name: subset.name, annualizedReturn: result.annualizedReturn, sharpe: result.sharpeRatio, winRate: result.winRate };
      })),
    },
    hackathonWindow: {
      totalReturn: hack.result.totalReturn,
      annualizedReturn: hack.result.annualizedReturn,
      sharpeRatio: hack.result.sharpeRatio,
      maxDrawdown: hack.result.maxDrawdown,
      winRate: hack.result.winRate,
    },
    sortino: sortino === Infinity ? "Infinity" : sortino,
  };

  writeFileSync("public/backtest.json", JSON.stringify(enriched, null, 2));
  console.log("Updated public/backtest.json (with Monte Carlo + sensitivity data)");

  console.log("\n══════════════════════════════════════════\n");
}

function printMetrics(label: string, r: BacktestResult): void {
  console.log(`  ${label}:`);
  console.log(`  Total Return:    ${r.totalReturn.toFixed(3)}%`);
  console.log(`  Annualized:      ${r.annualizedReturn.toFixed(2)}%`);
  console.log(`  Sharpe Ratio:    ${r.sharpeRatio.toFixed(2)}`);
  console.log(`  Max Drawdown:    ${r.maxDrawdown.toFixed(3)}%`);
  console.log(`  Win Rate:        ${r.winRate.toFixed(1)}%`);
  console.log(`  Funding PnL:     $${r.fundingPnl.toFixed(2)}`);
  console.log(`  Lending PnL:     $${r.lendingPnl.toFixed(2)}`);
  console.log(`  Trading Costs:   $${Math.abs(r.tradingPnl).toFixed(2)}`);
}

// Direct execution
runAdvancedBacktest().catch(console.error);
