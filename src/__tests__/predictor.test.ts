import { describe, it, expect } from "vitest";
import { predictFundingRate, rankMarketOpportunities } from "../signal/predictor.js";
import type { FundingRateEntry } from "../types.js";

function makeFundingHistory(
  aprs: number[],
  marketName = "TEST-PERP"
): FundingRateEntry[] {
  return aprs.map((apr, i) => ({
    slot: 1000 - i,
    ts: Date.now() / 1000 - i * 3600,
    marketIndex: 0,
    marketName,
    fundingRate: apr / (24 * 365 * 100),
    fundingRateApr: apr,
    oraclePriceTwap: 100,
  }));
}

describe("predictFundingRate", () => {
  it("returns low confidence for short history", () => {
    const history = makeFundingHistory([10, 12, 8]);
    const pred = predictFundingRate(history, "TEST-PERP");
    expect(pred.confidence).toBe(0);
    expect(pred.marketName).toBe("TEST-PERP");
  });

  it("predicts positive for consistently positive funding", () => {
    // 48 hours of 15% APR with some noise
    const aprs = Array.from({ length: 48 }, (_, i) => 15 + Math.sin(i) * 2);
    const history = makeFundingHistory(aprs);
    const pred = predictFundingRate(history, "BONK-PERP");
    expect(pred.predicted8hApr).toBeGreaterThan(5);
    expect(pred.confidence).toBeGreaterThan(0);
  });

  it("predicts negative for consistently negative funding", () => {
    const aprs = Array.from({ length: 48 }, () => -10 + Math.random() * 2);
    const history = makeFundingHistory(aprs);
    const pred = predictFundingRate(history, "SOL-PERP");
    expect(pred.predicted8hApr).toBeLessThan(0);
  });

  it("detects rising trend", () => {
    // Most recent rates (index 0) are high, older rates are low
    // history[0] = latest = 25%, history[47] = oldest = 5%
    const aprs = Array.from({ length: 48 }, (_, i) => 25 - (i / 48) * 20);
    const history = makeFundingHistory(aprs);
    const pred = predictFundingRate(history, "RISING-PERP");
    expect(pred.trend).toBe("rising");
  });

  it("detects falling trend", () => {
    // Most recent rates are low, older rates were high
    const aprs = Array.from({ length: 48 }, (_, i) => 5 + (i / 48) * 20);
    const history = makeFundingHistory(aprs);
    const pred = predictFundingRate(history, "FALLING-PERP");
    expect(pred.trend).toBe("falling");
  });
});

describe("rankMarketOpportunities", () => {
  it("ranks markets by predicted funding * confidence", () => {
    const markets = new Map<string, FundingRateEntry[]>();
    markets.set(
      "HIGH-PERP",
      makeFundingHistory(
        Array.from({ length: 48 }, () => 20 + Math.random()),
        "HIGH-PERP"
      )
    );
    markets.set(
      "LOW-PERP",
      makeFundingHistory(
        Array.from({ length: 48 }, () => 2 + Math.random()),
        "LOW-PERP"
      )
    );
    markets.set(
      "NEG-PERP",
      makeFundingHistory(
        Array.from({ length: 48 }, () => -5 + Math.random()),
        "NEG-PERP"
      )
    );

    const ranked = rankMarketOpportunities(markets);
    expect(ranked[0].marketName).toBe("HIGH-PERP");
    expect(ranked[ranked.length - 1].marketName).toBe("NEG-PERP");
  });

  it("returns predictions for all markets", () => {
    const markets = new Map<string, FundingRateEntry[]>();
    markets.set("A", makeFundingHistory(Array.from({ length: 30 }, () => 10), "A"));
    markets.set("B", makeFundingHistory(Array.from({ length: 30 }, () => 5), "B"));

    const ranked = rankMarketOpportunities(markets);
    expect(ranked).toHaveLength(2);
  });
});

// ── Additional predictor tests ──

