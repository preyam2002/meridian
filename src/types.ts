import type BN from "bn.js";

// ── Market & Funding ──

export interface MarketConfig {
  index: number;
  name: string;
  maxWeightPct: number;
}

export interface FundingRateEntry {
  slot: number;
  ts: number;
  marketIndex: number;
  marketName: string;
  fundingRate: number; // as decimal (e.g., 0.001 = 0.1%)
  fundingRateApr: number; // annualized
  oraclePriceTwap: number;
}

export interface MarketData {
  marketIndex: number;
  marketName: string;
  price: number;
  fundingRate: number;
  fundingRateApr: number;
  openInterest: number;
  volume24h: number;
  fundingHistory: FundingRateEntry[];
}

// ── Signals & Regime ──

export type MarketRegime = "risk-on" | "neutral" | "risk-off";

export interface MarketSignal {
  marketIndex: number;
  marketName: string;
  fundingZScore: number;
  fundingRateApr: number;
  weight: number; // 0-1, target allocation weight
  regime: MarketRegime;
}

export interface PortfolioSignal {
  regime: MarketRegime;
  totalExposurePct: number; // 0-100, how much capital to deploy
  marketSignals: MarketSignal[];
  crossCorrelation: number; // avg pairwise correlation
  timestamp: number;
}

// ── Positions ──

export interface PerpPosition {
  marketIndex: number;
  marketName: string;
  side: "long" | "short";
  size: number; // base asset qty
  notional: number; // USD value
  entryPrice: number;
  markPrice: number;
  unrealizedPnl: number;
  fundingPayment: number; // cumulative
}

export interface PortfolioState {
  totalEquity: number;
  freeCollateral: number;
  healthFactor: number;
  totalUnrealizedPnl: number;
  totalFundingPayment: number;
  positions: PerpPosition[];
  lendingYieldAccrued: number;
  timestamp: number;
}

// ── Risk ──

export interface RiskMetrics {
  healthFactor: number;
  currentDrawdownPct: number;
  peakEquity: number;
  maxDrawdownPct: number;
  totalExposurePct: number;
  singleMarketExposures: Map<number, number>;
  crossCorrelation: number;
  isCircuitBreakerActive: boolean;
  timestamp: number;
}

export interface RiskLimits {
  maxDrawdownPct: number;
  healthFactorMin: number;
  maxSingleMarketPct: number;
  maxTotalExposurePct: number;
  correlationAlertThreshold: number;
}

// ── Execution ──

export type OrderAction =
  | { type: "open_short"; marketIndex: number; size: number }
  | { type: "close_short"; marketIndex: number; size: number }
  | { type: "reduce_short"; marketIndex: number; size: number }
  | { type: "increase_short"; marketIndex: number; size: number };

export interface RebalanceResult {
  orders: OrderAction[];
  executedOrders: OrderAction[];
  failedOrders: { order: OrderAction; error: string }[];
  timestamp: number;
}

// ── Backtest ──

export interface BacktestConfig {
  startDate: Date;
  endDate: Date;
  initialCapital: number;
  markets: readonly MarketConfig[];
}

export interface BacktestResult {
  totalReturn: number;
  annualizedReturn: number;
  sharpeRatio: number;
  maxDrawdown: number;
  calmarRatio: number;
  winRate: number;
  totalTrades: number;
  dailyReturns: { date: string; cumReturn: number; drawdown: number }[];
  fundingPnl: number;
  lendingPnl: number;
  tradingPnl: number;
}

// ── Vault ──

export interface VaultState {
  address: string;
  totalAssets: number;
  totalShares: number;
  assetPerShare: number;
  idleAssets: number;
  deployedAssets: number;
  pendingWithdrawals: number;
}
