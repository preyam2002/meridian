"use client";

import { useEffect, useState } from "react";

interface FundingRate {
  marketName: string;
  fundingRateApr: number;
  price: number;
  openInterest: number;
}

interface RawFundingRate {
  fundingRate: string;
  oraclePriceTwap: string;
}

interface PortfolioSnapshot {
  equity: number;
  pnl: number;
  healthFactor: number;
  positions: {
    market: string;
    side: string;
    size: number;
    notional: number;
    pnl: number;
  }[];
}

const DRIFT_API = "https://data.api.drift.trade";

const MARKETS = [
  { index: 0, name: "SOL-PERP" },
  { index: 1, name: "BTC-PERP" },
  { index: 2, name: "ETH-PERP" },
  { index: 3, name: "APT-PERP" },
  { index: 4, name: "1MBONK-PERP" },
];

async function fetchLiveFunding(): Promise<FundingRate[]> {
  try {
    const results = await Promise.all(
      MARKETS.map(async (m) => {
        const res = await fetch(
          `${DRIFT_API}/fundingRates?marketName=${m.name}`
        );
        const data = (await res.json()) as { fundingRates?: RawFundingRate[] };
        const latest = data.fundingRates?.[0];
        if (!latest) return null;
        const rate =
          parseFloat(latest.fundingRate) /
          1e9 /
          (parseFloat(latest.oraclePriceTwap) / 1e6);
        return {
          marketName: m.name,
          fundingRateApr: rate * 24 * 365 * 100,
          price: parseFloat(latest.oraclePriceTwap) / 1e6,
          openInterest: 0,
        };
      })
    );
    return results.filter((r): r is FundingRate => r !== null);
  } catch {
    return [];
  }
}

function StatCard({
  label,
  value,
  sub,
  color,
}: {
  label: string;
  value: string;
  sub?: string;
  color?: string;
}) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
      <div className="text-xs font-medium uppercase tracking-wider text-zinc-500">
        {label}
      </div>
      <div className={`mt-1 text-2xl font-semibold ${color ?? "text-zinc-100"}`}>
        {value}
      </div>
      {sub && <div className="mt-0.5 text-xs text-zinc-500">{sub}</div>}
    </div>
  );
}

function FundingTable({ rates }: { rates: FundingRate[] }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 overflow-hidden">
      <div className="px-5 py-3 border-b border-zinc-800">
        <h3 className="text-sm font-medium text-zinc-300">
          Live Funding Rates
        </h3>
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-zinc-800 text-zinc-500">
            <th className="px-5 py-2.5 text-left font-medium">Market</th>
            <th className="px-5 py-2.5 text-right font-medium">
              Funding APR
            </th>
            <th className="px-5 py-2.5 text-right font-medium">Price</th>
            <th className="px-5 py-2.5 text-right font-medium">Signal</th>
          </tr>
        </thead>
        <tbody>
          {rates.map((r) => (
            <tr
              key={r.marketName}
              className="border-b border-zinc-800/50 hover:bg-zinc-800/30"
            >
              <td className="px-5 py-3 font-mono font-medium">
                {r.marketName}
              </td>
              <td
                className={`px-5 py-3 text-right font-mono ${
                  r.fundingRateApr > 10
                    ? "text-emerald-400"
                    : r.fundingRateApr > 0
                      ? "text-amber-400"
                      : "text-red-400"
                }`}
              >
                {r.fundingRateApr.toFixed(2)}%
              </td>
              <td className="px-5 py-3 text-right font-mono text-zinc-400">
                ${r.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}
              </td>
              <td className="px-5 py-3 text-right">
                <span
                  className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${
                    r.fundingRateApr > 10
                      ? "bg-emerald-500/20 text-emerald-400"
                      : r.fundingRateApr > 5
                        ? "bg-amber-500/20 text-amber-400"
                        : "bg-zinc-700 text-zinc-400"
                  }`}
                >
                  {r.fundingRateApr > 10
                    ? "STRONG"
                    : r.fundingRateApr > 5
                      ? "MODERATE"
                      : "WEAK"}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Dashboard() {
  const [rates, setRates] = useState<FundingRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  useEffect(() => {
    const load = async () => {
      const data = await fetchLiveFunding();
      setRates(data);
      setLoading(false);
      setLastUpdate(new Date());
    };
    load();
    const interval = setInterval(load, 60_000); // refresh every 60s
    return () => clearInterval(interval);
  }, []);

  const avgApr =
    rates.length > 0
      ? rates.reduce((s, r) => s + r.fundingRateApr, 0) / rates.length
      : 0;
  const strongMarkets = rates.filter((r) => r.fundingRateApr > 10).length;

  return (
    <div className="min-h-screen p-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="mb-8">
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-emerald-500 to-cyan-500" />
          <h1 className="text-2xl font-bold tracking-tight">Meridian</h1>
        </div>
        <p className="mt-1 text-sm text-zinc-500">
          Systematic cross-market funding rate capture on Drift
        </p>
      </div>

      {/* Stats */}
      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatCard
          label="Avg Funding APR"
          value={loading ? "..." : `${avgApr.toFixed(2)}%`}
          color={avgApr > 10 ? "text-emerald-400" : "text-zinc-100"}
        />
        <StatCard
          label="Strong Markets"
          value={loading ? "..." : `${strongMarkets} / ${rates.length}`}
          sub="> 10% APR"
        />
        <StatCard
          label="Regime"
          value={avgApr > 15 ? "Risk-On" : avgApr > 5 ? "Neutral" : "Risk-Off"}
          color={
            avgApr > 15
              ? "text-emerald-400"
              : avgApr > 5
                ? "text-amber-400"
                : "text-red-400"
          }
        />
        <StatCard
          label="Last Update"
          value={
            lastUpdate
              ? lastUpdate.toLocaleTimeString()
              : "..."
          }
          sub="Refreshes every 60s"
        />
      </div>

      {/* Strategy Overview */}
      <div className="mb-6 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <h3 className="text-sm font-medium text-zinc-300 mb-3">
          Strategy Overview
        </h3>
        <div className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
          <div>
            <span className="text-zinc-500">Type</span>
            <p className="font-medium">Delta-Neutral Basis</p>
          </div>
          <div>
            <span className="text-zinc-500">Markets</span>
            <p className="font-medium">{MARKETS.length} Drift Perps</p>
          </div>
          <div>
            <span className="text-zinc-500">Max Drawdown</span>
            <p className="font-medium">5%</p>
          </div>
          <div>
            <span className="text-zinc-500">Health Floor</span>
            <p className="font-medium">1.50</p>
          </div>
        </div>
      </div>

      {/* Funding Table */}
      {loading ? (
        <div className="flex items-center justify-center py-20 text-zinc-500">
          Loading market data...
        </div>
      ) : (
        <FundingTable rates={rates} />
      )}

      {/* Footer */}
      <div className="mt-8 text-center text-xs text-zinc-600">
        Meridian Vault — Ranger Build-A-Bear Hackathon 2026
      </div>
    </div>
  );
}
