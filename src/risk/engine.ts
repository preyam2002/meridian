import { config } from "../config.js";
import type {
  PortfolioState,
  RiskMetrics,
  RiskLimits,
  OrderAction,
} from "../types.js";
import { logger } from "../logger.js";

const limits: RiskLimits = {
  maxDrawdownPct: config.strategy.maxDrawdownPct,
  healthFactorMin: config.strategy.healthFactorMin,
  maxSingleMarketPct: config.strategy.maxSingleMarketPct,
  maxTotalExposurePct: 95,
  correlationAlertThreshold: config.strategy.regime.correlationAlertThreshold,
};

let peakEquity = 0;
let maxDrawdownPct = 0;
let circuitBreakerActive = false;

export function resetRiskState(): void {
  peakEquity = 0;
  maxDrawdownPct = 0;
  circuitBreakerActive = false;
}

export function isCircuitBreakerActive(): boolean {
  return circuitBreakerActive;
}

/** Compute current risk metrics from portfolio state */
export function computeRiskMetrics(
  portfolio: PortfolioState,
  crossCorrelation: number
): RiskMetrics {
  // Update peak equity and drawdown
  if (portfolio.totalEquity > peakEquity) {
    peakEquity = portfolio.totalEquity;
  }

  const currentDrawdownPct =
    peakEquity > 0
      ? ((peakEquity - portfolio.totalEquity) / peakEquity) * 100
      : 0;

  if (currentDrawdownPct > maxDrawdownPct) {
    maxDrawdownPct = currentDrawdownPct;
  }

  // Single-market exposures
  const singleMarketExposures = new Map<number, number>();
  for (const pos of portfolio.positions) {
    const exposurePct =
      portfolio.totalEquity > 0
        ? (Math.abs(pos.notional) / portfolio.totalEquity) * 100
        : 0;
    singleMarketExposures.set(pos.marketIndex, exposurePct);
  }

  // Total exposure
  const totalNotional = portfolio.positions.reduce(
    (s, p) => s + Math.abs(p.notional),
    0
  );
  const totalExposurePct =
    portfolio.totalEquity > 0
      ? (totalNotional / portfolio.totalEquity) * 100
      : 0;

  // Check circuit breaker
  if (currentDrawdownPct >= limits.maxDrawdownPct) {
    if (!circuitBreakerActive) {
      logger.error("CIRCUIT BREAKER TRIGGERED — max drawdown exceeded", {
        drawdown: currentDrawdownPct.toFixed(2),
        limit: limits.maxDrawdownPct,
      });
      circuitBreakerActive = true;
    }
  }

  if (portfolio.healthFactor < limits.healthFactorMin) {
    if (!circuitBreakerActive) {
      logger.error("CIRCUIT BREAKER TRIGGERED — health factor too low", {
        healthFactor: portfolio.healthFactor.toFixed(3),
        limit: limits.healthFactorMin,
      });
      circuitBreakerActive = true;
    }
  }

  return {
    healthFactor: portfolio.healthFactor,
    currentDrawdownPct,
    peakEquity,
    maxDrawdownPct,
    totalExposurePct,
    singleMarketExposures,
    crossCorrelation,
    isCircuitBreakerActive: circuitBreakerActive,
    timestamp: Date.now(),
  };
}

/** Check if proposed orders violate risk limits */
export function validateOrders(
  orders: OrderAction[],
  portfolio: PortfolioState,
  riskMetrics: RiskMetrics
): { approved: OrderAction[]; rejected: { order: OrderAction; reason: string }[] } {
  if (circuitBreakerActive) {
    // Only allow closing/reducing positions
    const approved = orders.filter(
      (o) => o.type === "close_short" || o.type === "reduce_short"
    );
    const rejected = orders
      .filter((o) => o.type !== "close_short" && o.type !== "reduce_short")
      .map((o) => ({ order: o, reason: "Circuit breaker active" }));

    if (rejected.length > 0) {
      logger.warn("Orders rejected by circuit breaker", {
        rejected: rejected.length,
      });
    }
    return { approved, rejected };
  }

  const approved: OrderAction[] = [];
  const rejected: { order: OrderAction; reason: string }[] = [];

  for (const order of orders) {
    // Allow all close/reduce orders
    if (order.type === "close_short" || order.type === "reduce_short") {
      approved.push(order);
      continue;
    }

    // Check single-market exposure
    const currentExposure =
      riskMetrics.singleMarketExposures.get(order.marketIndex) ?? 0;
    if (currentExposure >= limits.maxSingleMarketPct) {
      rejected.push({
        order,
        reason: `Single market exposure ${currentExposure.toFixed(1)}% >= ${limits.maxSingleMarketPct}%`,
      });
      continue;
    }

    // Check total exposure
    if (riskMetrics.totalExposurePct >= limits.maxTotalExposurePct) {
      rejected.push({
        order,
        reason: `Total exposure ${riskMetrics.totalExposurePct.toFixed(1)}% >= ${limits.maxTotalExposurePct}%`,
      });
      continue;
    }

    approved.push(order);
  }

  return { approved, rejected };
}

/** Generate emergency deleverage orders when circuit breaker fires */
export function generateDeleverageOrders(
  portfolio: PortfolioState
): OrderAction[] {
  return portfolio.positions
    .filter((p) => p.side === "short" && Math.abs(p.size) > 0)
    .map((p) => ({
      type: "close_short" as const,
      marketIndex: p.marketIndex,
      size: Math.abs(p.size),
    }));
}
