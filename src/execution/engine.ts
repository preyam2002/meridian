import {
  DriftClient,
  Wallet,
  loadKeypair,
  PositionDirection,
  OrderType,
  MarketType,
  BASE_PRECISION,
  QUOTE_PRECISION,
  getMarketOrderParams,
  type PerpPosition as DriftPerpPosition,
  type UserAccount,
} from "@drift-labs/sdk";
import { Connection } from "@solana/web3.js";
import BN from "bn.js";
import { config } from "../config.js";
import type {
  OrderAction,
  PerpPosition,
  PortfolioState,
  PortfolioSignal,
  RebalanceResult,
} from "../types.js";
import { logger } from "../logger.js";

let driftClient: DriftClient | null = null;

/** Initialize and subscribe to Drift */
export async function initDrift(): Promise<DriftClient> {
  if (driftClient) return driftClient;

  // Use Drift's own Connection to avoid type mismatch between @solana/web3.js versions
  const connection = new Connection(config.rpc.url, config.rpc.commitment);
  const keypairPath = config.wallet.keypairPath.startsWith("~")
    ? config.wallet.keypairPath.replace("~", process.env.HOME!)
    : config.wallet.keypairPath;
  const wallet = new Wallet(loadKeypair(keypairPath));

  driftClient = new DriftClient({
    connection,
    wallet,
    env: "mainnet-beta",
  } as any);

  await driftClient.subscribe();
  logger.info("Drift client initialized and subscribed");
  return driftClient;
}

export function getDriftClient(): DriftClient {
  if (!driftClient) throw new Error("Drift client not initialized");
  return driftClient;
}

/** Fetch current portfolio state from Drift */
export async function getPortfolioState(): Promise<PortfolioState> {
  const client = getDriftClient();
  const user = client.getUser();

  const totalCollateral = user.getTotalCollateral("Initial");
  const freeCollateral = user.getFreeCollateral("Initial");
  const unrealizedPnl = user.getUnrealizedPNL(true);
  const healthFactor = freeCollateral.gt(new BN(0))
    ? totalCollateral.toNumber() / (totalCollateral.toNumber() - freeCollateral.toNumber() || 1)
    : 999;

  // Parse perp positions
  const perpPositions = user.getActivePerpPositions();
  const positions: PerpPosition[] = perpPositions.map((p) => {
    const baseSize = p.baseAssetAmount.toNumber() / BASE_PRECISION.toNumber();
    const oracle = client.getOracleDataForPerpMarket(p.marketIndex);
    const markPrice = oracle ? oracle.price.toNumber() / QUOTE_PRECISION.toNumber() : 0;

    return {
      marketIndex: p.marketIndex,
      marketName:
        config.strategy.markets.find((m) => m.index === p.marketIndex)?.name ??
        `MARKET-${p.marketIndex}`,
      side: baseSize >= 0 ? "long" : "short",
      size: Math.abs(baseSize),
      notional: Math.abs(baseSize) * markPrice,
      entryPrice: p.quoteEntryAmount.abs().toNumber() /
        QUOTE_PRECISION.toNumber() /
        (Math.abs(baseSize) || 1),
      markPrice,
      unrealizedPnl: 0, // Will be computed
      fundingPayment: p.settledPnl?.toNumber?.() ?? 0,
    };
  });

  return {
    totalEquity: totalCollateral.toNumber() / QUOTE_PRECISION.toNumber(),
    freeCollateral: freeCollateral.toNumber() / QUOTE_PRECISION.toNumber(),
    healthFactor,
    totalUnrealizedPnl: unrealizedPnl.toNumber() / QUOTE_PRECISION.toNumber(),
    totalFundingPayment: positions.reduce((s, p) => s + p.fundingPayment, 0),
    positions,
    lendingYieldAccrued: 0, // TODO: compute from spot balances
    timestamp: Date.now(),
  };
}

