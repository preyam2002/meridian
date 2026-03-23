import { config } from "../config.js";
import {
  runBacktest,
  exportBacktestJson,
  walkForwardAnalysis,
  compareStrategies,
  computeRollingMetrics,
  type BacktestOutput,
  type StrategyMode,
} from "./engine.js";
import { sortinoRatio, percentile } from "../utils/stats.js";
import type { BacktestConfig, BacktestResult } from "../types.js";
import { writeFileSync } from "fs";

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

// ── Main Advanced Backtest ──

export async function runAdvancedBacktest(): Promise<void> {
  const markets = config.strategy.markets;

  console.log("\n╔══════════════════════════════════════════════╗");
  console.log("║    MERIDIAN — ADVANCED BACKTEST SUITE v2     ║");
  console.log("╚══════════════════════════════════════════════╝\n");

  const baseConfig: BacktestConfig = {
    startDate: new Date("2026-02-20"),
    endDate: new Date("2026-03-22"),
    initialCapital: 100_000,
    markets,
  };

  // ── 1. Strategy Comparison (Conservative / Balanced / Aggressive) ──
  console.log("━━━ 1. STRATEGY COMPARISON ━━━\n");
  const comparison = await compareStrategies(baseConfig);
  console.log("  Mode".padEnd(18) + "Annual %".padEnd(12) + "Sharpe".padEnd(12) + "Drawdown".padEnd(12) + "Win %");
  console.log("  " + "─".repeat(55));
  for (const c of comparison) {
    console.log(
      `  ${c.mode}`.padEnd(18) +
      `${c.annualizedReturn.toFixed(2)}%`.padEnd(12) +
      `${c.sharpeRatio.toFixed(1)}`.padEnd(12) +
      `${c.maxDrawdown.toFixed(3)}%`.padEnd(12) +
      `${c.winRate.toFixed(0)}%`
    );
  }

  // ── 2. Base Backtest (balanced mode) ──
  console.log("\n━━━ 2. BASE BACKTEST — BALANCED (30 days) ━━━\n");
  const base = await runBacktest(baseConfig, "balanced");
  printMetrics("30-Day Balanced", base.result);

  const dailyReturns = base.result.dailyReturns.map((d, i) =>
    i === 0 ? d.cumReturn : d.cumReturn - base.result.dailyReturns[i - 1].cumReturn
  );
  const sortino = sortinoRatio(dailyReturns);
  console.log(`  Sortino Ratio:   ${sortino === Infinity ? "∞" : sortino.toFixed(2)}\n`);

  // ── 3. Walk-Forward Analysis ──
  console.log("━━━ 3. WALK-FORWARD ANALYSIS (60/40 split) ━━━\n");
  const wf = await walkForwardAnalysis(baseConfig, 0.6);
  console.log(`  In-Sample:       ${wf.inSampleDates}`);
  printMetrics("  In-Sample", wf.inSample);
  console.log(`\n  Out-of-Sample:   ${wf.outOfSampleDates}`);
  printMetrics("  Out-of-Sample", wf.outOfSample);
  console.log(`  Overfit Risk:    ${wf.overfit ? "YES — IS Sharpe >> OOS" : "NO — consistent performance"}\n`);

  // ── 4. Hackathon Window ──
  console.log("━━━ 4. HACKATHON WINDOW (Mar 9 - Mar 22) ━━━\n");
  const hackConfig: BacktestConfig = {
    startDate: new Date("2026-03-09"),
    endDate: new Date("2026-03-22"),
    initialCapital: 100_000,
    markets,
  };
  const hack = await runBacktest(hackConfig, "balanced");
  printMetrics("Hackathon Window", hack.result);

  // ── 5. Sensitivity Analysis ──
  console.log("━━━ 5. SENSITIVITY ANALYSIS ━━━\n");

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

  const subsets = [
    { name: "All 8 Markets", markets },
    { name: "Top 3 (BONK,DOGE,SUI)", markets: markets.filter((m) => ["1MBONK-PERP", "DOGE-PERP", "SUI-PERP"].includes(m.name)) },
    { name: "Majors Only (SOL,BTC,ETH)", markets: markets.filter((m) => ["SOL-PERP", "BTC-PERP", "ETH-PERP"].includes(m.name)) },
    { name: "Alts Only", markets: markets.filter((m) => !["SOL-PERP", "BTC-PERP", "ETH-PERP"].includes(m.name)) },
  ];

  console.log("\nMarket Subset Sensitivity:");
  console.log("  Markets".padEnd(30) + "Annual %".padEnd(12) + "Sharpe".padEnd(10) + "Win %");
  console.log("  " + "─".repeat(50));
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

  // ── 6. Monte Carlo Simulation ──
  console.log("\n━━━ 6. MONTE CARLO SIMULATION ━━━\n");

  if (dailyReturns.length >= 5) {
    const mc90 = monteCarlo(dailyReturns, 90, 10_000, 100_000);
    const mc180 = monteCarlo(dailyReturns, 180, 10_000, 100_000);
    const mc365 = monteCarlo(dailyReturns, 365, 10_000, 100_000);

    for (const [label, mc] of [["90-Day", mc90], ["180-Day", mc180], ["365-Day", mc365]] as [string, MonteCarloResult][]) {
      console.log(`${label} Projection (10,000 trials):`);
      console.log(`  Median Return:   ${mc.medianReturn.toFixed(2)}%`);
      console.log(`  5th Percentile:  ${mc.p5Return.toFixed(2)}%`);
      console.log(`  25th Percentile: ${mc.p25Return.toFixed(2)}%`);
      console.log(`  75th Percentile: ${mc.p75Return.toFixed(2)}%`);
      console.log(`  95th Percentile: ${mc.p95Return.toFixed(2)}%`);
      console.log(`  P(positive):     ${(mc.probPositive * 100).toFixed(1)}%`);
      console.log(`  P(>10%):         ${(mc.probAbove10Pct * 100).toFixed(1)}%\n`);
    }
  } else {
    console.log("  Not enough daily data for Monte Carlo (need >= 5 days)");
  }

  // ── 7. Rolling Metrics ──
  console.log("━━━ 7. ROLLING METRICS ━━━\n");
  const rollingInput = base.dailyLog.map((d) => ({
    date: d.date,
    ret: (d.netReturn / (d.equity - d.netReturn)) * 100,
  }));
  const rolling = computeRollingMetrics(rollingInput, 7);
  if (rolling.length > 0) {
    console.log("  7-Day Rolling Window:");
    console.log("  Date".padEnd(16) + "Sharpe".padEnd(12) + "Return %".padEnd(12) + "Vol %");
    console.log("  " + "─".repeat(45));
    for (const r of rolling.slice(-10)) {
      console.log(
        `  ${r.date}`.padEnd(16) +
        `${r.rollingSharpe7d.toFixed(1)}`.padEnd(12) +
        `${r.rollingReturn7d.toFixed(3)}%`.padEnd(12) +
        `${r.rollingVol7d.toFixed(2)}%`
      );
    }
  }

  // ── 8. Regime Breakdown ──
  console.log("\n━━━ 8. REGIME BREAKDOWN ━━━\n");
  const regimeCounts = { "risk-on": 0, "neutral": 0, "risk-off": 0 };
  const regimeReturns = { "risk-on": [] as number[], "neutral": [] as number[], "risk-off": [] as number[] };
  for (const day of base.dailyLog) {
    regimeCounts[day.regimeState]++;
    regimeReturns[day.regimeState].push(day.netReturn);
  }
  console.log("  Regime".padEnd(15) + "Days".padEnd(8) + "Avg Return".padEnd(15) + "Total Return");
  console.log("  " + "─".repeat(45));
  for (const regime of ["risk-on", "neutral", "risk-off"] as const) {
    const rets = regimeReturns[regime];
    const avg = rets.length > 0 ? rets.reduce((s, r) => s + r, 0) / rets.length : 0;
    const total = rets.reduce((s, r) => s + r, 0);
    console.log(
      `  ${regime}`.padEnd(15) +
      `${regimeCounts[regime]}`.padEnd(8) +
      `$${avg.toFixed(2)}/day`.padEnd(15) +
      `$${total.toFixed(2)}`
    );
  }

  // ── 9. Market Activity Heatmap ──
  console.log("\n━━━ 9. MARKET ACTIVITY ━━━\n");
  const marketDays = new Map<string, { active: number; skipped: number; totalPnl: number }>();
  for (const day of base.dailyLog) {
    for (const m of day.marketBreakdown) {
      if (!marketDays.has(m.market)) marketDays.set(m.market, { active: 0, skipped: 0, totalPnl: 0 });
      const entry = marketDays.get(m.market)!;
      if (m.regime === "active") { entry.active++; entry.totalPnl += m.pnl; }
      else entry.skipped++;
    }
  }
  console.log("  Market".padEnd(18) + "Active".padEnd(10) + "Skipped".padEnd(10) + "Activity %".padEnd(14) + "Total PnL");
  console.log("  " + "─".repeat(58));
  for (const [name, data] of [...marketDays.entries()].sort((a, b) => b[1].totalPnl - a[1].totalPnl)) {
    const total = data.active + data.skipped;
    const pct = total > 0 ? (data.active / total) * 100 : 0;
    console.log(
      `  ${name}`.padEnd(18) +
      `${data.active}`.padEnd(10) +
      `${data.skipped}`.padEnd(10) +
      `${pct.toFixed(0)}%`.padEnd(14) +
      `$${data.totalPnl.toFixed(2)}`
    );
  }

  // ── 10. Export Results ──
  console.log("\n━━━ 10. EXPORT ━━━\n");
  const json = exportBacktestJson(base.result, base.dailyLog, baseConfig);

  const enriched = {
    ...json,
    monteCarlo: dailyReturns.length >= 5 ? {
      "90d": monteCarlo(dailyReturns, 90, 10_000, 100_000),
      "180d": monteCarlo(dailyReturns, 180, 10_000, 100_000),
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
    strategyComparison: comparison,
    walkForward: {
      inSampleDates: wf.inSampleDates,
      outOfSampleDates: wf.outOfSampleDates,
      inSample: { annualizedReturn: wf.inSample.annualizedReturn, sharpe: wf.inSample.sharpeRatio, maxDrawdown: wf.inSample.maxDrawdown },
      outOfSample: { annualizedReturn: wf.outOfSample.annualizedReturn, sharpe: wf.outOfSample.sharpeRatio, maxDrawdown: wf.outOfSample.maxDrawdown },
      overfit: wf.overfit,
    },
    rollingMetrics: rolling,
    regimeBreakdown: {
      counts: regimeCounts,
      returns: Object.fromEntries(
        Object.entries(regimeReturns).map(([k, v]) => [k, { total: v.reduce((s, r) => s + r, 0), avgDaily: v.length > 0 ? v.reduce((s, r) => s + r, 0) / v.length : 0 }])
      ),
    },
    marketActivity: Object.fromEntries(marketDays),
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
  console.log("Updated public/backtest.json (full enriched data)");

  console.log("\n══════════════════════════════════════════════\n");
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
