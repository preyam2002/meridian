import type {
  BacktestConfig,
  BacktestResult,
  FundingRateEntry,
  MarketConfig,
} from "../types.js";
import { fetchFundingRates } from "../data/funding.js";
import { logger } from "../logger.js";

// ── Stats ──

function mean(arr: number[]): number {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

function stddev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, x) => s + (x - m) ** 2, 0) / (arr.length - 1));
}

interface MarketDayPnl {
  market: string;
  fundingApr: number;
  weight: number;
  pnl: number;
  regime: "active" | "skipped";
}

interface SimDay {
  date: string;
  equity: number;
  fundingPnl: number;
  lendingPnl: number;
  tradingCosts: number;
  netReturn: number;
  deployedPct: number;
  marketBreakdown: MarketDayPnl[];
}

export interface BacktestOutput {
  result: BacktestResult;
  dailyLog: SimDay[];
}

/** Simulate the Meridian strategy over historical funding rate data */
export async function runBacktest(
  cfg: BacktestConfig
): Promise<BacktestOutput> {
  logger.info("Starting backtest", {
    start: cfg.startDate.toISOString(),
    end: cfg.endDate.toISOString(),
    capital: cfg.initialCapital,
    markets: cfg.markets.map((m) => m.name),
  });

  // Fetch historical funding rates for all markets
  const allRates = new Map<string, FundingRateEntry[]>();
  for (const market of cfg.markets) {
    const rates = await fetchFundingRates(market.name);
    allRates.set(market.name, rates);
  }

  // Group funding rates by day
  const dailyRates = new Map<string, Map<string, FundingRateEntry[]>>();

  for (const [marketName, rates] of allRates) {
    for (const rate of rates) {
      const date = new Date(rate.ts * 1000).toISOString().split("T")[0];
      if (!dailyRates.has(date)) dailyRates.set(date, new Map());
      const dayMap = dailyRates.get(date)!;
      if (!dayMap.has(marketName)) dayMap.set(marketName, []);
      dayMap.get(marketName)!.push(rate);
    }
  }

  // Sort dates
  const dates = [...dailyRates.keys()].sort();
  const startStr = cfg.startDate.toISOString().split("T")[0];
  const endStr = cfg.endDate.toISOString().split("T")[0];
  const filteredDates = dates.filter((d) => d >= startStr && d <= endStr);

  if (filteredDates.length === 0) {
    logger.warn("No data in backtest range, using all available data");
    filteredDates.push(...dates);
  }

  // Simulate
  let equity = cfg.initialCapital;
  let peakEquity = equity;
  let maxDrawdown = 0;
  const dailyResults: SimDay[] = [];
  const dailyReturns: number[] = [];

  // Strategy params
  const lendingRate = 0.06; // 6% APR on idle + collateral
  const tradingCostBps = 2; // 2bps per rebalance (TWAP execution)
  const minFundingAprThreshold = 3; // Only trade markets with > 3% APR
  const lookbackDays = 7;

  // Track rolling funding history per market for regime detection
  const rollingFunding = new Map<string, number[]>();
  for (const m of cfg.markets) rollingFunding.set(m.name, []);

  for (const date of filteredDates) {
    const dayMap = dailyRates.get(date)!;
    let dayFundingPnl = 0;
    let deployedWeight = 0;
    const marketBreakdown: MarketDayPnl[] = [];

    // Regime-aware position sizing per market
    for (const market of cfg.markets) {
      const rates = dayMap.get(market.name) ?? [];
      if (rates.length === 0) {
        marketBreakdown.push({ market: market.name, fundingApr: 0, weight: 0, pnl: 0, regime: "skipped" });
        continue;
      }

      const avgDailyFundingApr = mean(rates.map((r) => r.fundingRateApr));

      // Update rolling history
      const history = rollingFunding.get(market.name)!;
      history.push(avgDailyFundingApr);
      if (history.length > lookbackDays) history.shift();

      // Regime detection: skip markets with negative or below-threshold funding
      if (avgDailyFundingApr < minFundingAprThreshold) {
        marketBreakdown.push({ market: market.name, fundingApr: avgDailyFundingApr, weight: 0, pnl: 0, regime: "skipped" });
        continue;
      }

      // Adaptive weight: higher funding = higher allocation (capped)
      const rollingMean = mean(history);
      const rollingStd = stddev(history);
      const z = rollingStd > 0 ? (avgDailyFundingApr - rollingMean) / rollingStd : 0;

      // Base weight from config, scaled by conviction
      let weight = market.maxWeightPct / 100;
      if (z > 1) weight *= 1.2; // Strong signal: lean in
      else if (z < -0.5) weight *= 0.5; // Weakening: reduce
      weight = Math.min(weight, 0.3); // Hard cap 30% per market

      const deploymentRatio = 0.7;
      const positionSize = equity * deploymentRatio * weight;

      // Funding PnL (short position earns positive funding)
      const marketPnl = positionSize * (avgDailyFundingApr / 365 / 100);
      dayFundingPnl += marketPnl;
      deployedWeight += weight;

      marketBreakdown.push({ market: market.name, fundingApr: avgDailyFundingApr, weight, pnl: marketPnl, regime: "active" });
    }

    // Lending yield on full capital
    const dayLendingPnl = equity * (lendingRate / 365);

    // Trading costs only on deployed capital
    const dayTradingCosts =
      equity * deployedWeight * (tradingCostBps / 10000);

    const netReturn = dayFundingPnl + dayLendingPnl - dayTradingCosts;
    equity += netReturn;

    // Track drawdown
    if (equity > peakEquity) peakEquity = equity;
    const drawdown = ((peakEquity - equity) / peakEquity) * 100;
    if (drawdown > maxDrawdown) maxDrawdown = drawdown;

    const dailyReturnPct = (netReturn / (equity - netReturn)) * 100;
    dailyReturns.push(dailyReturnPct);

    dailyResults.push({
      date,
      equity,
      fundingPnl: dayFundingPnl,
      lendingPnl: dayLendingPnl,
      tradingCosts: dayTradingCosts,
      netReturn,
      deployedPct: deployedWeight * 100,
      marketBreakdown,
    });
  }

  // Compute metrics
  const totalReturn =
    ((equity - cfg.initialCapital) / cfg.initialCapital) * 100;
  const daysInPeriod = filteredDates.length;
  const annualizedReturn = (totalReturn / daysInPeriod) * 365;

  const avgDailyReturn = mean(dailyReturns);
  const dailyStddev = stddev(dailyReturns);
  const sharpeRatio =
    dailyStddev > 0 ? (avgDailyReturn / dailyStddev) * Math.sqrt(365) : 0;
  const calmarRatio = maxDrawdown > 0 ? annualizedReturn / maxDrawdown : 0;

  const winDays = dailyReturns.filter((r) => r > 0).length;
  const winRate = daysInPeriod > 0 ? (winDays / daysInPeriod) * 100 : 0;

  const totalFundingPnl = dailyResults.reduce((s, d) => s + d.fundingPnl, 0);
  const totalLendingPnl = dailyResults.reduce((s, d) => s + d.lendingPnl, 0);
  const totalTradingCosts = dailyResults.reduce(
    (s, d) => s + d.tradingCosts,
    0
  );

  const result: BacktestResult = {
    totalReturn,
    annualizedReturn,
    sharpeRatio,
    maxDrawdown,
    calmarRatio,
    winRate,
    totalTrades: daysInPeriod * cfg.markets.length,
    dailyReturns: (() => {
      let cumReturn = 0;
      let peak = 0;
      return dailyResults.map((d) => {
        cumReturn += d.netReturn;
        const cumReturnPct = (cumReturn / cfg.initialCapital) * 100;
        if (cumReturnPct > peak) peak = cumReturnPct;
        return {
          date: d.date,
          cumReturn: cumReturnPct,
          drawdown: peak - cumReturnPct,
        };
      });
    })(),
    fundingPnl: totalFundingPnl,
    lendingPnl: totalLendingPnl,
    tradingPnl: -totalTradingCosts,
  };

  return { result, dailyLog: dailyResults };
}

