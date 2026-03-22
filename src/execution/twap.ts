import { logger } from "../logger.js";

export interface TwapConfig {
  totalSize: number;
  numSlices: number;
  intervalMs: number;
  maxSlippageBps: number;
}

export interface SlippageEstimate {
  marketIndex: number;
  estimatedSlippageBps: number;
  recommendedSlices: number;
  recommendedIntervalMs: number;
}

/**
 * Estimate slippage based on order size relative to open interest and volume.
 * Uses square-root market impact model: impact = k * sqrt(size / ADV)
 */
export function estimateSlippage(
  orderSizeUsd: number,
  openInterestUsd: number,
  volume24hUsd: number,
  marketIndex: number
): SlippageEstimate {
  // Square-root market impact coefficient (calibrated for crypto perps)
  const impactCoeff = 0.1;

  const adv = volume24hUsd || 1;
  const participation = orderSizeUsd / adv;
  const slippageBps = impactCoeff * Math.sqrt(participation) * 10000;

  // Recommend splitting into slices based on impact
  let recommendedSlices = 1;
  if (slippageBps > 5) recommendedSlices = Math.ceil(slippageBps / 3);
  if (slippageBps > 20) recommendedSlices = Math.ceil(slippageBps / 2);
  recommendedSlices = Math.min(recommendedSlices, 20);

  // Interval: spread over time to reduce footprint
  const recommendedIntervalMs = Math.max(5000, Math.min(60000, recommendedSlices * 3000));

  return {
    marketIndex,
    estimatedSlippageBps: Math.round(slippageBps * 100) / 100,
    recommendedSlices,
    recommendedIntervalMs,
  };
}

/**
 * Generate TWAP execution plan for an order.
 * Returns an array of slice sizes and timestamps.
 */
export function generateTwapPlan(
  totalSize: number,
  config: TwapConfig
): { size: number; delayMs: number }[] {
  const sliceSize = totalSize / config.numSlices;
  const plan: { size: number; delayMs: number }[] = [];

  for (let i = 0; i < config.numSlices; i++) {
    // Add slight randomization to slice sizes (+/- 10%) for less footprint
    const jitter = 0.9 + Math.random() * 0.2;
    const adjustedSize = i === config.numSlices - 1
      ? totalSize - plan.reduce((s, p) => s + p.size, 0) // last slice gets remainder
      : sliceSize * jitter;

    plan.push({
      size: Math.max(0, adjustedSize),
      delayMs: i * config.intervalMs,
    });
  }

  return plan;
}

export interface TwapExecution {
  slicesExecuted: number;
  slicesTotal: number;
  avgPrice: number;
  totalSlippageBps: number;
  isComplete: boolean;
}

/**
 * Execute a TWAP order, calling the provided executor function for each slice.
 * Returns execution summary.
 */
export async function executeTwap(
  plan: { size: number; delayMs: number }[],
  executor: (size: number, sliceIndex: number) => Promise<{ price: number }>,
  onSlice?: (execution: TwapExecution) => void
): Promise<TwapExecution> {
  let totalNotional = 0;
  let totalSize = 0;
  let slicesExecuted = 0;
  const prices: number[] = [];

  for (let i = 0; i < plan.length; i++) {
    const slice = plan[i];

    if (i > 0 && slice.delayMs > 0) {
      const delay = plan[i].delayMs - (plan[i - 1]?.delayMs ?? 0);
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    }

    try {
      const result = await executor(slice.size, i);
      prices.push(result.price);
      totalNotional += slice.size * result.price;
      totalSize += slice.size;
      slicesExecuted++;

      const avgPrice = totalSize > 0 ? totalNotional / totalSize : 0;
      const slippageBps =
        prices.length > 1 && prices[0] > 0
          ? Math.abs((avgPrice - prices[0]) / prices[0]) * 10000
          : 0;

      const status: TwapExecution = {
        slicesExecuted,
        slicesTotal: plan.length,
        avgPrice,
        totalSlippageBps: slippageBps,
        isComplete: slicesExecuted === plan.length,
      };

      onSlice?.(status);

      logger.info(`TWAP slice ${i + 1}/${plan.length}`, {
        size: slice.size.toFixed(4),
        price: result.price.toFixed(2),
        avgPrice: avgPrice.toFixed(2),
        slippageBps: slippageBps.toFixed(2),
      });
    } catch (err) {
      logger.error(`TWAP slice ${i + 1} failed`, {
        error: err instanceof Error ? err.message : String(err),
      });
      // Continue with remaining slices
    }
  }

  const avgPrice = totalSize > 0 ? totalNotional / totalSize : 0;
  return {
    slicesExecuted,
    slicesTotal: plan.length,
    avgPrice,
    totalSlippageBps:
      prices.length > 1 && prices[0] > 0
        ? Math.abs((avgPrice - prices[0]) / prices[0]) * 10000
        : 0,
    isComplete: slicesExecuted === plan.length,
  };
}
