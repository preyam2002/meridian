import { config } from "../config.js";
import { runBacktest, printBacktestResults } from "./engine.js";
import type { BacktestConfig } from "../types.js";

async function main() {
  // Full 30-day backtest (all available Drift data)
  const fullConfig: BacktestConfig = {
    startDate: new Date("2026-02-20"), // 30 days of data
    endDate: new Date("2026-03-22"),
    initialCapital: 100_000,
    markets: config.strategy.markets,
  };

  console.log("Running 30-day backtest...\n");
  const fullResult = await runBacktest(fullConfig);
  printBacktestResults(fullResult, fullConfig);

  // Hackathon window backtest
  const hackConfig: BacktestConfig = {
    startDate: new Date("2026-03-09"),
    endDate: new Date("2026-04-06"),
    initialCapital: 100_000,
    markets: config.strategy.markets,
  };

  console.log("Running hackathon window backtest...\n");
  const hackResult = await runBacktest(hackConfig);
  printBacktestResults(hackResult, hackConfig);
}

main().catch(console.error);