/** Export full backtest data as JSON for dashboard */
export function exportBacktestJson(
  result: BacktestResult,
  dailyLog: SimDay[],
  cfg: BacktestConfig
) {
  // Per-market cumulative PnL
  const marketPnl = new Map<string, number>();
  for (const day of dailyLog) {
    for (const m of day.marketBreakdown) {
      marketPnl.set(m.market, (marketPnl.get(m.market) ?? 0) + m.pnl);
    }
  }

  return {
    config: {
      startDate: cfg.startDate.toISOString().split("T")[0],
      endDate: cfg.endDate.toISOString().split("T")[0],
      initialCapital: cfg.initialCapital,
      markets: cfg.markets.map((m) => m.name),
    },
    metrics: {
      totalReturn: result.totalReturn,
      annualizedReturn: result.annualizedReturn,
      sharpeRatio: result.sharpeRatio,
      maxDrawdown: result.maxDrawdown,
      calmarRatio: result.calmarRatio,
      winRate: result.winRate,
      fundingPnl: result.fundingPnl,
      lendingPnl: result.lendingPnl,
      tradingCosts: Math.abs(result.tradingPnl),
    },
    equityCurve: dailyLog.map((d) => ({
      date: d.date,
      equity: Number(d.equity.toFixed(2)),
      return: Number(d.netReturn.toFixed(2)),
      deployedPct: Number(d.deployedPct.toFixed(1)),
    })),
    marketAttribution: [...marketPnl.entries()]
      .map(([market, pnl]) => ({ market, pnl: Number(pnl.toFixed(2)) }))
      .sort((a, b) => b.pnl - a.pnl),
    dailyBreakdown: dailyLog.map((d) => ({
      date: d.date,
      funding: Number(d.fundingPnl.toFixed(2)),
      lending: Number(d.lendingPnl.toFixed(2)),
      costs: Number(d.tradingCosts.toFixed(2)),
      net: Number(d.netReturn.toFixed(2)),
      markets: d.marketBreakdown
        .filter((m) => m.regime === "active")
        .map((m) => ({
          name: m.market,
          apr: Number(m.fundingApr.toFixed(2)),
          weight: Number((m.weight * 100).toFixed(1)),
          pnl: Number(m.pnl.toFixed(2)),
        })),
    })),
  };
}

