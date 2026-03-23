import { config } from "../config.js";
import { fetchAllMarketData } from "../data/funding.js";
import { generateSignals } from "../signal/regime.js";
import { predictFundingRate, rankMarketOpportunities } from "../signal/predictor.js";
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
import { estimateSlippage } from "../execution/twap.js";
import { mean, stddev } from "../utils/stats.js";
import {
  recordCycleStart,
  recordCycleEnd,
  recordCycleError,
  recordFundingDataTimestamp,
  getHealthStatus,
  sendAlert,
} from "./health.js";
import { logger } from "../logger.js";

const REBALANCE_INTERVAL = config.strategy.rebalanceIntervalMs;
const HEALTH_LOG_INTERVAL = 60_000;

// ── V2 Strategy State ──

interface MarketMomentum {
  marketName: string;
  recentAvg: number;
  olderAvg: number;
  momentum: number;
  volatility: number;
  isRising: boolean;
}

// Track rolling funding per market for momentum filter
const rollingFunding = new Map<string, number[]>();
const MOMENTUM_WINDOW = config.strategy.momentumWindow;

function computeMarketMomentum(marketName: string, currentApr: number): MarketMomentum {
  if (!rollingFunding.has(marketName)) rollingFunding.set(marketName, []);
  const history = rollingFunding.get(marketName)!;
  history.push(currentApr);
  if (history.length > 14) history.shift(); // keep 14 days max

  const recent = history.slice(-MOMENTUM_WINDOW);
  const older = history.slice(0, Math.max(1, history.length - MOMENTUM_WINDOW));
  const recentAvg = mean(recent);
  const olderAvg = mean(older);
  const momentum = recentAvg - olderAvg;
  const volatility = stddev(history);

  return {
    marketName,
    recentAvg,
    olderAvg,
    momentum,
    volatility,
    isRising: momentum > -2,
  };
}

