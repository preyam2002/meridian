"use client";

import { useEffect, useState } from "react";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";

// ── Types ──

interface MarketRate {
  market: string;
  index: number;
  latestApr: number;
  avg24hApr: number;
  avg7dApr: number;
  price: number;
  positivePct: number;
  signal: string;
  history: { apr: number; ts: number }[];
}

interface MonteCarloResult {
  trials: number;
  medianReturn: number;
  p5Return: number;
  p25Return: number;
  p75Return: number;
  p95Return: number;
  probPositive: number;
  probAbove10Pct: number;
}

interface BacktestData {
  config: { startDate: string; endDate: string; initialCapital: number; markets: string[] };
  metrics: {
    totalReturn: number;
    annualizedReturn: number;
    sharpeRatio: number;
    maxDrawdown: number;
    calmarRatio: number;
    winRate: number;
    fundingPnl: number;
    lendingPnl: number;
    tradingCosts: number;
  };
  equityCurve: { date: string; equity: number; return: number; deployedPct: number }[];
  marketAttribution: { market: string; pnl: number }[];
  dailyBreakdown: {
    date: string;
    funding: number;
    lending: number;
    costs: number;
    net: number;
    markets: { name: string; apr: number; weight: number; pnl: number }[];
  }[];
  monteCarlo?: { "90d": MonteCarloResult; "365d": MonteCarloResult } | null;
  sensitivity?: {
    capital: { capital: number; annualizedReturn: number; sharpe: number; winRate: number }[];
    marketSubsets: { name: string; annualizedReturn: number; sharpe: number; winRate: number }[];
  };
  hackathonWindow?: {
    totalReturn: number;
    annualizedReturn: number;
    sharpeRatio: number;
    maxDrawdown: number;
    winRate: number;
  };
  sortino?: number | string;
}

// ── Components ──

