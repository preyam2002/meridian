import { config } from "../config.js";
import { fetchBacktestData, simulateStrategy, getStrategyParams, type StrategyParams } from "./engine.js";
import type { BacktestConfig } from "../types.js";
import { writeFileSync } from "fs";

// ── Grid Search Parameter Optimizer ──

interface OptimizationResult {
  params: Partial<StrategyParams>;
  annualizedReturn: number;
  sharpeRatio: number;
  maxDrawdown: number;
  winRate: number;
  score: number; // composite score
}

interface OptimizationConfig {
  objective: "sharpe" | "return" | "calmar" | "composite";
  // Grid search ranges
  thresholds: number[];
  kellyFractions: number[];
  momentumWindows: number[];
  deploymentRatios: number[];
}

const DEFAULT_GRID: OptimizationConfig = {
  objective: "composite",
  thresholds: [1, 2, 3, 5, 7, 10],
  kellyFractions: [0.15, 0.25, 0.5, 0.75, 1.0],
  momentumWindows: [2, 3, 5, 7],
  deploymentRatios: [0.4, 0.5, 0.6, 0.7, 0.8, 0.9],
};

function compositeScore(r: OptimizationResult): number {
  // Weighted composite: 40% Sharpe, 30% return, 20% win rate, 10% low drawdown
  const drawdownPenalty = r.maxDrawdown > 0 ? Math.max(0, 1 - r.maxDrawdown / 5) : 1;
  return (
    r.sharpeRatio * 0.4 +
    r.annualizedReturn * 0.3 +
    r.winRate * 0.2 +
    drawdownPenalty * 100 * 0.1
  );
}

