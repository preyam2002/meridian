"use client";

import { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  Cell,
  ReferenceLine,
} from "recharts";

// ── Types ──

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

interface StrategyComparison {
  mode: string;
  annualizedReturn: number;
  sharpeRatio: number;
  maxDrawdown: number;
  winRate: number;
  fundingPnl: number;
  lendingPnl: number;
}

interface WalkForwardMetrics {
  annualizedReturn: number;
  sharpe: number;
  maxDrawdown: number;
}

interface WalkForward {
  inSampleDates: string;
  outOfSampleDates: string;
  inSample: WalkForwardMetrics;
  outOfSample: WalkForwardMetrics;
  overfit: boolean;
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
  strategyComparison?: StrategyComparison[];
  walkForward?: WalkForward;
}

// ── Helpers ──

function fmtNum(n: number, decimals = 2): string {
  return n.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtUsd(n: number, decimals = 2): string {
  return `$${fmtNum(n, decimals)}`;
}

function fmtPct(n: number, decimals = 1): string {
  return `${fmtNum(n, decimals)}%`;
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

// ── Return Distribution Histogram ──

function ReturnDistribution({ equityCurve }: { equityCurve: BacktestData["equityCurve"] }) {
  const histData = useMemo(() => {
    const returns = equityCurve.map((d) => d.return);
    if (returns.length === 0) return [];

    const min = Math.min(...returns);
    const max = Math.max(...returns);
    const range = max - min;
    const bucketCount = 12;
    const bucketSize = range / bucketCount || 1;

    const buckets: { range: string; count: number; midpoint: number }[] = [];
    for (let i = 0; i < bucketCount; i++) {
      const lo = min + i * bucketSize;
      const hi = lo + bucketSize;
      const count = returns.filter((r) => r >= lo && (i === bucketCount - 1 ? r <= hi : r < hi)).length;
      buckets.push({
        range: `${fmtUsd(lo, 0)}-${fmtUsd(hi, 0)}`,
        count,
        midpoint: (lo + hi) / 2,
      });
    }
    return buckets;
  }, [equityCurve]);

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Return Distribution" right={<span className="text-xs text-zinc-600">Daily returns histogram</span>} />
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={histData} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
          <XAxis dataKey="range" tick={{ fontSize: 9, fill: "#71717a" }} angle={-30} textAnchor="end" height={50} />
          <YAxis tick={{ fontSize: 10, fill: "#71717a" }} allowDecimals={false} />
          <Tooltip
            contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
            formatter={(v: number) => [`${v} days`, "Count"]}
          />
          <Bar dataKey="count" radius={[4, 4, 0, 0]}>
            {histData.map((entry, i) => (
              <Cell key={i} fill={entry.midpoint >= 0 ? "#34d399" : "#f87171"} fillOpacity={0.7} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── Drawdown Analysis ──

function DrawdownChart({ equityCurve }: { equityCurve: BacktestData["equityCurve"] }) {
  const drawdownData = useMemo(() => {
    let peak = equityCurve[0]?.equity ?? 0;
    return equityCurve.map((d) => {
      if (d.equity > peak) peak = d.equity;
      const drawdown = peak > 0 ? ((d.equity - peak) / peak) * 100 : 0;
      return { date: d.date, drawdown };
    });
  }, [equityCurve]);

  const maxDD = Math.min(...drawdownData.map((d) => d.drawdown));

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader
        title="Drawdown Analysis"
        right={<span className="text-xs text-zinc-600">Max DD: {fmtPct(Math.abs(maxDD), 3)}</span>}
      />
      <ResponsiveContainer width="100%" height={240}>
        <AreaChart data={drawdownData} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="ddGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ef4444" stopOpacity={0} />
              <stop offset="100%" stopColor="#ef4444" stopOpacity={0.3} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
          <XAxis dataKey="date" tick={{ fontSize: 10, fill: "#71717a" }} tickFormatter={(v) => v.slice(5)} />
          <YAxis
            tick={{ fontSize: 10, fill: "#71717a" }}
            tickFormatter={(v: number) => `${v.toFixed(2)}%`}
            domain={["dataMin", 0]}
          />
          <Tooltip
            contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
            formatter={(v: number) => [`${v.toFixed(4)}%`, "Drawdown"]}
            labelFormatter={(l) => `Date: ${l}`}
          />
          {maxDD < 0 && (
            <ReferenceLine y={maxDD} stroke="#ef4444" strokeDasharray="4 4" strokeWidth={1} />
          )}
          <Area type="monotone" dataKey="drawdown" stroke="#ef4444" strokeWidth={2} fill="url(#ddGrad)" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── Cumulative Return by Source ──

function CumulativeSourceChart({ dailyBreakdown }: { dailyBreakdown: BacktestData["dailyBreakdown"] }) {
  const cumData = useMemo(() => {
    let cumFunding = 0;
    let cumLending = 0;
    let cumCosts = 0;
    return dailyBreakdown.map((d) => {
      cumFunding += d.funding;
      cumLending += d.lending;
      cumCosts += d.costs;
      return {
        date: d.date,
        funding: parseFloat(cumFunding.toFixed(2)),
        lending: parseFloat(cumLending.toFixed(2)),
        costs: parseFloat((-cumCosts).toFixed(2)),
      };
    });
  }, [dailyBreakdown]);

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Cumulative Return by Source" right={<span className="text-xs text-zinc-600">Funding + Lending - Costs</span>} />
      <ResponsiveContainer width="100%" height={280}>
        <AreaChart data={cumData} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="cumFundGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#34d399" stopOpacity={0.4} />
              <stop offset="100%" stopColor="#34d399" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="cumLendGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#60a5fa" stopOpacity={0.4} />
              <stop offset="100%" stopColor="#60a5fa" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="cumCostGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ef4444" stopOpacity={0} />
              <stop offset="100%" stopColor="#ef4444" stopOpacity={0.3} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
          <XAxis dataKey="date" tick={{ fontSize: 10, fill: "#71717a" }} tickFormatter={(v) => v.slice(5)} />
          <YAxis tick={{ fontSize: 10, fill: "#71717a" }} tickFormatter={(v: number) => `$${v.toFixed(0)}`} />
          <Tooltip
            contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
            formatter={(v: number, name: string) => [fmtUsd(v), name.charAt(0).toUpperCase() + name.slice(1)]}
            labelFormatter={(l) => `Date: ${l}`}
          />
          <Legend wrapperStyle={{ fontSize: 11, color: "#a1a1aa" }} />
          <Area type="monotone" dataKey="lending" stackId="pos" stroke="#60a5fa" strokeWidth={2} fill="url(#cumLendGrad)" />
          <Area type="monotone" dataKey="funding" stackId="pos" stroke="#34d399" strokeWidth={2} fill="url(#cumFundGrad)" />
          <Area type="monotone" dataKey="costs" stroke="#ef4444" strokeWidth={2} fill="url(#cumCostGrad)" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── Strategy Comparison Table ──

function StrategyComparisonTable({ data }: { data: StrategyComparison[] }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Strategy Mode Comparison" right={<span className="text-xs text-zinc-600">Conservative / Balanced / Aggressive</span>} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 text-zinc-500">
              <th className="px-3 py-2 text-left font-medium text-[11px] uppercase tracking-wider">Mode</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">Ann. Return</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">Sharpe</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">Max DD</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">Win Rate</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">Funding PnL</th>
              <th className="px-3 py-2 text-right font-medium text-[11px] uppercase tracking-wider">Lending PnL</th>
            </tr>
          </thead>
          <tbody>
            {data.map((s) => (
              <tr key={s.mode} className="border-b border-zinc-800/40 hover:bg-zinc-800/20 transition-colors">
                <td className="px-3 py-2.5 font-medium text-zinc-200 capitalize">{s.mode}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-400">{fmtPct(s.annualizedReturn, 2)}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-300">{fmtNum(s.sharpeRatio, 1)}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-300">{fmtPct(s.maxDrawdown, 3)}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-300">{fmtPct(s.winRate, 0)}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-400">{fmtUsd(s.fundingPnl)}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-blue-400">{fmtUsd(s.lendingPnl)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Walk-Forward Results ──

function WalkForwardPanel({ data }: { data: WalkForward }) {
  const metrics = [
    { label: "Annualized Return", is: data.inSample.annualizedReturn, oos: data.outOfSample.annualizedReturn, fmt: (v: number) => fmtPct(v, 2) },
    { label: "Sharpe Ratio", is: data.inSample.sharpe, oos: data.outOfSample.sharpe, fmt: (v: number) => fmtNum(v, 1) },
    { label: "Max Drawdown", is: data.inSample.maxDrawdown, oos: data.outOfSample.maxDrawdown, fmt: (v: number) => fmtPct(v, 3) },
  ];

  const barData = metrics.map((m) => ({
    label: m.label,
    "In-Sample": typeof m.is === "number" ? parseFloat(m.is.toFixed(2)) : 0,
    "Out-of-Sample": typeof m.oos === "number" ? parseFloat(m.oos.toFixed(2)) : 0,
  }));

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Walk-Forward Validation" right={
        <span className={`text-xs px-2 py-0.5 rounded-full ${data.overfit ? "bg-red-500/15 text-red-400" : "bg-emerald-500/15 text-emerald-400"}`}>
          {data.overfit ? "Overfit detected" : "No overfit"}
        </span>
      } />
      <div className="mb-4 grid grid-cols-2 gap-4 text-xs">
        <div className="rounded-lg bg-zinc-800/50 p-3">
          <div className="text-[10px] font-medium uppercase tracking-widest text-zinc-500 mb-1">In-Sample</div>
          <div className="text-zinc-300">{data.inSampleDates}</div>
        </div>
        <div className="rounded-lg bg-zinc-800/50 p-3">
          <div className="text-[10px] font-medium uppercase tracking-widest text-zinc-500 mb-1">Out-of-Sample</div>
          <div className="text-zinc-300">{data.outOfSampleDates}</div>
        </div>
      </div>

      <ResponsiveContainer width="100%" height={180}>
        <BarChart data={barData} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
          <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#71717a" }} />
          <YAxis tick={{ fontSize: 10, fill: "#71717a" }} />
          <Tooltip
            contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 11, color: "#a1a1aa" }} />
          <Bar dataKey="In-Sample" fill="#60a5fa" radius={[4, 4, 0, 0]} />
          <Bar dataKey="Out-of-Sample" fill="#34d399" radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>

      <table className="w-full text-sm mt-4">
        <thead>
          <tr className="border-b border-zinc-800 text-zinc-500">
            <th className="py-2 text-left font-medium text-[11px] uppercase tracking-wider">Metric</th>
            <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">In-Sample</th>
            <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Out-of-Sample</th>
          </tr>
        </thead>
        <tbody>
          {metrics.map((m) => (
            <tr key={m.label} className="border-b border-zinc-800/40">
              <td className="py-2 text-zinc-400">{m.label}</td>
              <td className="py-2 text-right font-mono tabular-nums text-blue-400">{m.fmt(m.is)}</td>
              <td className="py-2 text-right font-mono tabular-nums text-emerald-400">{m.fmt(m.oos)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Best/Worst Days Table ──

function BestWorstDays({ dailyBreakdown }: { dailyBreakdown: BacktestData["dailyBreakdown"] }) {
  const sorted = useMemo(() => {
    return [...dailyBreakdown].sort((a, b) => b.net - a.net);
  }, [dailyBreakdown]);

  const best = sorted.slice(0, 5);
  const worst = sorted.slice(-5).reverse();

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
        <SectionHeader title="Best 5 Days" />
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 text-zinc-500">
              <th className="py-2 text-left font-medium text-[11px] uppercase tracking-wider">Date</th>
              <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Net Return</th>
              <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Funding</th>
              <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Lending</th>
              <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Costs</th>
            </tr>
          </thead>
          <tbody>
            {best.map((d) => (
              <tr key={d.date} className="border-b border-zinc-800/40">
                <td className="py-2 font-mono text-zinc-300">{d.date}</td>
                <td className="py-2 text-right font-mono tabular-nums text-emerald-400">{fmtUsd(d.net)}</td>
                <td className="py-2 text-right font-mono tabular-nums text-zinc-400">{fmtUsd(d.funding)}</td>
                <td className="py-2 text-right font-mono tabular-nums text-zinc-400">{fmtUsd(d.lending)}</td>
                <td className="py-2 text-right font-mono tabular-nums text-red-400">{fmtUsd(d.costs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
        <SectionHeader title="Worst 5 Days" />
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 text-zinc-500">
              <th className="py-2 text-left font-medium text-[11px] uppercase tracking-wider">Date</th>
              <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Net Return</th>
              <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Funding</th>
              <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Lending</th>
              <th className="py-2 text-right font-medium text-[11px] uppercase tracking-wider">Costs</th>
            </tr>
          </thead>
          <tbody>
            {worst.map((d) => (
              <tr key={d.date} className="border-b border-zinc-800/40">
                <td className="py-2 font-mono text-zinc-300">{d.date}</td>
                <td className={`py-2 text-right font-mono tabular-nums ${d.net >= 0 ? "text-emerald-400" : "text-red-400"}`}>{fmtUsd(d.net)}</td>
                <td className="py-2 text-right font-mono tabular-nums text-zinc-400">{fmtUsd(d.funding)}</td>
                <td className="py-2 text-right font-mono tabular-nums text-zinc-400">{fmtUsd(d.lending)}</td>
                <td className="py-2 text-right font-mono tabular-nums text-red-400">{fmtUsd(d.costs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Main Analytics Page ──

export default function AnalyticsPage() {
  const [backtest, setBacktest] = useState<BacktestData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function loadData() {
      try {
        const res = await fetch("/backtest.json");
        if (res.ok) {
          const data = (await res.json()) as BacktestData;
          setBacktest(data);
        }
      } catch {
        // ignore
      }
      setLoading(false);
    }
    loadData();
  }, []);

  const bt = backtest?.metrics;
  const sortinoValue = backtest?.sortino === "Infinity" || backtest?.sortino === Infinity
    ? "Inf"
    : typeof backtest?.sortino === "number"
      ? fmtNum(backtest.sortino, 2)
      : "--";

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Header */}
      <header className="border-b border-zinc-800/50 bg-zinc-950/80 backdrop-blur-xl sticky top-0 z-50">
        <div className="mx-auto max-w-7xl px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="relative">
              <div className="absolute -inset-1 rounded-xl bg-gradient-to-br from-emerald-400 via-cyan-400 to-emerald-600 opacity-50 blur-sm" />
              <div className="relative h-8 w-8 rounded-lg bg-gradient-to-br from-emerald-400 to-cyan-400 flex items-center justify-center text-xs font-bold text-zinc-950">M</div>
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">Meridian Analytics</h1>
              <p className="text-[11px] text-zinc-500">Deep performance analysis</p>
            </div>
          </div>
          <Link
            href="/"
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            Back to Dashboard
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-6 space-y-6">
        {loading ? (
          <div className="flex items-center justify-center py-32 text-zinc-500">Loading...</div>
        ) : !backtest || !bt ? (
          <div className="text-center py-20 text-zinc-500">
            No backtest data found. Run <code className="bg-zinc-800 px-2 py-0.5 rounded text-xs">npm run backtest</code> to generate data.
          </div>
        ) : (
          <>
            {/* Performance Summary */}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
              <StatCard
                label="Total Return"
                value={fmtPct(bt.totalReturn, 3)}
                sub={`${backtest.config.startDate} to ${backtest.config.endDate}`}
                color="text-emerald-400"
              />
              <StatCard label="Annualized" value={fmtPct(bt.annualizedReturn, 2)} color="text-emerald-400" />
              <StatCard label="Sharpe Ratio" value={fmtNum(bt.sharpeRatio, 1)} />
              <StatCard label="Sortino" value={sortinoValue} />
              <StatCard label="Calmar Ratio" value={bt.calmarRatio > 1000 ? "Inf" : fmtNum(bt.calmarRatio, 1)} />
              <StatCard label="Win Rate" value={fmtPct(bt.winRate, 0)} color="text-emerald-400" />
              <StatCard label="Max Drawdown" value={fmtPct(bt.maxDrawdown, 3)} color={bt.maxDrawdown < 1 ? "text-emerald-400" : "text-red-400"} />
            </div>

            {/* Return Distribution + Drawdown */}
            <div className="grid gap-4 lg:grid-cols-2">
              <ReturnDistribution equityCurve={backtest.equityCurve} />
              <DrawdownChart equityCurve={backtest.equityCurve} />
            </div>

            {/* Cumulative Return by Source */}
            <CumulativeSourceChart dailyBreakdown={backtest.dailyBreakdown} />

            {/* Strategy Comparison */}
            {backtest.strategyComparison && backtest.strategyComparison.length > 0 && (
              <StrategyComparisonTable data={backtest.strategyComparison} />
            )}

            {/* Walk-Forward Results */}
            {backtest.walkForward && (
              <WalkForwardPanel data={backtest.walkForward} />
            )}

            {/* Best/Worst Days */}
            <BestWorstDays dailyBreakdown={backtest.dailyBreakdown} />
          </>
        )}
      </main>

      <footer className="mt-12 border-t border-zinc-800/50 py-6 text-center text-xs text-zinc-600">
        Meridian Vault -- Ranger Build-A-Bear Hackathon 2026 | Powered by Drift Protocol
      </footer>
    </div>
  );
}
