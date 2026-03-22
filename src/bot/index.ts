import { config } from "../config.js";
import { fetchAllMarketData } from "../data/funding.js";
import { generateSignals } from "../signal/regime.js";
import {
  initDrift,
  getPortfolioState,
  computeRebalanceOrders,
  executeOrders,
} from "../execution/engine.js";
import {
  computeRiskMetrics,
  validateOrders,
  isCircuitBreakerActive,
  generateDeleverageOrders,
} from "../risk/engine.js";
import { logger } from "../logger.js";

const REBALANCE_INTERVAL = config.strategy.rebalanceIntervalMs;

async function runCycle(): Promise<void> {
  const cycleStart = Date.now();

  try {
    // 1. Fetch market data
    logger.info("── Cycle start ──");
    const markets = await fetchAllMarketData(config.strategy.markets);

    if (markets.length === 0) {
      logger.warn("No market data available, skipping cycle");
      return;
    }

    // 2. Get current portfolio state
    const portfolio = await getPortfolioState();
    logger.info("Portfolio state", {
      equity: portfolio.totalEquity.toFixed(2),
      positions: portfolio.positions.length,
      healthFactor: portfolio.healthFactor.toFixed(3),
      unrealizedPnl: portfolio.totalUnrealizedPnl.toFixed(2),
    });

    // 3. Generate signals
    const signal = generateSignals(markets);

    // 4. Compute risk metrics
    const riskMetrics = computeRiskMetrics(portfolio, signal.crossCorrelation);
    logger.info("Risk metrics", {
      drawdown: riskMetrics.currentDrawdownPct.toFixed(2),
      maxDrawdown: riskMetrics.maxDrawdownPct.toFixed(2),
      totalExposure: riskMetrics.totalExposurePct.toFixed(1),
      circuitBreaker: riskMetrics.isCircuitBreakerActive,
    });

    // 5. Handle circuit breaker
    if (isCircuitBreakerActive()) {
      logger.warn("Circuit breaker active — deleveraging all positions");
      const deleverageOrders = generateDeleverageOrders(portfolio);
      if (deleverageOrders.length > 0) {
        await executeOrders(deleverageOrders);
      }
      return;
    }

    // 6. Compute rebalance orders
    const proposedOrders = computeRebalanceOrders(signal, portfolio);

    if (proposedOrders.length === 0) {
      logger.info("No rebalance needed");
      return;
    }

    // 7. Validate orders against risk limits
    const { approved, rejected } = validateOrders(
      proposedOrders,
      portfolio,
      riskMetrics
    );

    if (rejected.length > 0) {
      logger.warn("Orders rejected by risk engine", {
        rejected: rejected.map((r) => ({
          type: r.order.type,
          market: r.order.marketIndex,
          reason: r.reason,
        })),
      });
    }

    // 8. Execute approved orders
    if (approved.length > 0) {
      const result = await executeOrders(approved);
      logger.info("Rebalance complete", {
        executed: result.executedOrders.length,
        failed: result.failedOrders.length,
      });
    }
  } catch (err) {
    logger.error("Cycle error", {
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    const elapsed = Date.now() - cycleStart;
    logger.info(`── Cycle end (${elapsed}ms) ──`);
  }
}

async function main(): Promise<void> {
  logger.info("╔══════════════════════════════════════╗");
  logger.info("║     MERIDIAN — Funding Rate Vault    ║");
  logger.info("║   Cross-Market Capture on Drift      ║");
  logger.info("╚══════════════════════════════════════╝");

  logger.info("Configuration", {
    markets: config.strategy.markets.map((m) => m.name),
    maxDrawdown: config.strategy.maxDrawdownPct,
    healthFactorMin: config.strategy.healthFactorMin,
    rebalanceInterval: `${REBALANCE_INTERVAL / 1000}s`,
  });

  // Initialize Drift client
  await initDrift();

  // Run first cycle immediately
  await runCycle();

  // Schedule recurring cycles
  setInterval(runCycle, REBALANCE_INTERVAL);

  logger.info(`Bot running — rebalancing every ${REBALANCE_INTERVAL / 1000}s`);
}

main().catch((err) => {
  logger.error("Fatal error", { error: err });
  process.exit(1);
});