/** Compute target orders based on signal vs current positions */
export function computeRebalanceOrders(
  signal: PortfolioSignal,
  portfolio: PortfolioState
): OrderAction[] {
  const orders: OrderAction[] = [];
  const totalCapital = portfolio.totalEquity;
  const deployableCapital = totalCapital * (signal.totalExposurePct / 100);

  for (const sig of signal.marketSignals) {
    const targetNotional = deployableCapital * sig.weight;
    const existingPos = portfolio.positions.find(
      (p) => p.marketIndex === sig.marketIndex
    );
    const currentNotional =
      existingPos?.side === "short" ? existingPos.notional : 0;

    const diff = targetNotional - currentNotional;
    const marketCfg = config.strategy.markets.find(
      (m) => m.index === sig.marketIndex
    );
    const price =
      existingPos?.markPrice ??
      0;

    if (price === 0) continue; // Skip if no price data

    // Only act if difference is meaningful (> 1% of capital or $50)
    const minDiff = Math.max(totalCapital * 0.01, 50);
    if (Math.abs(diff) < minDiff) continue;

    if (sig.weight === 0 && currentNotional > 0) {
      // Close position entirely
      orders.push({
        type: "close_short",
        marketIndex: sig.marketIndex,
        size: existingPos!.size,
      });
    } else if (diff > 0) {
      // Need more short exposure
      const sizeInBase = diff / price;
      orders.push({
        type: currentNotional > 0 ? "increase_short" : "open_short",
        marketIndex: sig.marketIndex,
        size: sizeInBase,
      });
    } else if (diff < 0 && currentNotional > 0) {
      // Reduce short exposure
      const sizeInBase = Math.abs(diff) / price;
      orders.push({
        type: "reduce_short",
        marketIndex: sig.marketIndex,
        size: Math.min(sizeInBase, existingPos!.size),
      });
    }
  }

  // Close any positions in markets not in our signal set
  for (const pos of portfolio.positions) {
    const hasSignal = signal.marketSignals.some(
      (s) => s.marketIndex === pos.marketIndex
    );
    if (!hasSignal && pos.side === "short" && pos.size > 0) {
      orders.push({
        type: "close_short",
        marketIndex: pos.marketIndex,
        size: pos.size,
      });
    }
  }

  return orders;
}

/** Execute a single order on Drift */
async function executeOrder(order: OrderAction): Promise<void> {
  const client = getDriftClient();

  const direction =
    order.type === "close_short" || order.type === "reduce_short"
      ? PositionDirection.LONG // Buy to close short
      : PositionDirection.SHORT; // Sell to open/increase short

  const baseAmount = new BN(
    Math.round(order.size * BASE_PRECISION.toNumber())
  );

  const marketName =
    config.strategy.markets.find((m) => m.index === order.marketIndex)?.name ??
    `MARKET-${order.marketIndex}`;

  logger.info(`Executing ${order.type} on ${marketName}`, {
    size: order.size.toFixed(6),
    direction: direction === PositionDirection.LONG ? "LONG" : "SHORT",
  });

  const orderParams = getMarketOrderParams({
    marketIndex: order.marketIndex,
    direction,
    baseAssetAmount: baseAmount,
    marketType: MarketType.PERP,
  });

  // For close_short with full size, use reduceOnly
  if (order.type === "close_short") {
    orderParams.reduceOnly = true;
  }

  const txSig = await client.placePerpOrder(orderParams);
  logger.info(`Order executed: ${txSig}`, {
    market: marketName,
    type: order.type,
  });
}

/** Execute all orders with error handling */
export async function executeOrders(
  orders: OrderAction[]
): Promise<RebalanceResult> {
  const executedOrders: OrderAction[] = [];
  const failedOrders: { order: OrderAction; error: string }[] = [];

  // Execute close/reduce orders first (deleverage before adding risk)
  const closeOrders = orders.filter(
    (o) => o.type === "close_short" || o.type === "reduce_short"
  );
  const openOrders = orders.filter(
    (o) => o.type === "open_short" || o.type === "increase_short"
  );

  for (const order of [...closeOrders, ...openOrders]) {
    try {
      await executeOrder(order);
      executedOrders.push(order);
      // Brief pause between orders to avoid rate limits
      await new Promise((r) => setTimeout(r, 500));
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.error(`Order failed: ${order.type} on market ${order.marketIndex}`, {
        error: errorMsg,
      });
      failedOrders.push({ order, error: errorMsg });
    }
  }

  return {
    orders,
    executedOrders,
    failedOrders,
    timestamp: Date.now(),
  };
}
