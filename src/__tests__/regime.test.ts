import { describe, it, expect } from "vitest";
import { generateSignals } from "../signal/regime.js";
import type { MarketData, FundingRateEntry } from "../types.js";

function makeFundingHistory(
  aprs: number[],
  marketIndex: number,
  marketName: string
): FundingRateEntry[] {
  return aprs.map((apr, i) => ({
    slot: 1000 - i,
    ts: Date.now() / 1000 - i * 3600,
    marketIndex,
    marketName,
    fundingRate: apr / (24 * 365 * 100),
    fundingRateApr: apr,
    oraclePriceTwap: 100,
  }));
}

function makeMarketData(
  marketIndex: number,
  marketName: string,
  fundingRateApr: number,
  historyAprs: number[]
): MarketData {
  return {
    marketIndex,
    marketName,
    price: 100,
    fundingRate: fundingRateApr / (24 * 365 * 100),
    fundingRateApr,
    openInterest: 10_000_000,
    volume24h: 5_000_000,
    fundingHistory: makeFundingHistory(historyAprs, marketIndex, marketName),
  };
}

describe("generateSignals — basic behavior", () => {
  it("returns valid PortfolioSignal shape", () => {
    const markets = [
      makeMarketData(0, "SOL-PERP", 10, Array.from({ length: 48 }, () => 10)),
    ];
    const signal = generateSignals(markets);
    expect(signal.regime).toBeDefined();
    expect(typeof signal.totalExposurePct).toBe("number");
    expect(signal.marketSignals).toHaveLength(1);
    expect(typeof signal.crossCorrelation).toBe("number");
    expect(typeof signal.timestamp).toBe("number");
  });

  it("returns neutral regime for moderate funding rates", () => {
    const rates = Array.from({ length: 48 }, () => 10);
    const markets = [makeMarketData(0, "SOL-PERP", 10, rates)];
    const signal = generateSignals(markets);
    // z-score of 10 against a mean of 10 is 0, which is neutral
    expect(signal.regime).toBe("neutral");
  });
});

describe("generateSignals — empty and minimal inputs", () => {
  it("handles empty market array", () => {
    const signal = generateSignals([]);
    expect(signal.marketSignals).toHaveLength(0);
    expect(signal.crossCorrelation).toBe(0);
    // With 0 markets, riskOffCount (0) >= 0/2 (0) is true, so regime is risk-off
    expect(signal.regime).toBe("risk-off");
  });

  it("single market has zero cross-correlation", () => {
    const markets = [
      makeMarketData(0, "SOL-PERP", 15, Array.from({ length: 48 }, () => 15)),
    ];
    const signal = generateSignals(markets);
    expect(signal.crossCorrelation).toBe(0);
  });
});

describe("generateSignals — weight normalization", () => {
  it("all weights are between 0 and 1", () => {
    const markets = [
      makeMarketData(0, "SOL-PERP", 15, Array.from({ length: 48 }, () => 15)),
      makeMarketData(1, "BTC-PERP", 12, Array.from({ length: 48 }, () => 12)),
    ];
    const signal = generateSignals(markets);
    for (const ms of signal.marketSignals) {
      expect(ms.weight).toBeGreaterThanOrEqual(0);
      expect(ms.weight).toBeLessThanOrEqual(1);
    }
  });

  it("below-minimum funding rate markets get zero weight", () => {
    // minFundingRateApr is 5 from config
    const markets = [
      makeMarketData(0, "SOL-PERP", 2, Array.from({ length: 48 }, () => 2)),
    ];
    const signal = generateSignals(markets);
    expect(signal.marketSignals[0].weight).toBe(0);
  });
});

describe("generateSignals — regime detection", () => {
  it("markets with short history (<10) default to neutral regime", () => {
    const markets = [
      makeMarketData(0, "SOL-PERP", 10, Array.from({ length: 5 }, () => 10)),
    ];
    const signal = generateSignals(markets);
    expect(signal.marketSignals[0].regime).toBe("neutral");
  });

  it("market with funding rate far above mean is risk-on", () => {
    // Create history with low rates, but current rate is very high
    const history = Array.from({ length: 48 }, () => 5);
    const currentRate = 50; // way above mean of 5
    const allRates = [currentRate, ...history.slice(1)];
    const markets = [makeMarketData(0, "SOL-PERP", currentRate, allRates)];
    const signal = generateSignals(markets);
    expect(signal.marketSignals[0].regime).toBe("risk-on");
  });

  it("market with funding rate far below mean is risk-off", () => {
    const history = Array.from({ length: 48 }, () => 20);
    const currentRate = -20;
    const allRates = [currentRate, ...history.slice(1)];
    const markets = [makeMarketData(0, "SOL-PERP", currentRate, allRates)];
    const signal = generateSignals(markets);
    expect(signal.marketSignals[0].regime).toBe("risk-off");
  });
});

describe("generateSignals — cross-correlation impact", () => {
  it("two identical funding histories produce high cross-correlation", () => {
    const rates = Array.from({ length: 48 }, (_, i) => 10 + Math.sin(i) * 5);
    const markets = [
      makeMarketData(0, "SOL-PERP", 10, rates),
      makeMarketData(1, "BTC-PERP", 10, [...rates]),
    ];
    const signal = generateSignals(markets);
    expect(signal.crossCorrelation).toBeGreaterThan(0.9);
  });
});