function computeDynamicThreshold(marketAprs: number[]): number {
  const positiveAprs = marketAprs.filter((a) => a > 0);
  if (positiveAprs.length < 3) return config.strategy.minFundingRateApr;
  const sorted = [...positiveAprs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return Math.max(config.strategy.minFundingRateApr, median * 0.3);
}

// ── Main Cycle ──

async function runCycle(): Promise<void> {
  recordCycleStart();
  const cycleStart = Date.now();

  try {
    // 1. Fetch market data
    logger.info("── Cycle start ──", { mode: config.strategy.mode });
    const markets = await fetchAllMarketData(config.strategy.markets);

    if (markets.length === 0) {
      logger.warn("No market data available, skipping cycle");
      return;
    }

    // Record latest data timestamp for staleness detection
    const latestTs = Math.max(
      ...markets.flatMap((m) => m.fundingHistory.map((h) => h.ts))
    );
    recordFundingDataTimestamp(latestTs * 1000);

    // 2. Funding rate predictions + momentum analysis
    const histories = new Map(
      markets.map((m) => [m.marketName, m.fundingHistory])
    );
    const predictions = rankMarketOpportunities(histories);

    // V2: Compute momentum per market
    const momentumMap = new Map<string, MarketMomentum>();
    for (const m of markets) {
      const momentum = computeMarketMomentum(m.marketName, m.fundingRateApr);
      momentumMap.set(m.marketName, momentum);
    }

    // V2: Dynamic threshold
    const threshold = config.strategy.dynamicThreshold
      ? computeDynamicThreshold(markets.map((m) => m.fundingRateApr))
      : config.strategy.minFundingRateApr;

    // V2: Filter markets by momentum + threshold
    const activeMarkets: string[] = [];
    const skippedMarkets: string[] = [];
    for (const m of markets) {
      const momentum = momentumMap.get(m.marketName)!;
      const pred = predictions.find((p) => p.marketName === m.marketName);

      if (m.fundingRateApr < threshold) {
        skippedMarkets.push(`${m.marketName}(apr=${m.fundingRateApr.toFixed(1)}<thr=${threshold.toFixed(1)})`);
      } else if (!momentum.isRising) {
        skippedMarkets.push(`${m.marketName}(momentum=${momentum.momentum.toFixed(1)})`);
      } else {
        activeMarkets.push(m.marketName);
      }
    }

    logger.info("Market filter", {
      threshold: threshold.toFixed(1),
      active: activeMarkets,
      skipped: skippedMarkets.length,
      topPrediction: predictions[0] ? {
        market: predictions[0].marketName,
        predicted: predictions[0].predicted8hApr.toFixed(2),
        trend: predictions[0].trend,
      } : null,
    });

    // 3. Get current portfolio state
    const portfolio = await getPortfolioState();
    logger.info("Portfolio state", {
      equity: portfolio.totalEquity.toFixed(2),
      positions: portfolio.positions.length,
      healthFactor: portfolio.healthFactor.toFixed(3),
      unrealizedPnl: portfolio.totalUnrealizedPnl.toFixed(2),
    });

    // 4. Generate signals (uses the original regime system)
    const signal = generateSignals(markets);

    // V2: Log regime and exposure context
    logger.info("Strategy signal", {
      regime: signal.regime,
      exposure: signal.totalExposurePct.toFixed(1),
      correlation: signal.crossCorrelation.toFixed(3),
      activeCount: signal.marketSignals.filter((s) => s.weight > 0).length,
    });

    // 5. Compute risk metrics
    const riskMetrics = computeRiskMetrics(portfolio, signal.crossCorrelation);
    logger.info("Risk metrics", {
      drawdown: riskMetrics.currentDrawdownPct.toFixed(2),
      maxDrawdown: riskMetrics.maxDrawdownPct.toFixed(2),
      totalExposure: riskMetrics.totalExposurePct.toFixed(1),
      circuitBreaker: riskMetrics.isCircuitBreakerActive,
    });

    // 6. Handle circuit breaker
    if (isCircuitBreakerActive()) {
      logger.warn("Circuit breaker active -- deleveraging all positions");
      await sendAlert("Circuit breaker triggered -- deleveraging all positions");
      const deleverageOrders = generateDeleverageOrders(portfolio);
      if (deleverageOrders.length > 0) {
        await executeOrders(deleverageOrders);
      }
      return;
    }

    // 7. Compute rebalance orders
    const proposedOrders = computeRebalanceOrders(signal, portfolio);

    if (proposedOrders.length === 0) {
      logger.info("No rebalance needed");
      return;
    }

    // V2: Estimate slippage for proposed orders
    for (const order of proposedOrders) {
      const marketData = markets.find((m) => m.marketIndex === order.marketIndex);
      if (marketData) {
        const slippage = estimateSlippage(
          order.size * marketData.price,
          marketData.volume24h,
          marketData.openInterest * marketData.price,
          0
        );
        logger.debug("Slippage estimate", {
          market: marketData.marketName,
          type: order.type,
          estimatedBps: slippage.estimatedSlippageBps.toFixed(1),
          recommendedSlices: slippage.recommendedSlices,
        });
      }
    }

    // 8. Validate orders against risk limits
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

    // 9. Execute approved orders
    if (approved.length > 0) {
      const result = await executeOrders(approved);
      logger.info("Rebalance complete", {
        executed: result.executedOrders.length,
        failed: result.failedOrders.length,
      });

      if (result.failedOrders.length > 0) {
        await sendAlert(
          `${result.failedOrders.length} orders failed: ${result.failedOrders.map((f) => f.error).join(", ")}`
        );
      }
    }

    recordCycleEnd(Date.now() - cycleStart);
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    recordCycleError(errorMsg);
    logger.error("Cycle error", { error: errorMsg });
  } finally {
    const elapsed = Date.now() - cycleStart;
    logger.info(`── Cycle end (${elapsed}ms) ──`);
  }
}

function logHealthStatus(): void {
  const health = getHealthStatus();
  const uptimeMin = Math.floor(health.botUptime / 60000);

  logger.info("Health check", {
    healthy: health.isHealthy,
    uptime: `${uptimeMin}m`,
    cycles: health.cycleCount,
    errors: health.consecutiveErrors,
    staleData: health.staleDataDetected,
    mode: config.strategy.mode,
    warnings: health.warnings.length > 0 ? health.warnings : undefined,
  });

  if (!health.isHealthy) {
    sendAlert(
      `Bot unhealthy! Errors: ${health.consecutiveErrors}, Stale: ${health.staleDataDetected}, Warnings: ${health.warnings.join("; ")}`
    );
  }
}

async function main(): Promise<void> {
  logger.info("╔══════════════════════════════════════╗");
  logger.info("║     MERIDIAN v2 — Funding Vault      ║");
  logger.info("║   Cross-Market Capture on Drift      ║");
  logger.info("╚══════════════════════════════════════╝");

  logger.info("Configuration", {
    mode: config.strategy.mode,
    markets: config.strategy.markets.map((m) => m.name),
    maxDrawdown: config.strategy.maxDrawdownPct,
    healthFactorMin: config.strategy.healthFactorMin,
    rebalanceInterval: `${REBALANCE_INTERVAL / 1000}s`,
    features: {
      momentumFilter: true,
      volatilityScaling: config.strategy.volatilityScaling,
      dynamicThreshold: config.strategy.dynamicThreshold,
      momentumWindow: config.strategy.momentumWindow,
    },
  });

  // Initialize Drift client
  await initDrift();

  // Run first cycle immediately
  await runCycle();

  // Schedule recurring cycles
  setInterval(runCycle, REBALANCE_INTERVAL);

  // Health check logging
  setInterval(logHealthStatus, HEALTH_LOG_INTERVAL);

  // Graceful shutdown
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      logger.info(`Received ${sig}, shutting down...`);
      sendAlert("Bot shutting down").finally(() => process.exit(0));
    });
  }

  logger.info(`Bot running (${config.strategy.mode} mode) -- rebalancing every ${REBALANCE_INTERVAL / 1000}s`);
}

main().catch((err) => {
  logger.error("Fatal error", { error: err });
  process.exit(1);
});
