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

// ── Additional risk engine tests ──

describe("computeRiskMetrics — edge cases", () => {
  beforeEach(() => resetRiskState());

  it("handles zero equity without division errors", () => {
    const portfolio = makePortfolio({
      totalEquity: 0,
      positions: [
        {
          marketIndex: 0,
          marketName: "SOL-PERP",
          side: "short",
          size: 10,
          notional: 5000,
          entryPrice: 100,
          markPrice: 100,
          unrealizedPnl: 0,
          fundingPayment: 0,
        },
      ],
    });
    const metrics = computeRiskMetrics(portfolio, 0);
    expect(metrics.totalExposurePct).toBe(0);
    expect(metrics.singleMarketExposures.get(0)).toBe(0);
  });

  it("handles single position correctly", () => {
    const portfolio = makePortfolio({
      positions: [
        {
          marketIndex: 3,
          marketName: "ETH-PERP",
          side: "short",
          size: 5,
          notional: 15_000,
          entryPrice: 3000,
          markPrice: 3000,
          unrealizedPnl: 0,
          fundingPayment: 0,
        },
      ],
    });
    const metrics = computeRiskMetrics(portfolio, 0.5);
    expect(metrics.singleMarketExposures.size).toBe(1);
    expect(metrics.singleMarketExposures.get(3)).toBe(15);
    expect(metrics.totalExposurePct).toBe(15);
    expect(metrics.crossCorrelation).toBe(0.5);
  });

  it("health factor exactly at boundary (1.5) does NOT trigger circuit breaker", () => {
    const metrics = computeRiskMetrics(
      makePortfolio({ healthFactor: 1.5 }),
      0
    );
    expect(metrics.isCircuitBreakerActive).toBe(false);
  });

  it("health factor just below boundary triggers circuit breaker", () => {
    const metrics = computeRiskMetrics(
      makePortfolio({ healthFactor: 1.499 }),
      0
    );
    expect(metrics.isCircuitBreakerActive).toBe(true);
  });

  it("circuit breaker stays active once triggered (sticky)", () => {
    computeRiskMetrics(makePortfolio({ totalEquity: 100_000 }), 0);
    computeRiskMetrics(makePortfolio({ totalEquity: 90_000 }), 0); // 10% dd triggers CB

    // Equity recovers fully, but CB should still be active
    const metrics = computeRiskMetrics(makePortfolio({ totalEquity: 110_000 }), 0);
    expect(metrics.isCircuitBreakerActive).toBe(true);
  });

  it("multiple positions sum their notionals for total exposure", () => {
    const portfolio = makePortfolio({
      positions: [
        {
          marketIndex: 0, marketName: "SOL-PERP", side: "short", size: 100,
          notional: 20_000, entryPrice: 200, markPrice: 200,
          unrealizedPnl: 0, fundingPayment: 0,
        },
        {
          marketIndex: 1, marketName: "BTC-PERP", side: "short", size: 0.5,
          notional: 30_000, entryPrice: 60_000, markPrice: 60_000,
          unrealizedPnl: 0, fundingPayment: 0,
        },
      ],
    });
    const metrics = computeRiskMetrics(portfolio, 0);
    expect(metrics.totalExposurePct).toBe(50); // (20k + 30k) / 100k
    expect(metrics.singleMarketExposures.get(0)).toBe(20);
    expect(metrics.singleMarketExposures.get(1)).toBe(30);
  });

  it("consecutive drawdown calls track max correctly", () => {
    computeRiskMetrics(makePortfolio({ totalEquity: 100_000 }), 0);
    computeRiskMetrics(makePortfolio({ totalEquity: 97_000 }), 0); // 3%
    computeRiskMetrics(makePortfolio({ totalEquity: 98_000 }), 0); // 2% (partial recovery)
    const metrics = computeRiskMetrics(makePortfolio({ totalEquity: 96_000 }), 0); // 4%
    expect(metrics.maxDrawdownPct).toBe(4);
    expect(metrics.currentDrawdownPct).toBe(4);
  });
});

