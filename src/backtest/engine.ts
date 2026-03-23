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

function median(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export interface MarketDayPnl {
  market: string;
  fundingApr: number;
  weight: number;
  pnl: number;
  regime: "active" | "skipped";
  momentum: number;
  volatility: number;
}

export interface SimDay {
  date: string;
  equity: number;
  fundingPnl: number;
  lendingPnl: number;
  tradingCosts: number;
  netReturn: number;
  deployedPct: number;
  marketBreakdown: MarketDayPnl[];
  regimeState: "risk-on" | "neutral" | "risk-off";
  dynamicThreshold: number;
}

export interface BacktestOutput {
  result: BacktestResult;
  dailyLog: SimDay[];
}

// ── Strategy Modes ──

export type StrategyMode = "conservative" | "balanced" | "aggressive";

export interface StrategyParams {
  mode: StrategyMode;
  lendingRate: number;
  tradingCostBps: number;
  minFundingAprThreshold: number;
  lookbackDays: number;
  momentumWindow: number;
  volatilityScaling: boolean;
  dynamicThreshold: boolean;
  maxDeploymentRatio: number;
  kellyFraction: number;
}

const STRATEGY_PRESETS: Record<StrategyMode, StrategyParams> = {
  conservative: {
    mode: "conservative",
    lendingRate: 0.06,
    tradingCostBps: 2,
    minFundingAprThreshold: 5,
    lookbackDays: 7,
    momentumWindow: 3,
    volatilityScaling: true,
    dynamicThreshold: false,
    maxDeploymentRatio: 0.5,
    kellyFraction: 0.25,
  },
  balanced: {
    mode: "balanced",
    lendingRate: 0.06,
    tradingCostBps: 2,
    minFundingAprThreshold: 3,
    lookbackDays: 7,
    momentumWindow: 3,
    volatilityScaling: true,
    dynamicThreshold: true,
    maxDeploymentRatio: 0.7,
    kellyFraction: 0.5,
  },
  aggressive: {
    mode: "aggressive",
    lendingRate: 0.06,
    tradingCostBps: 2,
    minFundingAprThreshold: 1,
    lookbackDays: 5,
    momentumWindow: 2,
    volatilityScaling: true,
    dynamicThreshold: true,
    maxDeploymentRatio: 0.9,
    kellyFraction: 0.75,
  },
};

export function getStrategyParams(mode: StrategyMode = "balanced"): StrategyParams {
  return { ...STRATEGY_PRESETS[mode] };
}

/** Fetch and organize funding data into daily buckets */
export async function fetchBacktestData(cfg: BacktestConfig) {
  const allRates = new Map<string, FundingRateEntry[]>();
  for (const market of cfg.markets) {
    const rates = await fetchFundingRates(market.name);
    allRates.set(market.name, rates);
  }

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

  const dates = [...dailyRates.keys()].sort();
  return { allRates, dailyRates, dates };
}

/** Core simulation engine — extracted for reuse in walk-forward */
export function simulateStrategy(
  cfg: BacktestConfig,
  dailyRates: Map<string, Map<string, FundingRateEntry[]>>,
  filteredDates: string[],
  params: StrategyParams = getStrategyParams("balanced"),
): { result: BacktestResult; dailyLog: SimDay[]; dailyReturns: number[] } {
  let equity = cfg.initialCapital;
  let peakEquity = equity;
  let maxDrawdown = 0;
  const dailyResults: SimDay[] = [];
  const dailyReturns: number[] = [];

  const { lendingRate, tradingCostBps, lookbackDays, momentumWindow, volatilityScaling, dynamicThreshold, maxDeploymentRatio, kellyFraction } = params;
  let minThreshold = params.minFundingAprThreshold;

  // Rolling state per market
  const rollingFunding = new Map<string, number[]>();
  for (const m of cfg.markets) rollingFunding.set(m.name, []);

  // Previous day weights for turnover calculation
  let prevWeights = new Map<string, number>();

  for (const date of filteredDates) {
    const dayMap = dailyRates.get(date)!;
    let dayFundingPnl = 0;
    let deployedWeight = 0;
    const marketBreakdown: MarketDayPnl[] = [];
    const currentWeights = new Map<string, number>();

    // Dynamic threshold: use cross-market median if enabled
    if (dynamicThreshold) {
      const allDayFunding: number[] = [];
      for (const market of cfg.markets) {
        const rates = dayMap.get(market.name) ?? [];
        if (rates.length > 0) {
          const avg = mean(rates.map((r) => r.fundingRateApr));
          if (avg > 0) allDayFunding.push(avg);
        }
      }
      if (allDayFunding.length >= 3) {
        // Threshold = max(static floor, 50th percentile of positive rates * 0.3)
        const dynamicFloor = median(allDayFunding) * 0.3;
        minThreshold = Math.max(params.minFundingAprThreshold, dynamicFloor);
      }
    }

    // Detect overall regime from aggregate funding
    const allAvgRates: number[] = [];
    for (const market of cfg.markets) {
      const rates = dayMap.get(market.name) ?? [];
      if (rates.length > 0) allAvgRates.push(mean(rates.map((r) => r.fundingRateApr)));
    }
    const avgFunding = mean(allAvgRates);
    const regimeState: SimDay["regimeState"] = avgFunding > 10 ? "risk-on" : avgFunding > 0 ? "neutral" : "risk-off";

    // Regime-based deployment cap
    let regimeDeployment = maxDeploymentRatio;
    if (regimeState === "risk-off") regimeDeployment *= 0.5;
    else if (regimeState === "risk-on") regimeDeployment = Math.min(regimeDeployment * 1.2, 0.95);

    // Per-market signal generation
    for (const market of cfg.markets) {
      const rates = dayMap.get(market.name) ?? [];
      if (rates.length === 0) {
        marketBreakdown.push({ market: market.name, fundingApr: 0, weight: 0, pnl: 0, regime: "skipped", momentum: 0, volatility: 0 });
        continue;
      }

      const avgDailyFundingApr = mean(rates.map((r) => r.fundingRateApr));

      // Update rolling history
      const history = rollingFunding.get(market.name)!;
      history.push(avgDailyFundingApr);
      if (history.length > lookbackDays) history.shift();

      // Momentum: is funding trending up over the last N days?
      const momentum = history.length >= momentumWindow
        ? mean(history.slice(-momentumWindow)) - mean(history.slice(0, Math.max(1, history.length - momentumWindow)))
        : 0;

      // Volatility of recent funding
      const recentVol = stddev(history);

      // Skip: below threshold OR negative momentum (funding trending down)
      if (avgDailyFundingApr < minThreshold) {
        marketBreakdown.push({ market: market.name, fundingApr: avgDailyFundingApr, weight: 0, pnl: 0, regime: "skipped", momentum, volatility: recentVol });
        continue;
      }

      // Momentum filter: require non-negative momentum (funding not deteriorating)
      if (momentum < -2 && history.length >= momentumWindow) {
        marketBreakdown.push({ market: market.name, fundingApr: avgDailyFundingApr, weight: 0, pnl: 0, regime: "skipped", momentum, volatility: recentVol });
        continue;
      }

      // Z-score based conviction
      const rollingMean = mean(history);
      const rollingStd = stddev(history);
      const z = rollingStd > 0 ? (avgDailyFundingApr - rollingMean) / rollingStd : 0;

      // Base weight from Kelly criterion
      const excessReturn = rollingMean - 4; // 4% risk-free
      const variance = rollingStd * rollingStd;
      let weight: number;
      if (excessReturn <= 0 || variance === 0) {
        weight = market.maxWeightPct / 100 * 0.5; // minimum allocation
      } else {
        const kellyRaw = excessReturn / variance;
        weight = Math.min(kellyRaw * kellyFraction, market.maxWeightPct / 100);
      }

      // Z-score conviction scaling
      if (z > 1.5) weight *= 1.3;
      else if (z > 1) weight *= 1.15;
      else if (z < -0.5) weight *= 0.5;

      // Volatility scaling: reduce weight when vol is high
      if (volatilityScaling && recentVol > 0) {
        const volScaler = Math.max(0.3, Math.min(1.0, 10 / recentVol));
        weight *= volScaler;
      }

      // Momentum bonus: increase weight for strong uptrends
      if (momentum > 3) weight *= 1.15;

      // Hard cap
      weight = Math.min(weight, 0.3);

      const positionSize = equity * regimeDeployment * weight;
      const marketPnl = positionSize * (avgDailyFundingApr / 365 / 100);
      dayFundingPnl += marketPnl;
      deployedWeight += weight;
      currentWeights.set(market.name, weight);

      marketBreakdown.push({ market: market.name, fundingApr: avgDailyFundingApr, weight, pnl: marketPnl, regime: "active", momentum, volatility: recentVol });
    }

    // Turnover cost: additional cost when positions change
    let turnoverCost = 0;
    for (const [name, w] of currentWeights) {
      const prevW = prevWeights.get(name) ?? 0;
      turnoverCost += Math.abs(w - prevW) * equity * (tradingCostBps / 10000);
    }
    for (const [name, prevW] of prevWeights) {
      if (!currentWeights.has(name)) {
        turnoverCost += prevW * equity * (tradingCostBps / 10000);
      }
    }
    prevWeights = currentWeights;

    // Lending yield on full capital
    const dayLendingPnl = equity * (lendingRate / 365);

    // Trading costs: base + turnover
    const dayTradingCosts = equity * deployedWeight * (tradingCostBps / 10000) + turnoverCost;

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
      regimeState,
      dynamicThreshold: minThreshold,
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

  return { result, dailyLog: dailyResults, dailyReturns };
}

/** Simulate the Meridian strategy over historical funding rate data */
export async function runBacktest(
  cfg: BacktestConfig,
  strategyMode: StrategyMode = "balanced",
): Promise<BacktestOutput> {
  logger.info("Starting backtest", {
    start: cfg.startDate.toISOString(),
    end: cfg.endDate.toISOString(),
    capital: cfg.initialCapital,
    markets: cfg.markets.map((m) => m.name),
  });

  const { dailyRates, dates } = await fetchBacktestData(cfg);

  const startStr = cfg.startDate.toISOString().split("T")[0];
  const endStr = cfg.endDate.toISOString().split("T")[0];
  const filteredDates = dates.filter((d) => d >= startStr && d <= endStr);

  if (filteredDates.length === 0) {
    logger.warn("No data in backtest range, using all available data");
    filteredDates.push(...dates);
  }

  const params = getStrategyParams(strategyMode);
  const { result, dailyLog } = simulateStrategy(cfg, dailyRates, filteredDates, params);
  return { result, dailyLog };
}

// ── Walk-Forward Analysis ──

export interface WalkForwardResult {
  inSample: BacktestResult;
  outOfSample: BacktestResult;
  inSampleDates: string;
  outOfSampleDates: string;
  overfit: boolean; // IS Sharpe significantly better than OOS
}

/** Run walk-forward analysis: train on first N%, test on remaining */
export async function walkForwardAnalysis(
  cfg: BacktestConfig,
  splitPct: number = 0.6,
): Promise<WalkForwardResult> {
  const { dailyRates, dates } = await fetchBacktestData(cfg);
  const startStr = cfg.startDate.toISOString().split("T")[0];
  const endStr = cfg.endDate.toISOString().split("T")[0];
  const filteredDates = dates.filter((d) => d >= startStr && d <= endStr);

  const splitIdx = Math.floor(filteredDates.length * splitPct);
  const inSampleDates = filteredDates.slice(0, splitIdx);
  const outOfSampleDates = filteredDates.slice(splitIdx);

  const params = getStrategyParams("balanced");
  const isSim = simulateStrategy(cfg, dailyRates, inSampleDates, params);
  const oosSim = simulateStrategy(cfg, dailyRates, outOfSampleDates, params);

  const overfit = isSim.result.sharpeRatio > oosSim.result.sharpeRatio * 2;

  return {
    inSample: isSim.result,
    outOfSample: oosSim.result,
    inSampleDates: `${inSampleDates[0]} → ${inSampleDates[inSampleDates.length - 1]}`,
    outOfSampleDates: `${outOfSampleDates[0]} → ${outOfSampleDates[outOfSampleDates.length - 1]}`,
    overfit,
  };
}

// ── Strategy Comparison ──

export interface StrategyComparison {
  mode: StrategyMode;
  annualizedReturn: number;
  sharpeRatio: number;
  maxDrawdown: number;
  winRate: number;
  fundingPnl: number;
  lendingPnl: number;
}

/** Compare all strategy modes side by side */
export async function compareStrategies(
  cfg: BacktestConfig,
): Promise<StrategyComparison[]> {
  const { dailyRates, dates } = await fetchBacktestData(cfg);
  const startStr = cfg.startDate.toISOString().split("T")[0];
  const endStr = cfg.endDate.toISOString().split("T")[0];
  const filteredDates = dates.filter((d) => d >= startStr && d <= endStr);
  if (filteredDates.length === 0) filteredDates.push(...dates);

  const modes: StrategyMode[] = ["conservative", "balanced", "aggressive"];
  const results: StrategyComparison[] = [];

  for (const mode of modes) {
    const params = getStrategyParams(mode);
    const { result } = simulateStrategy(cfg, dailyRates, filteredDates, params);
    results.push({
      mode,
      annualizedReturn: result.annualizedReturn,
      sharpeRatio: result.sharpeRatio,
      maxDrawdown: result.maxDrawdown,
      winRate: result.winRate,
      fundingPnl: result.fundingPnl,
      lendingPnl: result.lendingPnl,
    });
  }

  return results;
}

// ── Rolling Metrics ──

export interface RollingMetric {
  date: string;
  rollingSharpe7d: number;
  rollingReturn7d: number;
  rollingVol7d: number;
}

export function computeRollingMetrics(dailyReturns: { date: string; ret: number }[], window: number = 7): RollingMetric[] {
  const metrics: RollingMetric[] = [];
  for (let i = window - 1; i < dailyReturns.length; i++) {
    const slice = dailyReturns.slice(i - window + 1, i + 1);
    const rets = slice.map((d) => d.ret);
    const avg = mean(rets);
    const vol = stddev(rets);
    metrics.push({
      date: dailyReturns[i].date,
      rollingSharpe7d: vol > 0 ? (avg / vol) * Math.sqrt(365) : 0,
      rollingReturn7d: rets.reduce((s, r) => s + r, 0),
      rollingVol7d: vol * Math.sqrt(365),
    });
  }
  return metrics;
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
      regime: d.regimeState,
      threshold: Number(d.dynamicThreshold.toFixed(2)),
      markets: d.marketBreakdown.map((m) => ({
        name: m.market,
        apr: Number(m.fundingApr.toFixed(2)),
        weight: Number((m.weight * 100).toFixed(1)),
        pnl: Number(m.pnl.toFixed(2)),
        status: m.regime,
        momentum: Number(m.momentum.toFixed(2)),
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
