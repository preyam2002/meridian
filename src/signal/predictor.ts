import { mean, stddev, ewma, percentile } from "../utils/stats.js";
import type { FundingRateEntry } from "../types.js";
import { logger } from "../logger.js";

export interface FundingPrediction {
  marketName: string;
  predicted8hApr: number;
  confidence: number; // 0-1
  trend: "rising" | "falling" | "stable";
  volatility: number;
  percentileRank: number; // current rate vs history 0-100
}

/**
 * Predict next 8-hour funding rate using:
 * 1. EWMA trend extrapolation
 * 2. Mean reversion component
 * 3. Momentum signal
 */
export function predictFundingRate(
  history: FundingRateEntry[],
  marketName: string
): FundingPrediction {
  const rates = history.map((h) => h.fundingRateApr);

  if (rates.length < 24) {
    return {
      marketName,
      predicted8hApr: rates[0] ?? 0,
      confidence: 0,
      trend: "stable",
      volatility: 0,
      percentileRank: 50,
    };
  }

  // EWMA with different decay rates (reverse so oldest→newest for time-forward processing)
  const chronological = [...rates].reverse();
  const fastEwma = ewma(chronological, 0.3); // fast-reacting (recent hours)
  const slowEwma = ewma(chronological, 0.05); // slow (weekly trend)

  const fastLatest = fastEwma[fastEwma.length - 1];
  const slowLatest = slowEwma[slowEwma.length - 1];

  // Trend detection
  const momentum = fastLatest - slowLatest;
  const trend: FundingPrediction["trend"] =
    momentum > 2 ? "rising" : momentum < -2 ? "falling" : "stable";

  // Mean reversion: expect rates to revert to long-term mean
  const longTermMean = mean(rates);
  const currentRate = rates[0];
  const reversion = (longTermMean - currentRate) * 0.15; // 15% reversion speed

  // Combined prediction: 60% EWMA extrapolation + 40% mean reversion
  const ewmaPrediction = fastLatest + momentum * 0.3;
  const predicted8hApr = ewmaPrediction * 0.6 + (currentRate + reversion) * 0.4;

  // Confidence based on recent volatility
  const recentVol = stddev(rates.slice(0, 24));
  const historicalVol = stddev(rates);
  const volRatio = historicalVol > 0 ? recentVol / historicalVol : 1;
  const confidence = Math.max(0, Math.min(1, 1 - volRatio * 0.5));

  // Percentile rank
  const sorted = [...rates].sort((a, b) => a - b);
  const rank = sorted.findIndex((r) => r >= currentRate);
  const percentileRank = rates.length > 0 ? (rank / rates.length) * 100 : 50;

  return {
    marketName,
    predicted8hApr,
    confidence,
    trend,
    volatility: recentVol,
    percentileRank,
  };
}

/** Predict funding rates for multiple markets and rank by opportunity */
export function rankMarketOpportunities(
  marketHistories: Map<string, FundingRateEntry[]>
): FundingPrediction[] {
  const predictions: FundingPrediction[] = [];

  for (const [name, history] of marketHistories) {
    predictions.push(predictFundingRate(history, name));
  }

  // Sort by predicted funding * confidence (expected value)
  predictions.sort(
    (a, b) =>
      b.predicted8hApr * b.confidence - a.predicted8hApr * a.confidence
  );

  logger.info("Funding predictions", {
    predictions: predictions.map((p) => ({
      market: p.marketName,
      predicted: p.predicted8hApr.toFixed(2),
      confidence: p.confidence.toFixed(2),
      trend: p.trend,
    })),
  });

  return predictions;
}
