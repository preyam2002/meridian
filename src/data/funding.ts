import { config } from "../config.js";
import type { FundingRateEntry, MarketData, MarketConfig } from "../types.js";
import { logger } from "../logger.js";

const DRIFT_API = config.drift.dataApiUrl;

interface RawFundingRate {
  slot: number;
  ts: string;
  fundingRate: string;
  oraclePriceTwap: string;
  marketIndex: number;
  marketName?: string;
}

interface RawContract {
  marketIndex: number;
  marketName: string;
  fundingRate: string;
  openInterest: string;
  volume24h?: string;
  oraclePrice?: string;
}

/** Convert raw Drift funding rate to decimal percentage and APR */
function parseFundingRate(raw: RawFundingRate): FundingRateEntry {
  const fundingRate =
    parseFloat(raw.fundingRate) / 1e9 / (parseFloat(raw.oraclePriceTwap) / 1e6);
  const fundingRateApr = fundingRate * 24 * 365 * 100;
  return {
    slot: raw.slot,
    ts: Number(raw.ts),
    marketIndex: raw.marketIndex,
    marketName: raw.marketName ?? `MARKET-${raw.marketIndex}`,
    fundingRate,
    fundingRateApr,
    oraclePriceTwap: parseFloat(raw.oraclePriceTwap) / 1e6,
  };
}

/** Fetch funding rate history for a single market */
export async function fetchFundingRates(
  marketName: string
): Promise<FundingRateEntry[]> {
  const url = `${DRIFT_API}/fundingRates?marketName=${marketName}`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { fundingRates: RawFundingRate[] };
    return data.fundingRates.map(parseFundingRate);
  } catch (err) {
    logger.error(`Failed to fetch funding rates for ${marketName}`, { err });
    return [];
  }
}

/** Fetch current contract info (funding + OI) for all markets */
export async function fetchContracts(): Promise<Map<number, RawContract>> {
  const url = `${DRIFT_API}/contracts`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { contracts: RawContract[] };
    const map = new Map<number, RawContract>();
    for (const c of data.contracts) {
      map.set(c.marketIndex, c);
    }
    return map;
  } catch (err) {
    logger.error("Failed to fetch contracts", { err });
    return new Map();
  }
}

/** Build complete market data for all configured markets */
export async function fetchAllMarketData(
  markets: readonly MarketConfig[]
): Promise<MarketData[]> {
  const [contracts, ...fundingHistories] = await Promise.all([
    fetchContracts(),
    ...markets.map((m) => fetchFundingRates(m.name)),
  ]);

  return markets.map((m, i) => {
    const contract = contracts.get(m.index);
    const history = fundingHistories[i] ?? [];
    const latestFunding = history[0];

    return {
      marketIndex: m.index,
      marketName: m.name,
      price: contract?.oraclePrice
        ? parseFloat(contract.oraclePrice) / 1e6
        : latestFunding?.oraclePriceTwap ?? 0,
      fundingRate: latestFunding?.fundingRate ?? 0,
      fundingRateApr: latestFunding?.fundingRateApr ?? 0,
      openInterest: contract?.openInterest
        ? parseFloat(contract.openInterest) / 1e9
        : 0,
      volume24h: contract?.volume24h
        ? parseFloat(contract.volume24h) / 1e6
        : 0,
      fundingHistory: history,
    };
  });
}