describe("validateOrders — additional cases", () => {
  beforeEach(() => resetRiskState());

  it("rejects open_short during active circuit breaker", () => {
    computeRiskMetrics(makePortfolio({ totalEquity: 100_000 }), 0);
    computeRiskMetrics(makePortfolio({ totalEquity: 90_000 }), 0);

    const portfolio = makePortfolio({ totalEquity: 90_000 });
    const metrics = computeRiskMetrics(portfolio, 0);
    const orders: OrderAction[] = [
      { type: "open_short", marketIndex: 0, size: 10 },
    ];
    const { approved, rejected } = validateOrders(orders, portfolio, metrics);
    expect(approved).toHaveLength(0);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toContain("Circuit breaker");
  });

  it("rejects increase_short during active circuit breaker", () => {
    computeRiskMetrics(makePortfolio({ totalEquity: 100_000 }), 0);
    computeRiskMetrics(makePortfolio({ totalEquity: 90_000 }), 0);

    const portfolio = makePortfolio({ totalEquity: 90_000 });
    const metrics = computeRiskMetrics(portfolio, 0);
    const orders: OrderAction[] = [
      { type: "increase_short", marketIndex: 0, size: 5 },
    ];
    const { approved, rejected } = validateOrders(orders, portfolio, metrics);
    expect(approved).toHaveLength(0);
    expect(rejected).toHaveLength(1);
  });

  it("allows reduce_short during active circuit breaker", () => {
    computeRiskMetrics(makePortfolio({ totalEquity: 100_000 }), 0);
    computeRiskMetrics(makePortfolio({ totalEquity: 90_000 }), 0);

    const portfolio = makePortfolio({ totalEquity: 90_000 });
    const metrics = computeRiskMetrics(portfolio, 0);
    const orders: OrderAction[] = [
      { type: "reduce_short", marketIndex: 0, size: 5 },
    ];
    const { approved, rejected } = validateOrders(orders, portfolio, metrics);
    expect(approved).toHaveLength(1);
    expect(rejected).toHaveLength(0);
  });

  it("approves empty order list without errors", () => {
    const portfolio = makePortfolio();
    const metrics = computeRiskMetrics(portfolio, 0);
    const { approved, rejected } = validateOrders([], portfolio, metrics);
    expect(approved).toHaveLength(0);
    expect(rejected).toHaveLength(0);
  });

  it("mixed order types: only position-increasing orders rejected by exposure limit", () => {
    const portfolio = makePortfolio({
      positions: [
        {
          marketIndex: 0, marketName: "SOL-PERP", side: "short", size: 500,
          notional: 35_000, entryPrice: 70, markPrice: 70,
          unrealizedPnl: 0, fundingPayment: 0,
        },
      ],
    });
    const metrics = computeRiskMetrics(portfolio, 0);
    const orders: OrderAction[] = [
      { type: "increase_short", marketIndex: 0, size: 10 },
      { type: "close_short", marketIndex: 0, size: 50 },
      { type: "open_short", marketIndex: 1, size: 5 },
    ];
    const { approved, rejected } = validateOrders(orders, portfolio, metrics);
    // close_short is always approved; open_short on market 1 has 0% exposure so OK
    expect(approved).toHaveLength(2);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].order.type).toBe("increase_short");
  });
});

describe("generateDeleverageOrders — additional cases", () => {
  it("ignores long positions", () => {
    const portfolio = makePortfolio({
      positions: [
        {
          marketIndex: 0, marketName: "SOL-PERP", side: "long", size: 100,
          notional: 10_000, entryPrice: 100, markPrice: 100,
          unrealizedPnl: 0, fundingPayment: 0,
        },
      ],
    });
    const orders = generateDeleverageOrders(portfolio);
    expect(orders).toHaveLength(0);
  });

  it("ignores zero-size short positions", () => {
    const portfolio = makePortfolio({
      positions: [
        {
          marketIndex: 0, marketName: "SOL-PERP", side: "short", size: 0,
          notional: 0, entryPrice: 100, markPrice: 100,
          unrealizedPnl: 0, fundingPayment: 0,
        },
      ],
    });
    const orders = generateDeleverageOrders(portfolio);
    expect(orders).toHaveLength(0);
  });

  it("handles negative size (absolute value)", () => {
    const portfolio = makePortfolio({
      positions: [
        {
          marketIndex: 0, marketName: "SOL-PERP", side: "short", size: -50,
          notional: 5000, entryPrice: 100, markPrice: 100,
          unrealizedPnl: 0, fundingPayment: 0,
        },
      ],
    });
    const orders = generateDeleverageOrders(portfolio);
    expect(orders).toHaveLength(1);
    expect(orders[0].size).toBe(50);
  });
});
