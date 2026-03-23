import { PublicKey, Connection, Keypair } from "@solana/web3.js";
import { readFileSync } from "fs";
import { resolve } from "path";
import "dotenv/config";

function loadKeypair(path: string): Keypair {
  const resolved = path.startsWith("~")
    ? path.replace("~", process.env.HOME!)
    : resolve(path);
  const secret = JSON.parse(readFileSync(resolved, "utf-8"));
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

function env(key: string, fallback?: string): string {
  const val = process.env[key] ?? fallback;
  if (!val) throw new Error(`Missing env: ${key}`);
  return val;
}

export const config = {
  rpc: {
    url: env("RPC_URL", "https://api.mainnet-beta.solana.com"),
    commitment: "confirmed" as const,
  },

  wallet: {
    keypairPath: env("KEYPAIR_PATH", "~/.config/solana/id.json"),
    get keypair() {
      return loadKeypair(this.keypairPath);
    },
  },

  vault: {
    address: process.env.VAULT_ADDRESS
      ? new PublicKey(process.env.VAULT_ADDRESS)
      : null,
    assetMint: new PublicKey(
      env(
        "VAULT_ASSET_MINT",
        "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
      )
    ), // USDC
    name: "Meridian Vault",
    description: "Systematic cross-market funding rate capture on Drift",
    managementFeeBps: 100, // 1%
    performanceFeeBps: 1000, // 10%
    withdrawalWaitingPeriodSec: 3600, // 1 hour
  },

  strategy: {
    maxDrawdownPct: Number(env("MAX_DRAWDOWN_PCT", "5")),
    healthFactorMin: Number(env("HEALTH_FACTOR_MIN", "1.5")),
    maxSingleMarketPct: Number(env("MAX_SINGLE_MARKET_PCT", "30")),
    rebalanceIntervalMs: Number(env("REBALANCE_INTERVAL_MS", "300000")), // 5 min
    fundingRateLookbackHours: Number(
      env("FUNDING_RATE_LOOKBACK_HOURS", "168")
    ), // 7 days

    // Markets to trade (Drift perp market indices)
    // Selected by 30-day funding rate scan — only consistently positive markets
    markets: [
      { index: 0, name: "SOL-PERP", maxWeightPct: 15 },
      { index: 1, name: "BTC-PERP", maxWeightPct: 15 },
      { index: 2, name: "ETH-PERP", maxWeightPct: 15 },
      { index: 4, name: "1MBONK-PERP", maxWeightPct: 15 },
      { index: 7, name: "DOGE-PERP", maxWeightPct: 10 },
      { index: 9, name: "SUI-PERP", maxWeightPct: 10 },
      { index: 8, name: "BNB-PERP", maxWeightPct: 10 },
      { index: 6, name: "ARB-PERP", maxWeightPct: 10 },
    ],

    // Regime detection params
    regime: {
      lookbackHours: 168, // 7 days
      riskOnZScoreThreshold: 0.5, // funding z-score above this = risk-on
      riskOffZScoreThreshold: -0.5, // below this = risk-off
      correlationAlertThreshold: 0.85, // cross-market correlation spike
    },

    // Position sizing
    kellyFraction: 0.5, // half-Kelly for safety
    minFundingRateApr: 5, // don't trade if annualized funding < 5%

    // Strategy mode: "conservative" | "balanced" | "aggressive"
    mode: env("STRATEGY_MODE", "balanced") as "conservative" | "balanced" | "aggressive",

    // V2 features
    momentumWindow: 3, // days for momentum confirmation
    volatilityScaling: true, // scale position size inversely with volatility
    dynamicThreshold: true, // adjust funding threshold based on cross-market median
  },

  drift: {
    dataApiUrl: "https://data.api.drift.trade",
  },
} as const;

export const getConnection = () =>
  new Connection(config.rpc.url, config.rpc.commitment);