export async function optimizeParameters(
  cfg: BacktestConfig,
  grid: OptimizationConfig = DEFAULT_GRID,
): Promise<OptimizationResult[]> {
  console.log("\n╔══════════════════════════════════════════════╗");
  console.log("║     MERIDIAN — PARAMETER OPTIMIZER           ║");
  console.log("╚══════════════════════════════════════════════╝\n");

  const { dailyRates, dates } = await fetchBacktestData(cfg);
  const startStr = cfg.startDate.toISOString().split("T")[0];
  const endStr = cfg.endDate.toISOString().split("T")[0];
  const filteredDates = dates.filter((d) => d >= startStr && d <= endStr);

  if (filteredDates.length === 0) {
    console.log("No data in range");
    return [];
  }

  const totalCombinations =
    grid.thresholds.length *
    grid.kellyFractions.length *
    grid.momentumWindows.length *
    grid.deploymentRatios.length;

  console.log(`Grid search: ${totalCombinations} parameter combinations\n`);

  const results: OptimizationResult[] = [];
  let tested = 0;

  for (const threshold of grid.thresholds) {
    for (const kelly of grid.kellyFractions) {
      for (const momentum of grid.momentumWindows) {
        for (const deployment of grid.deploymentRatios) {
          const params: StrategyParams = {
            ...getStrategyParams("balanced"),
            minFundingAprThreshold: threshold,
            kellyFraction: kelly,
            momentumWindow: momentum,
            maxDeploymentRatio: deployment,
          };

          const { result } = simulateStrategy(cfg, dailyRates, filteredDates, params);

          const entry: OptimizationResult = {
            params: {
              minFundingAprThreshold: threshold,
              kellyFraction: kelly,
              momentumWindow: momentum,
              maxDeploymentRatio: deployment,
            },
            annualizedReturn: result.annualizedReturn,
            sharpeRatio: result.sharpeRatio,
            maxDrawdown: result.maxDrawdown,
            winRate: result.winRate,
            score: 0,
          };
          entry.score = compositeScore(entry);
          results.push(entry);

          tested++;
          if (tested % 100 === 0) {
            process.stdout.write(`  Tested ${tested}/${totalCombinations} combinations...\r`);
          }
        }
      }
    }
  }

  console.log(`\n  Tested ${totalCombinations} combinations\n`);

  // Sort by objective
  if (grid.objective === "sharpe") {
    results.sort((a, b) => b.sharpeRatio - a.sharpeRatio);
  } else if (grid.objective === "return") {
    results.sort((a, b) => b.annualizedReturn - a.annualizedReturn);
  } else if (grid.objective === "calmar") {
    const calmar = (r: OptimizationResult) =>
      r.maxDrawdown > 0 ? r.annualizedReturn / r.maxDrawdown : r.annualizedReturn * 100;
    results.sort((a, b) => calmar(b) - calmar(a));
  } else {
    results.sort((a, b) => b.score - a.score);
  }

  // Print top 20
  console.log("━━━ TOP 20 PARAMETER COMBINATIONS ━━━\n");
  console.log(
    "  #".padEnd(5) +
    "Thr".padEnd(6) +
    "Kelly".padEnd(8) +
    "Mom".padEnd(6) +
    "Deploy".padEnd(9) +
    "Annual%".padEnd(10) +
    "Sharpe".padEnd(10) +
    "DD%".padEnd(8) +
    "Win%".padEnd(8) +
    "Score"
  );
  console.log("  " + "─".repeat(75));

  for (let i = 0; i < Math.min(20, results.length); i++) {
    const r = results[i];
    const p = r.params;
    console.log(
      `  ${i + 1}`.padEnd(5) +
      `${p.minFundingAprThreshold}`.padEnd(6) +
      `${p.kellyFraction?.toFixed(2)}`.padEnd(8) +
      `${p.momentumWindow}`.padEnd(6) +
      `${p.maxDeploymentRatio?.toFixed(1)}`.padEnd(9) +
      `${r.annualizedReturn.toFixed(2)}%`.padEnd(10) +
      `${r.sharpeRatio.toFixed(1)}`.padEnd(10) +
      `${r.maxDrawdown.toFixed(3)}%`.padEnd(8) +
      `${r.winRate.toFixed(0)}%`.padEnd(8) +
      `${r.score.toFixed(1)}`
    );
  }

  // Print parameter distribution analysis
  console.log("\n━━━ PARAMETER IMPORTANCE ━━━\n");

  const top10 = results.slice(0, Math.min(10, results.length));

  // Analyze which parameter values appear most in top results
  const paramAnalysis = {
    threshold: new Map<number, number>(),
    kelly: new Map<number, number>(),
    momentum: new Map<number, number>(),
    deployment: new Map<number, number>(),
  };

  for (const r of top10) {
    const t = r.params.minFundingAprThreshold!;
    const k = r.params.kellyFraction!;
    const m = r.params.momentumWindow!;
    const d = r.params.maxDeploymentRatio!;
    paramAnalysis.threshold.set(t, (paramAnalysis.threshold.get(t) ?? 0) + 1);
    paramAnalysis.kelly.set(k, (paramAnalysis.kelly.get(k) ?? 0) + 1);
    paramAnalysis.momentum.set(m, (paramAnalysis.momentum.get(m) ?? 0) + 1);
    paramAnalysis.deployment.set(d, (paramAnalysis.deployment.get(d) ?? 0) + 1);
  }

  for (const [name, freqs] of Object.entries(paramAnalysis)) {
    const sorted = [...(freqs as Map<number, number>).entries()].sort((a, b) => b[1] - a[1]);
    const best = sorted[0];
    console.log(`  ${name.padEnd(12)} Best: ${best[0]} (in ${best[1]}/${top10.length} top results)`);
  }

  // Export best result
  const best = results[0];
  console.log("\n━━━ OPTIMAL PARAMETERS ━━━\n");
  console.log(`  Threshold:       ${best.params.minFundingAprThreshold}% APR`);
  console.log(`  Kelly Fraction:  ${best.params.kellyFraction}`);
  console.log(`  Momentum Window: ${best.params.momentumWindow} days`);
  console.log(`  Deployment:      ${(best.params.maxDeploymentRatio! * 100).toFixed(0)}%`);
  console.log(`  → Annual Return: ${best.annualizedReturn.toFixed(2)}%`);
  console.log(`  → Sharpe:        ${best.sharpeRatio.toFixed(1)}`);
  console.log(`  → Max Drawdown:  ${best.maxDrawdown.toFixed(3)}%`);
  console.log(`  → Score:         ${best.score.toFixed(1)}`);

  // Export to JSON for dashboard
  writeFileSync(
    "public/optimizer.json",
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        totalCombinations,
        objective: grid.objective,
        bestParams: best.params,
        bestMetrics: {
          annualizedReturn: best.annualizedReturn,
          sharpeRatio: best.sharpeRatio,
          maxDrawdown: best.maxDrawdown,
          winRate: best.winRate,
          score: best.score,
        },
        top20: results.slice(0, 20).map((r) => ({
          params: r.params,
          annualizedReturn: Number(r.annualizedReturn.toFixed(4)),
          sharpeRatio: Number(r.sharpeRatio.toFixed(2)),
          maxDrawdown: Number(r.maxDrawdown.toFixed(4)),
          winRate: Number(r.winRate.toFixed(1)),
          score: Number(r.score.toFixed(2)),
        })),
        paramDistribution: Object.fromEntries(
          Object.entries(paramAnalysis).map(([k, v]) => [
            k,
            Object.fromEntries(v as Map<number, number>),
          ])
        ),
      },
      null,
      2
    )
  );
  console.log("\n  Exported to public/optimizer.json\n");

  return results;
}

// Direct execution
async function main() {
  const markets = config.strategy.markets;
  const cfg: BacktestConfig = {
    startDate: new Date("2026-02-20"),
    endDate: new Date("2026-03-22"),
    initialCapital: 100_000,
    markets,
  };

  await optimizeParameters(cfg);
}

main().catch(console.error);