describe("predictFundingRate — edge cases", () => {
  it("exactly 24 data points (boundary) produces nonzero confidence", () => {
    const aprs = Array.from({ length: 24 }, () => 10);
    const history = makeFundingHistory(aprs);
    const pred = predictFundingRate(history, "BOUNDARY-PERP");
    expect(pred.confidence).toBeGreaterThan(0);
    expect(pred.marketName).toBe("BOUNDARY-PERP");
  });

  it("23 data points (below boundary) produces zero confidence", () => {
    const aprs = Array.from({ length: 23 }, () => 10);
    const history = makeFundingHistory(aprs);
    const pred = predictFundingRate(history, "SHORT-PERP");
    expect(pred.confidence).toBe(0);
  });

  it("constant data (zero volatility) produces stable trend", () => {
    const aprs = Array.from({ length: 48 }, () => 10);
    const history = makeFundingHistory(aprs);
    const pred = predictFundingRate(history, "FLAT-PERP");
    expect(pred.trend).toBe("stable");
    expect(pred.volatility).toBe(0);
  });

  it("highly volatile data has lower confidence", () => {
    const stable = Array.from({ length: 48 }, () => 10);
    const volatile = Array.from({ length: 48 }, (_, i) => (i % 2 === 0 ? 30 : -10));
    const stablePred = predictFundingRate(makeFundingHistory(stable), "STABLE");
    const volatilePred = predictFundingRate(makeFundingHistory(volatile), "VOLATILE");
    expect(stablePred.confidence).toBeGreaterThan(volatilePred.confidence);
  });

  it("confidence is bounded between 0 and 1", () => {
    const scenarios = [
      Array.from({ length: 48 }, () => 10),
      Array.from({ length: 48 }, (_, i) => (i % 2 === 0 ? 50 : -50)),
      Array.from({ length: 48 }, (_, i) => i * 5),
    ];
    for (const aprs of scenarios) {
      const pred = predictFundingRate(makeFundingHistory(aprs), "TEST");
      expect(pred.confidence).toBeGreaterThanOrEqual(0);
      expect(pred.confidence).toBeLessThanOrEqual(1);
    }
  });

  it("empty history returns default prediction", () => {
    const pred = predictFundingRate([], "EMPTY-PERP");
    expect(pred.predicted8hApr).toBe(0);
    expect(pred.confidence).toBe(0);
    expect(pred.trend).toBe("stable");
  });

  it("single entry returns that rate with zero confidence", () => {
    const history = makeFundingHistory([15]);
    const pred = predictFundingRate(history, "SINGLE-PERP");
    expect(pred.predicted8hApr).toBe(15);
    expect(pred.confidence).toBe(0);
  });
});

describe("rankMarketOpportunities — edge cases", () => {
  it("empty map returns empty array", () => {
    const ranked = rankMarketOpportunities(new Map());
    expect(ranked).toHaveLength(0);
  });

  it("single market returns array of length 1", () => {
    const markets = new Map<string, FundingRateEntry[]>();
    markets.set(
      "ONLY-PERP",
      makeFundingHistory(Array.from({ length: 48 }, () => 10), "ONLY-PERP")
    );
    const ranked = rankMarketOpportunities(markets);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].marketName).toBe("ONLY-PERP");
  });

  it("markets with short history get low ranking", () => {
    const markets = new Map<string, FundingRateEntry[]>();
    markets.set(
      "LONG-PERP",
      makeFundingHistory(Array.from({ length: 48 }, () => 15), "LONG-PERP")
    );
    markets.set(
      "SHORT-PERP",
      makeFundingHistory(Array.from({ length: 5 }, () => 15), "SHORT-PERP")
    );
    const ranked = rankMarketOpportunities(markets);
    // SHORT-PERP has 0 confidence so predicted * confidence = 0, should be last
    expect(ranked[0].marketName).toBe("LONG-PERP");
  });
});
