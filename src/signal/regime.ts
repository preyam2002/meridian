import { config } from "../config.js";
import type {
  MarketData,
  MarketRegime,
  MarketSignal,
  PortfolioSignal,
  FundingRateEntry,
} from "../types.js";
import { logger } from "../logger.js";

const { regime: regimeConfig, kellyFraction, minFundingRateApr } = config.strategy;

// ── Stats helpers ──

function mean(arr: number[]): number {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

function stddev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, x) => s + (x - m) ** 2, 0) / (arr.length - 1));
}

function zScore(value: number, arr: number[]): number {
  const sd = stddev(arr);
  if (sd === 0) return 0;
  return (value - mean(arr)) / sd;
}

function pearsonCorrelation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  const ma = mean(a.slice(0, n));
  const mb = mean(b.slice(0, n));
  let num = 0,
    da = 0,
    db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const denom = Math.sqrt(da * db);
  return denom === 0 ? 0 : num / denom;
}

// ── Regime detection ──

function detectRegime(history: FundingRateEntry[]): MarketRegime {
  const rates = history.map((h) => h.fundingRateApr);
  if (rates.length < 10) return "neutral";

  const currentRate = rates[0];
  const z = zScore(currentRate, rates);

  if (z > regimeConfig.riskOnZScoreThreshold) return "risk-on";
  if (z < regimeConfig.riskOffZScoreThreshold) return "risk-off";
  return "neutral";
}

// ── Position sizing (modified Kelly) ──

function kellyWeight(fundingRateApr: number, history: FundingRateEntry[]): number {
  const rates = history.map((h) => h.fundingRateApr);
  if (rates.length < 10) return 0;

  const avgRate = mean(rates);
  const sd = stddev(rates);
  if (sd === 0) return 0;

  // Kelly: f* = (mean - riskFreeRate) / variance
  // We use half-Kelly and cap it
  const riskFreeRate = 4; // 4% APR baseline
  const excessReturn = avgRate - riskFreeRate;
  if (excessReturn <= 0) return 0;

  const kelly = excessReturn / (sd * sd);
  return Math.min(kelly * kellyFraction, 1);
}

// ── Cross-market correlation ──

function computeCrossCorrelation(markets: MarketData[]): number {
  if (markets.length < 2) return 0;

  const correlations: number[] = [];
  for (let i = 0; i < markets.length; i++) {
    for (let j = i + 1; j < markets.length; j++) {
      const ratesA = markets[i].fundingHistory.map((h) => h.fundingRate);
      const ratesB = markets[j].fundingHistory.map((h) => h.fundingRate);
      correlations.push(Math.abs(pearsonCorrelation(ratesA, ratesB)));
    }
  }

  return mean(correlations);
}

// ── Main signal generation ──

export function generateSignals(markets: MarketData[]): PortfolioSignal {
  const crossCorrelation = computeCrossCorrelation(markets);

  // Detect overall regime from aggregate signals
  const regimes = markets.map((m) => detectRegime(m.fundingHistory));
  const riskOnCount = regimes.filter((r) => r === "risk-on").length;
  const riskOffCount = regimes.filter((r) => r === "risk-off").length;

  let overallRegime: MarketRegime = "neutral";
  if (riskOffCount >= markets.length / 2) overallRegime = "risk-off";
  else if (riskOnCount >= markets.length / 2) overallRegime = "risk-on";

  // Determine total exposure based on regime + correlation
  let totalExposurePct = 70; // neutral default
  if (overallRegime === "risk-on") totalExposurePct = 90;
  if (overallRegime === "risk-off") totalExposurePct = 30;

  // Reduce exposure if cross-correlation is high (systemic risk)
  if (crossCorrelation > regimeConfig.correlationAlertThreshold) {
    totalExposurePct *= 0.6;
    logger.warn("High cross-market correlation detected", {
      correlation: crossCorrelation.toFixed(3),
    });
  }

  // Generate per-market signals
  const rawSignals: MarketSignal[] = markets.map((m, i) => {
    const rates = m.fundingHistory.map((h) => h.fundingRateApr);
    const fZScore = rates.length >= 10 ? zScore(m.fundingRateApr, rates) : 0;
    const weight = kellyWeight(m.fundingRateApr, m.fundingHistory);
    const marketCfg = config.strategy.markets.find(
      (c) => c.index === m.marketIndex
    );

    return {
      marketIndex: m.marketIndex,
      marketName: m.marketName,
      fundingZScore: fZScore,
      fundingRateApr: m.fundingRateApr,
      weight: m.fundingRateApr < minFundingRateApr ? 0 : weight,
      regime: regimes[i],
    };
  });

  // Normalize weights and apply caps
  const totalRawWeight = rawSignals.reduce((s, sig) => s + sig.weight, 0);
  const marketSignals = rawSignals.map((sig) => {
    const marketCfg = config.strategy.markets.find(
      (c) => c.index === sig.marketIndex
    );
    const maxWeight = (marketCfg?.maxWeightPct ?? 20) / 100;
    const normalizedWeight =
      totalRawWeight > 0 ? sig.weight / totalRawWeight : 0;
    return {
      ...sig,
      weight: Math.min(normalizedWeight, maxWeight),
    };
  });

  // Re-normalize after capping
  const cappedTotal = marketSignals.reduce((s, sig) => s + sig.weight, 0);
  if (cappedTotal > 0 && cappedTotal < 1) {
    const scale = 1 / cappedTotal;
    for (const sig of marketSignals) {
      sig.weight = Math.min(
        sig.weight * scale,
        (config.strategy.markets.find((c) => c.index === sig.marketIndex)
          ?.maxWeightPct ?? 20) / 100
      );
    }
  }

  logger.info("Signals generated", {
    regime: overallRegime,
    exposure: totalExposurePct.toFixed(1),
    correlation: crossCorrelation.toFixed(3),
    signals: marketSignals.map((s) => ({
      market: s.marketName,
      apr: s.fundingRateApr.toFixed(2),
      z: s.fundingZScore.toFixed(2),
      w: s.weight.toFixed(3),
      regime: s.regime,
    })),
  });

  return {
    regime: overallRegime,
    totalExposurePct,
    marketSignals,
    crossCorrelation,
    timestamp: Date.now(),
  };
}
