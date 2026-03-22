import { config } from "../config.js";
import { runBacktest, printBacktestResults, exportBacktestJson } from "./engine.js";
import type { BacktestConfig } from "../types.js";
import { writeFileSync } from "fs";

async function main() {
  // Full 30-day backtest
  const fullConfig: BacktestConfig = {
    startDate: new Date("2026-02-20"),
    endDate: new Date("2026-03-22"),
    initialCapital: 100_000,
    markets: config.strategy.markets,
  };

  console.log("Running 30-day backtest...\n");
  const full = await runBacktest(fullConfig);
  printBacktestResults(full.result, fullConfig);

  // Export JSON for dashboard
  const json = exportBacktestJson(full.result, full.dailyLog, fullConfig);
  writeFileSync("public/backtest.json", JSON.stringify(json, null, 2));
  console.log("Exported backtest data to public/backtest.json\n");

  // Hackathon window
  const hackConfig: BacktestConfig = {
    startDate: new Date("2026-03-09"),
    endDate: new Date("2026-04-06"),
    initialCapital: 100_000,
    markets: config.strategy.markets,
  };

  console.log("Running hackathon window backtest...\n");
  const hack = await runBacktest(hackConfig);
  printBacktestResults(hack.result, hackConfig);
}

main().catch(console.error);