function StatCard({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 backdrop-blur">
      <div className="text-[11px] font-medium uppercase tracking-widest text-zinc-500">{label}</div>
      <div className={`mt-1 text-xl font-semibold tabular-nums ${color ?? "text-zinc-100"}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-zinc-600">{sub}</div>}
    </div>
  );
}

function SectionHeader({ title, right }: { title: string; right?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <h3 className="text-sm font-semibold text-zinc-300">{title}</h3>
      {right}
    </div>
  );
}

function EquityChart({ data }: { data: BacktestData["equityCurve"] }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Equity Curve" right={<span className="text-xs text-zinc-600">30-day backtest</span>} />
      <ResponsiveContainer width="100%" height={240}>
        <AreaChart data={data} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#34d399" stopOpacity={0.3} />
              <stop offset="100%" stopColor="#34d399" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
          <XAxis dataKey="date" tick={{ fontSize: 10, fill: "#71717a" }} tickFormatter={(v) => v.slice(5)} />
          <YAxis tick={{ fontSize: 10, fill: "#71717a" }} domain={["dataMin - 10", "dataMax + 10"]} tickFormatter={(v: number) => `$${(v / 1000).toFixed(1)}k`} />
          <Tooltip
            contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
            formatter={(v: number) => [`$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`, "Equity"]}
            labelFormatter={(l) => `Date: ${l}`}
          />
          <Area type="monotone" dataKey="equity" stroke="#34d399" strokeWidth={2} fill="url(#eqGrad)" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function DailyPnlChart({ data }: { data: BacktestData["dailyBreakdown"] }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Daily P&L" />
      <ResponsiveContainer width="100%" height={200}>
        <BarChart data={data} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
          <XAxis dataKey="date" tick={{ fontSize: 10, fill: "#71717a" }} tickFormatter={(v) => v.slice(5)} />
          <YAxis tick={{ fontSize: 10, fill: "#71717a" }} tickFormatter={(v: number) => `$${v.toFixed(0)}`} />
          <Tooltip
            contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
            formatter={(v: number, name: string) => [`$${v.toFixed(2)}`, name]}
          />
          <Bar dataKey="funding" stackId="a" fill="#34d399" name="Funding" radius={[0, 0, 0, 0]} />
          <Bar dataKey="lending" stackId="a" fill="#60a5fa" name="Lending" radius={[0, 0, 0, 0]} />
          <Bar dataKey="costs" stackId="b" fill="#ef4444" name="Costs" radius={[0, 0, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function MarketAttributionChart({ data }: { data: BacktestData["marketAttribution"] }) {
  const colors = ["#34d399", "#60a5fa", "#a78bfa", "#fbbf24", "#f87171", "#fb923c", "#38bdf8", "#e879f9"];
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="P&L by Market" />
      <ResponsiveContainer width="100%" height={200}>
        <BarChart data={data} layout="vertical" margin={{ top: 5, right: 5, bottom: 0, left: 60 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
          <XAxis type="number" tick={{ fontSize: 10, fill: "#71717a" }} tickFormatter={(v: number) => `$${v.toFixed(0)}`} />
          <YAxis type="category" dataKey="market" tick={{ fontSize: 11, fill: "#a1a1aa" }} width={80} />
          <Tooltip
            contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
            formatter={(v: number) => [`$${v.toFixed(2)}`, "P&L"]}
          />
          <Bar dataKey="pnl" radius={[0, 4, 4, 0]}>
            {data.map((_, i) => (
              <Cell key={i} fill={data[i].pnl >= 0 ? colors[i % colors.length] : "#ef4444"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function FundingTable({ markets }: { markets: MarketRate[] }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 overflow-hidden">
      <div className="px-5 py-3 border-b border-zinc-800">
        <h3 className="text-sm font-semibold text-zinc-300">Live Funding Rates</h3>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 text-zinc-500">
              <th className="px-4 py-2.5 text-left font-medium text-[11px] uppercase tracking-wider">Market</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">Latest</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">24h Avg</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">7d Avg</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">Positive %</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">Price</th>
              <th className="px-4 py-2.5 text-center font-medium text-[11px] uppercase tracking-wider">Signal</th>
            </tr>
          </thead>
          <tbody>
            {markets.map((m) => (
              <tr key={m.market} className="border-b border-zinc-800/40 hover:bg-zinc-800/20 transition-colors">
                <td className="px-4 py-3 font-mono font-medium text-zinc-200">{m.market}</td>
                <td className={`px-4 py-3 text-right font-mono tabular-nums ${m.latestApr > 5 ? "text-emerald-400" : m.latestApr > 0 ? "text-amber-400" : "text-red-400"}`}>
                  {m.latestApr.toFixed(2)}%
                </td>
                <td className={`px-4 py-3 text-right font-mono tabular-nums ${m.avg24hApr > 5 ? "text-emerald-400" : m.avg24hApr > 0 ? "text-zinc-400" : "text-red-400"}`}>
                  {m.avg24hApr.toFixed(2)}%
                </td>
                <td className={`px-4 py-3 text-right font-mono tabular-nums ${m.avg7dApr > 10 ? "text-emerald-400" : m.avg7dApr > 5 ? "text-amber-400" : m.avg7dApr > 0 ? "text-zinc-400" : "text-red-400"}`}>
                  {m.avg7dApr.toFixed(2)}%
                </td>
                <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-400">
                  {m.positivePct.toFixed(0)}%
                </td>
                <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-500">
                  ${m.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                </td>
                <td className="px-4 py-3 text-center">
                  <span className={`inline-block rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                    m.signal === "STRONG" ? "bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/20" :
                    m.signal === "GOOD" ? "bg-blue-500/15 text-blue-400 ring-1 ring-blue-500/20" :
                    m.signal === "WEAK" ? "bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/20" :
                    "bg-red-500/15 text-red-400 ring-1 ring-red-500/20"
                  }`}>
                    {m.signal}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DeploymentChart({ data }: { data: BacktestData["equityCurve"] }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Capital Deployment %" right={<span className="text-xs text-zinc-600">% of capital actively trading</span>} />
      <ResponsiveContainer width="100%" height={160}>
        <AreaChart data={data} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="depGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#60a5fa" stopOpacity={0.3} />
              <stop offset="100%" stopColor="#60a5fa" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
          <XAxis dataKey="date" tick={{ fontSize: 10, fill: "#71717a" }} tickFormatter={(v) => v.slice(5)} />
          <YAxis tick={{ fontSize: 10, fill: "#71717a" }} domain={[0, 100]} tickFormatter={(v: number) => `${v}%`} />
          <Tooltip
            contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
            formatter={(v: number) => [`${v.toFixed(1)}%`, "Deployed"]}
          />
          <Area type="stepAfter" dataKey="deployedPct" stroke="#60a5fa" strokeWidth={2} fill="url(#depGrad)" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function MonteCarloPanel({ mc }: { mc: NonNullable<BacktestData["monteCarlo"]> }) {
  const data = [
    { horizon: "90-Day", ...mc["90d"] },
    { horizon: "365-Day", ...mc["365d"] },
  ];
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Monte Carlo Simulation" right={<span className="text-xs text-zinc-600">10,000 bootstrap trials</span>} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 text-zinc-500">
              <th className="px-3 py-2 text-left font-medium text-[11px] uppercase tracking-wider">Horizon</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">Median</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">5th Pctl</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">95th Pctl</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">P(+)</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">P({">"}10%)</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.horizon} className="border-b border-zinc-800/40">
                <td className="px-3 py-2.5 font-medium text-zinc-200">{d.horizon}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-400">{d.medianReturn.toFixed(2)}%</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-400">{d.p5Return.toFixed(2)}%</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-400">{d.p95Return.toFixed(2)}%</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-300">{(d.probPositive * 100).toFixed(1)}%</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-400">{(d.probAbove10Pct * 100).toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Confidence interval bar visualization */}
      <div className="mt-4 space-y-3">
        {data.map((d) => (
          <div key={d.horizon}>
            <div className="text-[11px] text-zinc-500 mb-1">{d.horizon} Return Distribution</div>
            <div className="relative h-8 rounded-lg bg-zinc-800 overflow-hidden">
              {/* P5 to P95 range */}
              <div
                className="absolute top-0 h-full bg-emerald-500/20 border-l border-r border-emerald-500/40"
                style={{
                  left: `${Math.max(0, (d.p5Return / (d.p95Return * 1.2)) * 100)}%`,
                  width: `${((d.p95Return - d.p5Return) / (d.p95Return * 1.2)) * 100}%`,
                }}
              />
              {/* P25 to P75 range */}
              <div
                className="absolute top-0 h-full bg-emerald-500/30"
                style={{
                  left: `${Math.max(0, (d.p25Return / (d.p95Return * 1.2)) * 100)}%`,
                  width: `${((d.p75Return - d.p25Return) / (d.p95Return * 1.2)) * 100}%`,
                }}
              />
              {/* Median line */}
              <div
                className="absolute top-0 h-full w-0.5 bg-emerald-400"
                style={{ left: `${(d.medianReturn / (d.p95Return * 1.2)) * 100}%` }}
              />
              {/* Labels */}
              <div className="absolute inset-0 flex items-center px-2">
                <span className="text-[10px] font-mono text-zinc-400 mr-auto">{d.p5Return.toFixed(1)}%</span>
                <span className="text-[10px] font-mono text-emerald-400 font-semibold">{d.medianReturn.toFixed(1)}%</span>
                <span className="text-[10px] font-mono text-zinc-400 ml-auto">{d.p95Return.toFixed(1)}%</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SensitivityPanel({ data }: { data: NonNullable<BacktestData["sensitivity"]> }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Sensitivity Analysis" />
      <div className="space-y-4">
        <div>
          <div className="text-[11px] font-medium uppercase tracking-widest text-zinc-500 mb-2">Market Subset Performance</div>
          <div className="space-y-2">
            {data.marketSubsets.map((s) => {
              const maxReturn = Math.max(...data.marketSubsets.map((x) => x.annualizedReturn));
              return (
                <div key={s.name} className="flex items-center gap-3">
                  <div className="w-40 text-xs text-zinc-400 truncate">{s.name}</div>
                  <div className="flex-1 h-5 rounded bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full rounded bg-gradient-to-r from-emerald-500/60 to-emerald-400/40 flex items-center px-2"
                      style={{ width: `${(s.annualizedReturn / maxReturn) * 100}%` }}
                    >
                      <span className="text-[10px] font-mono text-zinc-100">{s.annualizedReturn.toFixed(1)}%</span>
                    </div>
                  </div>
                  <div className="w-16 text-right text-[10px] font-mono text-zinc-500">S: {s.sharpe.toFixed(0)}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function RiskMetricsPanel({ bt, sortino }: { bt: BacktestData["metrics"]; sortino?: number | string }) {
  const metrics = [
    { label: "Max Drawdown", value: `${bt.maxDrawdown.toFixed(3)}%`, threshold: 5, current: bt.maxDrawdown, color: bt.maxDrawdown < 1 ? "text-emerald-400" : bt.maxDrawdown < 3 ? "text-amber-400" : "text-red-400" },
    { label: "Sharpe Ratio", value: bt.sharpeRatio.toFixed(1), threshold: null, current: null, color: "text-zinc-100" },
    { label: "Sortino Ratio", value: sortino === "Infinity" || sortino === Infinity ? "Inf" : typeof sortino === "number" ? sortino.toFixed(2) : "--", threshold: null, current: null, color: "text-zinc-100" },
    { label: "Calmar Ratio", value: bt.calmarRatio > 1000 ? "Inf" : bt.calmarRatio.toFixed(1), threshold: null, current: null, color: "text-zinc-100" },
    { label: "Win Rate", value: `${bt.winRate.toFixed(0)}%`, threshold: null, current: null, color: bt.winRate >= 90 ? "text-emerald-400" : "text-zinc-100" },
  ];

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Risk Metrics" />
      <div className="space-y-3">
        {metrics.map((m) => (
          <div key={m.label} className="flex items-center justify-between">
            <span className="text-xs text-zinc-500">{m.label}</span>
            <span className={`text-sm font-mono font-semibold tabular-nums ${m.color}`}>{m.value}</span>
          </div>
        ))}
        {/* Drawdown gauge */}
        <div className="mt-2">
          <div className="text-[11px] text-zinc-500 mb-1">Drawdown vs 5% Circuit Breaker</div>
          <div className="h-3 rounded-full bg-zinc-800 overflow-hidden relative">
            <div
              className="h-full rounded-full bg-emerald-500/60"
              style={{ width: `${Math.max(1, (bt.maxDrawdown / 5) * 100)}%` }}
            />
            <div className="absolute right-0 top-0 h-full w-0.5 bg-red-500/60" />
          </div>
          <div className="flex justify-between mt-0.5">
            <span className="text-[9px] text-zinc-600">{bt.maxDrawdown.toFixed(3)}%</span>
            <span className="text-[9px] text-red-500/60">5.0% limit</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function HackathonComparison({ base, hackathon }: { base: BacktestData["metrics"]; hackathon: NonNullable<BacktestData["hackathonWindow"]> }) {
  const rows = [
    { label: "Annualized Return", base: `${base.annualizedReturn.toFixed(2)}%`, hack: `${hackathon.annualizedReturn.toFixed(2)}%` },
    { label: "Total Return", base: `${base.totalReturn.toFixed(3)}%`, hack: `${hackathon.totalReturn.toFixed(3)}%` },
    { label: "Sharpe Ratio", base: base.sharpeRatio.toFixed(1), hack: hackathon.sharpeRatio.toFixed(1) },
    { label: "Max Drawdown", base: `${base.maxDrawdown.toFixed(3)}%`, hack: `${hackathon.maxDrawdown.toFixed(3)}%` },
    { label: "Win Rate", base: `${base.winRate.toFixed(0)}%`, hack: `${hackathon.winRate.toFixed(0)}%` },
  ];

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Period Comparison" right={<span className="text-xs text-zinc-600">30-day vs hackathon window</span>} />
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-zinc-800 text-zinc-500">
            <th className="py-2 text-left font-medium text-[11px] uppercase tracking-wider">Metric</th>
            <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">30-Day</th>
            <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Hackathon</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-b border-zinc-800/40">
              <td className="py-2 text-zinc-400">{r.label}</td>
              <td className="py-2 text-right font-mono tabular-nums text-zinc-200">{r.base}</td>
              <td className="py-2 text-right font-mono tabular-nums text-emerald-400">{r.hack}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Main Dashboard ──

export default function Dashboard() {
  const [markets, setMarkets] = useState<MarketRate[]>([]);
  const [backtest, setBacktest] = useState<BacktestData | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"overview" | "markets" | "backtest">("overview");

  useEffect(() => {
    async function loadData() {
      const [fundingRes, btRes] = await Promise.all([
        fetch("/api/funding"),
        fetch("/backtest.json").catch(() => null),
      ]);
      const fundingData = (await fundingRes.json()) as { markets?: MarketRate[] };
      setMarkets(fundingData.markets ?? []);
      if (btRes?.ok) {
        const btData = (await btRes.json()) as BacktestData;
        setBacktest(btData);
      }
      setLoading(false);
    }
    loadData();

    const interval = setInterval(async () => {
      const res = await fetch("/api/funding");
      const data = (await res.json()) as { markets?: MarketRate[] };
      setMarkets(data.markets ?? []);
    }, 60_000);
    return () => clearInterval(interval);
  }, []);

  const avgApr = markets.length ? markets.reduce((s, m) => s + m.avg7dApr, 0) / markets.length : 0;
  const strongCount = markets.filter((m) => m.avg7dApr > 10).length;
  const bt = backtest?.metrics;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Header */}
      <header className="border-b border-zinc-800/50 bg-zinc-950/80 backdrop-blur-xl sticky top-0 z-50">
        <div className="mx-auto max-w-7xl px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-emerald-400 to-cyan-400 flex items-center justify-center text-xs font-bold text-zinc-950">M</div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">Meridian</h1>
              <p className="text-[11px] text-zinc-500">Cross-market funding rate capture on Drift</p>
            </div>
          </div>
          <div className="flex gap-1 rounded-lg bg-zinc-900 p-1">
            {(["overview", "markets", "backtest"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === t ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {t.charAt(0).toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-6 space-y-6">
        {loading ? (
          <div className="flex items-center justify-center py-32 text-zinc-500">Loading...</div>
        ) : tab === "overview" ? (
          <>
            {/* Key Metrics */}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">
              <StatCard label="Avg 7d Funding" value={`${avgApr.toFixed(1)}%`} sub="APR across markets" color={avgApr > 10 ? "text-emerald-400" : avgApr > 0 ? "text-amber-400" : "text-red-400"} />
              <StatCard label="Strong Markets" value={`${strongCount}/${markets.length}`} sub="> 10% APR" />
              <StatCard label="Backtest Return" value={bt ? `${bt.annualizedReturn.toFixed(1)}%` : "—"} sub="Annualized" color="text-emerald-400" />
              <StatCard label="Win Rate" value={bt ? `${bt.winRate.toFixed(0)}%` : "—"} sub="Daily" color="text-emerald-400" />
              <StatCard label="Max Drawdown" value={bt ? `${bt.maxDrawdown.toFixed(2)}%` : "—"} sub="Peak to trough" color="text-emerald-400" />
              <StatCard label="Sharpe" value={bt ? `${bt.sharpeRatio.toFixed(1)}` : "—"} sub="Annualized" />
            </div>

            {/* Charts row */}
            {backtest && (
              <div className="grid gap-4 lg:grid-cols-2">
                <EquityChart data={backtest.equityCurve} />
                <DailyPnlChart data={backtest.dailyBreakdown} />
              </div>
            )}

            {/* Bottom row */}
            {backtest && (
              <div className="grid gap-4 lg:grid-cols-2">
                <MarketAttributionChart data={backtest.marketAttribution} />
                <DeploymentChart data={backtest.equityCurve} />
              </div>
            )}

            {/* Monte Carlo summary on overview */}
            {backtest?.monteCarlo && (
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
                <SectionHeader title="Monte Carlo Projections" right={<span className="text-xs text-zinc-600">10,000 bootstrap trials</span>} />
                <div className="grid grid-cols-2 gap-6 md:grid-cols-4">
                  <div>
                    <div className="text-[11px] text-zinc-500 uppercase tracking-wider">90d Median</div>
                    <div className="text-lg font-semibold font-mono text-emerald-400">{backtest.monteCarlo["90d"].medianReturn.toFixed(2)}%</div>
                    <div className="text-[10px] text-zinc-600">[{backtest.monteCarlo["90d"].p5Return.toFixed(1)}, {backtest.monteCarlo["90d"].p95Return.toFixed(1)}] 90% CI</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-zinc-500 uppercase tracking-wider">1yr Median</div>
                    <div className="text-lg font-semibold font-mono text-emerald-400">{backtest.monteCarlo["365d"].medianReturn.toFixed(2)}%</div>
                    <div className="text-[10px] text-zinc-600">[{backtest.monteCarlo["365d"].p5Return.toFixed(1)}, {backtest.monteCarlo["365d"].p95Return.toFixed(1)}] 90% CI</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-zinc-500 uppercase tracking-wider">P(Positive) 1yr</div>
                    <div className="text-lg font-semibold font-mono text-emerald-400">{(backtest.monteCarlo["365d"].probPositive * 100).toFixed(0)}%</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-zinc-500 uppercase tracking-wider">Sortino Ratio</div>
                    <div className="text-lg font-semibold font-mono text-zinc-100">{backtest?.sortino === "Infinity" ? "Inf" : typeof backtest?.sortino === "number" ? backtest.sortino.toFixed(2) : "--"}</div>
                    <div className="text-[10px] text-zinc-600">No negative return days</div>
                  </div>
                </div>
              </div>
            )}

            {/* Strategy info */}
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <SectionHeader title="Strategy" />
              <div className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm md:grid-cols-4">
                <div><span className="text-zinc-500">Type</span><p className="font-medium">Delta-Neutral Basis</p></div>
                <div><span className="text-zinc-500">Markets</span><p className="font-medium">8 Drift Perps</p></div>
                <div><span className="text-zinc-500">Regime Detection</span><p className="font-medium">3-State Adaptive</p></div>
                <div><span className="text-zinc-500">Position Sizing</span><p className="font-medium">Half-Kelly</p></div>
                <div><span className="text-zinc-500">Max Drawdown Limit</span><p className="font-medium">5%</p></div>
                <div><span className="text-zinc-500">Health Factor Floor</span><p className="font-medium">1.50</p></div>
                <div><span className="text-zinc-500">Market Cap</span><p className="font-medium">30% per market</p></div>
                <div><span className="text-zinc-500">Vault Asset</span><p className="font-medium">USDC</p></div>
              </div>
            </div>
          </>
        ) : tab === "markets" ? (
          <FundingTable markets={markets} />
        ) : (
          <>
            {backtest ? (
              <>
                {/* Top metrics row */}
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
                  <StatCard label="Total Return" value={`${bt!.totalReturn.toFixed(3)}%`} sub={`${backtest.config.startDate} → ${backtest.config.endDate}`} color="text-emerald-400" />
                  <StatCard label="Annualized" value={`${bt!.annualizedReturn.toFixed(1)}%`} color="text-emerald-400" />
                  <StatCard label="Sharpe Ratio" value={bt!.sharpeRatio.toFixed(1)} />
                  <StatCard label="Sortino" value={backtest.sortino === "Infinity" ? "Inf" : typeof backtest.sortino === "number" ? backtest.sortino.toFixed(1) : "--"} />
                  <StatCard label="Win Rate" value={`${bt!.winRate.toFixed(0)}%`} color="text-emerald-400" />
                  <StatCard label="Max Drawdown" value={`${bt!.maxDrawdown.toFixed(3)}%`} color="text-emerald-400" />
                  <StatCard label="MC 1yr Median" value={backtest.monteCarlo ? `${backtest.monteCarlo["365d"].medianReturn.toFixed(1)}%` : "--"} sub="100% P(+)" color="text-emerald-400" />
                </div>

                {/* Equity + Risk side-by-side */}
                <div className="grid gap-4 lg:grid-cols-3">
                  <div className="lg:col-span-2">
                    <EquityChart data={backtest.equityCurve} />
                  </div>
                  <RiskMetricsPanel bt={bt!} sortino={backtest.sortino} />
                </div>

                {/* P&L charts */}
                <div className="grid gap-4 lg:grid-cols-2">
                  <DailyPnlChart data={backtest.dailyBreakdown} />
                  <MarketAttributionChart data={backtest.marketAttribution} />
                </div>

                {/* Monte Carlo + Sensitivity */}
                <div className="grid gap-4 lg:grid-cols-2">
                  {backtest.monteCarlo && <MonteCarloPanel mc={backtest.monteCarlo} />}
                  {backtest.sensitivity && <SensitivityPanel data={backtest.sensitivity} />}
                </div>

                {/* Hackathon comparison + Deployment */}
                <div className="grid gap-4 lg:grid-cols-2">
                  {backtest.hackathonWindow && <HackathonComparison base={bt!} hackathon={backtest.hackathonWindow} />}
                  <DeploymentChart data={backtest.equityCurve} />
                </div>

                {/* P&L Breakdown */}
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
                  <SectionHeader title="P&L Breakdown" />
                  <div className="grid grid-cols-3 gap-4 text-center">
                    <div>
                      <div className="text-2xl font-semibold text-emerald-400">${bt!.fundingPnl.toFixed(2)}</div>
                      <div className="text-xs text-zinc-500 mt-1">Funding Income</div>
                    </div>
                    <div>
                      <div className="text-2xl font-semibold text-blue-400">${bt!.lendingPnl.toFixed(2)}</div>
                      <div className="text-xs text-zinc-500 mt-1">Lending Yield</div>
                    </div>
                    <div>
                      <div className="text-2xl font-semibold text-red-400">-${bt!.tradingCosts.toFixed(2)}</div>
                      <div className="text-xs text-zinc-500 mt-1">Trading Costs</div>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="text-center py-20 text-zinc-500">
                Run <code className="bg-zinc-800 px-2 py-0.5 rounded text-xs">npm run backtest</code> to generate data
              </div>
            )}
          </>
        )}
      </main>

      {/* Footer */}
      <footer className="mt-12 border-t border-zinc-800/50 py-6 text-center text-xs text-zinc-600">
        Meridian Vault — Ranger Build-A-Bear Hackathon 2026 | Powered by Drift Protocol
      </footer>
    </div>
  );
}