/** Pretty-print backtest results */
export function printBacktestResults(
  result: BacktestResult,
  cfg: BacktestConfig
): void {
  console.log("\n══════════════════════════════════════");
  console.log("  MERIDIAN BACKTEST RESULTS");
  console.log("══════════════════════════════════════\n");

  console.log(`Period:          ${cfg.startDate.toISOString().split("T")[0]} → ${cfg.endDate.toISOString().split("T")[0]}`);
  console.log(`Initial Capital: $${cfg.initialCapital.toLocaleString()}`);
  console.log(`Final Capital:   $${(cfg.initialCapital * (1 + result.totalReturn / 100)).toFixed(2)}`);
  console.log();
  console.log("PERFORMANCE:");
  console.log(`  Total Return:    ${result.totalReturn.toFixed(2)}%`);
  console.log(`  Annualized:      ${result.annualizedReturn.toFixed(2)}%`);
  console.log(`  Sharpe Ratio:    ${result.sharpeRatio.toFixed(2)}`);
  console.log(`  Max Drawdown:    ${result.maxDrawdown.toFixed(2)}%`);
  console.log(`  Calmar Ratio:    ${result.calmarRatio.toFixed(2)}`);
  console.log(`  Win Rate:        ${result.winRate.toFixed(1)}%`);
  console.log();
  console.log("P&L BREAKDOWN:");
  console.log(`  Funding PnL:     $${result.fundingPnl.toFixed(2)}`);
  console.log(`  Lending PnL:     $${result.lendingPnl.toFixed(2)}`);
  console.log(`  Trading Costs:   $${Math.abs(result.tradingPnl).toFixed(2)}`);
  console.log();
  console.log("══════════════════════════════════════\n");
}
