import { describe, it, expect, beforeEach } from "vitest";
import {
  computeRiskMetrics,
  validateOrders,
  generateDeleverageOrders,
  resetRiskState,
} from "../risk/engine.js";
import type { PortfolioState, OrderAction } from "../types.js";

function makePortfolio(overrides: Partial<PortfolioState> = {}): PortfolioState {
  return {
    totalEquity: 100_000,
    freeCollateral: 50_000,
    healthFactor: 2.0,
    totalUnrealizedPnl: 0,
    totalFundingPayment: 0,
    positions: [],
    lendingYieldAccrued: 0,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe("computeRiskMetrics", () => {
  beforeEach(() => resetRiskState());

  it("computes metrics for empty portfolio", () => {
    const portfolio = makePortfolio();
    const metrics = computeRiskMetrics(portfolio, 0.3);
    expect(metrics.healthFactor).toBe(2.0);
    expect(metrics.currentDrawdownPct).toBe(0);
    expect(metrics.totalExposurePct).toBe(0);
    expect(metrics.isCircuitBreakerActive).toBe(false);
  });

  it("computes single-market exposure correctly", () => {
    const portfolio = makePortfolio({
      positions: [
        {
          marketIndex: 0,
          marketName: "SOL-PERP",
          side: "short",
          size: 100,
          notional: 20_000,
          entryPrice: 200,
          markPrice: 200,
          unrealizedPnl: 0,
          fundingPayment: 0,
        },
      ],
    });
    const metrics = computeRiskMetrics(portfolio, 0.3);
    expect(metrics.singleMarketExposures.get(0)).toBe(20); // 20k / 100k = 20%
    expect(metrics.totalExposurePct).toBe(20);
  });

  it("tracks peak equity and drawdown", () => {
    // First call: equity = 100k
    const metrics1 = computeRiskMetrics(makePortfolio({ totalEquity: 100_000 }), 0);
    expect(metrics1.peakEquity).toBe(100_000);
    expect(metrics1.currentDrawdownPct).toBe(0);

    // Second call: equity drops to 96k
    const metrics2 = computeRiskMetrics(makePortfolio({ totalEquity: 96_000 }), 0);
    expect(metrics2.peakEquity).toBe(100_000);
    expect(metrics2.currentDrawdownPct).toBe(4);

    // Third call: equity recovers to 98k
    const metrics3 = computeRiskMetrics(makePortfolio({ totalEquity: 98_000 }), 0);
    expect(metrics3.currentDrawdownPct).toBe(2);
    expect(metrics3.maxDrawdownPct).toBe(4); // max was 4%
  });

  it("triggers circuit breaker on max drawdown", () => {
    computeRiskMetrics(makePortfolio({ totalEquity: 100_000 }), 0);
    const metrics = computeRiskMetrics(makePortfolio({ totalEquity: 94_000 }), 0);
    // 6% drawdown > 5% limit
    expect(metrics.isCircuitBreakerActive).toBe(true);
  });

  it("triggers circuit breaker on low health factor", () => {
    const metrics = computeRiskMetrics(
      makePortfolio({ healthFactor: 1.2 }),
      0
    );
    // 1.2 < 1.5 limit
    expect(metrics.isCircuitBreakerActive).toBe(true);
  });
});

describe("validateOrders", () => {
  beforeEach(() => resetRiskState());

  it("approves all orders when within limits", () => {
    const portfolio = makePortfolio();
    const metrics = computeRiskMetrics(portfolio, 0.3);
    const orders: OrderAction[] = [
      { type: "open_short", marketIndex: 0, size: 10 },
    ];
    const { approved, rejected } = validateOrders(orders, portfolio, metrics);
    expect(approved).toHaveLength(1);
    expect(rejected).toHaveLength(0);
  });

  it("always approves close/reduce orders", () => {
    const portfolio = makePortfolio();
    const metrics = computeRiskMetrics(portfolio, 0.3);
    const orders: OrderAction[] = [
      { type: "close_short", marketIndex: 0, size: 10 },
      { type: "reduce_short", marketIndex: 1, size: 5 },
    ];
    const { approved } = validateOrders(orders, portfolio, metrics);
    expect(approved).toHaveLength(2);
  });

  it("rejects open orders when single-market exposure exceeded", () => {
    const portfolio = makePortfolio({
      positions: [
        {
          marketIndex: 0,
          marketName: "SOL-PERP",
          side: "short",
          size: 500,
          notional: 35_000, // 35% of equity
          entryPrice: 70,
          markPrice: 70,
          unrealizedPnl: 0,
          fundingPayment: 0,
        },
      ],
    });
    const metrics = computeRiskMetrics(portfolio, 0.3);
    const orders: OrderAction[] = [
      { type: "increase_short", marketIndex: 0, size: 10 },
    ];
    const { approved, rejected } = validateOrders(orders, portfolio, metrics);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toContain("Single market exposure");
  });

  it("only allows close/reduce during circuit breaker", () => {
    // Trigger circuit breaker
    computeRiskMetrics(makePortfolio({ totalEquity: 100_000 }), 0);
    computeRiskMetrics(makePortfolio({ totalEquity: 90_000 }), 0); // 10% dd

    const portfolio = makePortfolio({ totalEquity: 90_000 });
    const metrics = computeRiskMetrics(portfolio, 0);
    const orders: OrderAction[] = [
      { type: "open_short", marketIndex: 0, size: 10 },
      { type: "close_short", marketIndex: 1, size: 5 },
    ];
    const { approved, rejected } = validateOrders(orders, portfolio, metrics);
    expect(approved).toHaveLength(1);
    expect(approved[0].type).toBe("close_short");
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toContain("Circuit breaker");
  });
});

describe("generateDeleverageOrders", () => {
  it("generates close orders for all short positions", () => {
    const portfolio = makePortfolio({
      positions: [
        {
          marketIndex: 0, marketName: "SOL-PERP", side: "short", size: 100,
          notional: 10_000, entryPrice: 100, markPrice: 100,
          unrealizedPnl: 0, fundingPayment: 0,
        },
        {
          marketIndex: 1, marketName: "BTC-PERP", side: "short", size: 0.5,
          notional: 30_000, entryPrice: 60_000, markPrice: 60_000,
          unrealizedPnl: 0, fundingPayment: 0,
        },
      ],
    });
    const orders = generateDeleverageOrders(portfolio);
    expect(orders).toHaveLength(2);
    expect(orders[0].type).toBe("close_short");
    expect(orders[0].size).toBe(100);
    expect(orders[1].size).toBe(0.5);
  });

  it("returns empty for portfolio with no positions", () => {
    const orders = generateDeleverageOrders(makePortfolio());
    expect(orders).toHaveLength(0);
  });
});
