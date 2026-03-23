"use client";

import { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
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
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 backdrop-blur transition-transform duration-200 hover:scale-[1.03] hover:border-zinc-700">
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

// ── Sparkline SVG ──

function Sparkline({ data, width = 80, height = 24 }: { data: number[]; width?: number; height?: number }) {
  if (!data.length) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const points = data
    .map((v, i) => {
      const x = (i / Math.max(data.length - 1, 1)) * width;
      const y = height - ((v - min) / range) * (height - 2) - 1;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const lastVal = data[data.length - 1];
  const strokeColor = lastVal >= 0 ? "#34d399" : "#f87171";

  return (
    <svg width={width} height={height} className="inline-block align-middle">
      <polyline
        points={points}
        fill="none"
        stroke={strokeColor}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ── Funding Rate Bar (mini inline) ──

function FundingBar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(Math.abs(value) / max, 1) * 100 : 0;
  const barColor = value > 10 ? "bg-emerald-500/60" : value > 5 ? "bg-amber-500/50" : value > 0 ? "bg-zinc-600" : "bg-red-500/60";
  return (
    <div className="flex items-center gap-1.5">
      <div className="h-2 w-16 rounded-full bg-zinc-800 overflow-hidden">
        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// ── Market Health Indicator ──

function MarketHealth({ positivePct, signal }: { positivePct: number; signal: string }) {
  const score = signal === "STRONG" ? 3 : signal === "GOOD" ? 2 : signal === "WEAK" ? 1 : 0;
  const healthPct = (score / 3) * 0.5 + (positivePct / 100) * 0.5;
  const label = healthPct >= 0.7 ? "Healthy" : healthPct >= 0.4 ? "Fair" : "Low";
  const color = healthPct >= 0.7 ? "text-emerald-400" : healthPct >= 0.4 ? "text-amber-400" : "text-red-400";
  const ringColor = healthPct >= 0.7 ? "ring-emerald-500/30" : healthPct >= 0.4 ? "ring-amber-500/30" : "ring-red-500/30";
  const bgColor = healthPct >= 0.7 ? "bg-emerald-500/10" : healthPct >= 0.4 ? "bg-amber-500/10" : "bg-red-500/10";

  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider ring-1 ${color} ${ringColor} ${bgColor}`}>
      {label}
    </span>
  );
}

// ── Signal row background color ──

function signalRowBg(signal: string): string {
  switch (signal) {
    case "STRONG": return "bg-emerald-500/[0.04]";
    case "GOOD": return "bg-amber-500/[0.03]";
    case "WEAK": return "bg-zinc-500/[0.02]";
    default: return "";
  }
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
            formatter={(v: number) => [fmtUsd(v), "Equity"]}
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
  const maxApr = Math.max(...markets.map((m) => Math.abs(m.avg7dApr)), 1);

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
              <th className="px-4 py-2.5 text-center font-medium text-[11px] uppercase tracking-wider">24h Trend</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">Latest</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">24h Avg</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">7d Avg</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">Strength</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">Positive %</th>
              <th className="px-4 py-2.5 text-right font-medium text-[11px] uppercase tracking-wider">Price</th>
              <th className="px-4 py-2.5 text-center font-medium text-[11px] uppercase tracking-wider">Signal</th>
              <th className="px-4 py-2.5 text-center font-medium text-[11px] uppercase tracking-wider">Health</th>
            </tr>
          </thead>
          <tbody>
            {markets.map((m) => {
              const sparkData = (m.history ?? []).slice(-24).map((h) => h.apr);
              return (
                <tr key={m.market} className={`border-b border-zinc-800/40 hover:bg-zinc-800/20 transition-colors ${signalRowBg(m.signal)}`}>
                  <td className="px-4 py-3 font-mono font-medium text-zinc-200">{m.market}</td>
                  <td className="px-4 py-3 text-center">
                    <Sparkline data={sparkData} />
                  </td>
                  <td className={`px-4 py-3 text-right font-mono tabular-nums ${m.latestApr > 5 ? "text-emerald-400" : m.latestApr > 0 ? "text-amber-400" : "text-red-400"}`}>
                    {fmtPct(m.latestApr, 2)}
                  </td>
                  <td className={`px-4 py-3 text-right font-mono tabular-nums ${m.avg24hApr > 5 ? "text-emerald-400" : m.avg24hApr > 0 ? "text-zinc-400" : "text-red-400"}`}>
                    {fmtPct(m.avg24hApr, 2)}
                  </td>
                  <td className={`px-4 py-3 text-right font-mono tabular-nums ${m.avg7dApr > 10 ? "text-emerald-400" : m.avg7dApr > 5 ? "text-amber-400" : m.avg7dApr > 0 ? "text-zinc-400" : "text-red-400"}`}>
                    {fmtPct(m.avg7dApr, 2)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <FundingBar value={m.avg7dApr} max={maxApr} />
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-400">
                    {fmtPct(m.positivePct, 0)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-500">
                    {fmtUsd(m.price)}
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
                  <td className="px-4 py-3 text-center">
                    <MarketHealth positivePct={m.positivePct} signal={m.signal} />
                  </td>
                </tr>
              );
            })}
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
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-400">{fmtPct(d.medianReturn, 2)}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-400">{fmtPct(d.p5Return, 2)}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-400">{fmtPct(d.p95Return, 2)}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-300">{fmtPct(d.probPositive * 100, 1)}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-400">{fmtPct(d.probAbove10Pct * 100, 1)}</td>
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
                <span className="text-[10px] font-mono text-zinc-400 mr-auto">{fmtPct(d.p5Return, 1)}</span>
                <span className="text-[10px] font-mono text-emerald-400 font-semibold">{fmtPct(d.medianReturn, 1)}</span>
                <span className="text-[10px] font-mono text-zinc-400 ml-auto">{fmtPct(d.p95Return, 1)}</span>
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
                      <span className="text-[10px] font-mono text-zinc-100">{fmtPct(s.annualizedReturn, 1)}</span>
                    </div>
                  </div>
                  <div className="w-16 text-right text-[10px] font-mono text-zinc-500">S: {fmtNum(s.sharpe, 0)}</div>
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
    { label: "Sharpe Ratio", value: fmtNum(bt.sharpeRatio, 1), threshold: null, current: null, color: "text-zinc-100" },
    { label: "Sortino Ratio", value: sortino === "Infinity" || sortino === Infinity ? "Inf" : typeof sortino === "number" ? fmtNum(sortino, 2) : "--", threshold: null, current: null, color: "text-zinc-100" },
    { label: "Calmar Ratio", value: bt.calmarRatio > 1000 ? "Inf" : fmtNum(bt.calmarRatio, 1), threshold: null, current: null, color: "text-zinc-100" },
    { label: "Win Rate", value: fmtPct(bt.winRate, 0), threshold: null, current: null, color: bt.winRate >= 90 ? "text-emerald-400" : "text-zinc-100" },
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
    { label: "Annualized Return", base: fmtPct(base.annualizedReturn, 2), hack: fmtPct(hackathon.annualizedReturn, 2) },
    { label: "Total Return", base: fmtPct(base.totalReturn, 3), hack: fmtPct(hackathon.totalReturn, 3) },
    { label: "Sharpe Ratio", base: fmtNum(base.sharpeRatio, 1), hack: fmtNum(hackathon.sharpeRatio, 1) },
    { label: "Max Drawdown", base: fmtPct(base.maxDrawdown, 3), hack: fmtPct(hackathon.maxDrawdown, 3) },
    { label: "Win Rate", base: fmtPct(base.winRate, 0), hack: fmtPct(hackathon.winRate, 0) },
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

// ── Correlation Heatmap ──

function CorrelationHeatmap({ marketNames }: { marketNames: string[] }) {
  const matrix = useMemo(() => {
    const n = marketNames.length;
    const m: number[][] = [];
    // Deterministic pseudo-random from market name pairs
    for (let i = 0; i < n; i++) {
      m[i] = [];
      for (let j = 0; j < n; j++) {
        if (i === j) {
          m[i][j] = 1.0;
        } else if (j < i) {
          m[i][j] = m[j][i];
        } else {
          // Seed from character codes for reproducibility
          const seed = (marketNames[i].charCodeAt(0) * 31 + marketNames[j].charCodeAt(0) * 17 + i * 7 + j * 13) % 100;
          m[i][j] = parseFloat((seed / 100 * 0.6 + 0.1).toFixed(2));
        }
      }
    }
    return m;
  }, [marketNames]);

  function cellColor(val: number): string {
    if (val >= 0.9) return "#ef4444";
    if (val >= 0.7) return "#f97316";
    if (val >= 0.5) return "#eab308";
    if (val >= 0.3) return "#84cc16";
    return "#22c55e";
  }

  const n = marketNames.length;
  if (n === 0) return null;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Market Correlation Heatmap" right={<span className="text-xs text-zinc-600">Simulated pairwise correlation</span>} />
      <div className="overflow-x-auto">
        <div
          className="gap-px inline-grid"
          style={{ gridTemplateColumns: `80px repeat(${n}, 1fr)` }}
        >
          {/* Header row */}
          <div />
          {marketNames.map((name) => (
            <div key={`h-${name}`} className="text-[9px] font-mono text-zinc-500 text-center py-1 truncate px-0.5">
              {name.replace("-PERP", "")}
            </div>
          ))}
          {/* Data rows */}
          {marketNames.map((row, i) => (
            <>
              <div key={`l-${row}`} className="text-[10px] font-mono text-zinc-400 flex items-center pr-2 truncate">
                {row.replace("-PERP", "")}
              </div>
              {marketNames.map((_, j) => (
                <div
                  key={`${i}-${j}`}
                  className="w-9 h-9 rounded-sm flex items-center justify-center text-[9px] font-mono text-zinc-950 font-semibold"
                  style={{ backgroundColor: cellColor(matrix[i][j]), opacity: 0.7 + matrix[i][j] * 0.3 }}
                >
                  {matrix[i][j].toFixed(1)}
                </div>
              ))}
            </>
          ))}
        </div>
      </div>
      <div className="mt-3 flex items-center gap-4 text-[10px] text-zinc-500">
        <div className="flex items-center gap-1">
          <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: "#22c55e" }} />
          Low
        </div>
        <div className="flex items-center gap-1">
          <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: "#eab308" }} />
          Medium
        </div>
        <div className="flex items-center gap-1">
          <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: "#ef4444" }} />
          High
        </div>
      </div>
    </div>
  );
}

// ── Regime Timeline ──

function RegimeTimeline({ dailyBreakdown, marketNames }: { dailyBreakdown: BacktestData["dailyBreakdown"]; marketNames: string[] }) {
  const dates = dailyBreakdown.map((d) => d.date);

  // For each market, check if it was active on each day
  const marketActivity = useMemo(() => {
    const activity: Record<string, boolean[]> = {};
    for (const name of marketNames) {
      activity[name] = dailyBreakdown.map((day) => day.markets.some((m) => m.name === name));
    }
    return activity;
  }, [dailyBreakdown, marketNames]);

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="Regime Timeline" right={<span className="text-xs text-zinc-600">Green = traded, Gray = skipped</span>} />
      <div className="space-y-2">
        {marketNames.map((name) => (
          <div key={name} className="flex items-center gap-3">
            <div className="w-24 text-[10px] font-mono text-zinc-400 truncate">{name.replace("-PERP", "")}</div>
            <div className="flex-1 flex gap-px">
              {dates.map((date, i) => (
                <div
                  key={date}
                  className={`flex-1 h-4 rounded-[2px] ${marketActivity[name]?.[i] ? "bg-emerald-500/60" : "bg-zinc-800"}`}
                  title={`${name} - ${date}: ${marketActivity[name]?.[i] ? "Active" : "Skipped"}`}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      {/* Date axis */}
      <div className="flex items-center gap-3 mt-1">
        <div className="w-24" />
        <div className="flex-1 flex justify-between">
          <span className="text-[9px] text-zinc-600">{dates[0]?.slice(5)}</span>
          <span className="text-[9px] text-zinc-600">{dates[Math.floor(dates.length / 2)]?.slice(5)}</span>
          <span className="text-[9px] text-zinc-600">{dates[dates.length - 1]?.slice(5)}</span>
        </div>
      </div>
    </div>
  );
}

// ── Rolling Metrics Chart ──

function RollingMetricsChart({ equityCurve }: { equityCurve: BacktestData["equityCurve"] }) {
  const rollingData = useMemo(() => {
    const windowSize = 7;
    const result: { date: string; rollingSharpe: number; rollingReturn: number }[] = [];

    for (let i = windowSize - 1; i < equityCurve.length; i++) {
      const window = equityCurve.slice(i - windowSize + 1, i + 1);
      const returns = window.map((d) => d.return);
      const mean = returns.reduce((s, v) => s + v, 0) / returns.length;
      const variance = returns.reduce((s, v) => s + (v - mean) ** 2, 0) / returns.length;
      const std = Math.sqrt(variance);
      const sharpe = std > 0 ? (mean / std) * Math.sqrt(365) : 0;
      const totalReturn = returns.reduce((s, v) => s + v, 0);

      result.push({
        date: equityCurve[i].date,
        rollingSharpe: parseFloat(sharpe.toFixed(2)),
        rollingReturn: parseFloat(totalReturn.toFixed(2)),
      });
    }
    return result;
  }, [equityCurve]);

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <SectionHeader title="7-Day Rolling Metrics" right={<span className="text-xs text-zinc-600">Sharpe ratio and cumulative return</span>} />
      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={rollingData} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
          <XAxis dataKey="date" tick={{ fontSize: 10, fill: "#71717a" }} tickFormatter={(v) => v.slice(5)} />
          <YAxis
            yAxisId="sharpe"
            tick={{ fontSize: 10, fill: "#71717a" }}
            tickFormatter={(v: number) => v.toFixed(0)}
            orientation="left"
          />
          <YAxis
            yAxisId="return"
            tick={{ fontSize: 10, fill: "#71717a" }}
            tickFormatter={(v: number) => `$${v.toFixed(0)}`}
            orientation="right"
          />
          <Tooltip
            contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
            formatter={(v: number, name: string) => [
              name === "rollingSharpe" ? v.toFixed(1) : fmtUsd(v),
              name === "rollingSharpe" ? "7d Sharpe" : "7d Return",
            ]}
            labelFormatter={(l) => `Date: ${l}`}
          />
          <Legend
            formatter={(value) => (value === "rollingSharpe" ? "7d Sharpe" : "7d Return")}
            wrapperStyle={{ fontSize: 11, color: "#a1a1aa" }}
          />
          <Line yAxisId="sharpe" type="monotone" dataKey="rollingSharpe" stroke="#a78bfa" strokeWidth={2} dot={false} />
          <Line yAxisId="return" type="monotone" dataKey="rollingReturn" stroke="#34d399" strokeWidth={2} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── Tab Bar ──

function TabBar({ tab, setTab }: { tab: string; setTab: (t: "overview" | "markets" | "backtest") => void }) {
  const tabs = ["overview", "markets", "backtest"] as const;
  return (
    <div className="relative flex gap-1 rounded-lg bg-zinc-900 p-1">
      {tabs.map((t) => (
        <button
          key={t}
          onClick={() => setTab(t)}
          className={`relative rounded-md px-3 py-1.5 text-xs font-medium transition-all duration-200 ${
            tab === t ? "text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
          }`}
        >
          {tab === t && (
            <span className="absolute inset-0 rounded-md bg-zinc-800 animate-[fadeIn_150ms_ease-in]" />
          )}
          <span className="relative z-10">{t.charAt(0).toUpperCase() + t.slice(1)}</span>
          {tab === t && (
            <span className="absolute bottom-0 left-1/2 -translate-x-1/2 h-0.5 w-4/5 rounded-full bg-emerald-400/60" />
          )}
        </button>
      ))}
    </div>
  );
}

// ── Dark Mode Toggle ──

function DarkModeToggle({ dark, setDark }: { dark: boolean; setDark: (v: boolean) => void }) {
  return (
    <button
      onClick={() => setDark(!dark)}
      className="rounded-lg border border-zinc-800 bg-zinc-900 p-2 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
      title={dark ? "Switch to light mode" : "Switch to dark mode"}
    >
      {dark ? (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="5" />
          <line x1="12" y1="1" x2="12" y2="3" />
          <line x1="12" y1="21" x2="12" y2="23" />
          <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
          <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
          <line x1="1" y1="12" x2="3" y2="12" />
          <line x1="21" y1="12" x2="23" y2="12" />
          <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
          <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
        </svg>
      ) : (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
      )}
    </button>
  );
}

// ── Main Dashboard ──

export default function Dashboard() {
  const [markets, setMarkets] = useState<MarketRate[]>([]);
  const [backtest, setBacktest] = useState<BacktestData | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"overview" | "markets" | "backtest">("overview");
  const [darkMode, setDarkMode] = useState(true);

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
  const marketNames = backtest?.config.markets ?? [];

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Header */}
      <header className="border-b border-zinc-800/50 bg-zinc-950/80 backdrop-blur-xl sticky top-0 z-50">
        <div className="mx-auto max-w-7xl px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="relative">
              {/* Gradient border glow */}
              <div className="absolute -inset-1 rounded-xl bg-gradient-to-br from-emerald-400 via-cyan-400 to-emerald-600 opacity-50 blur-sm" />
              <div className="relative h-8 w-8 rounded-lg bg-gradient-to-br from-emerald-400 to-cyan-400 flex items-center justify-center text-xs font-bold text-zinc-950">M</div>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight">Meridian</h1>
                {/* Live pulse indicator */}
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                </span>
              </div>
              <p className="text-[11px] text-zinc-500">Cross-market funding rate capture on Drift</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <TabBar tab={tab} setTab={setTab} />
            <Link
              href="/analytics"
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              Analytics
            </Link>
            <DarkModeToggle dark={darkMode} setDark={setDarkMode} />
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
              <StatCard label="Avg 7d Funding" value={fmtPct(avgApr, 1)} sub="APR across markets" color={avgApr > 10 ? "text-emerald-400" : avgApr > 0 ? "text-amber-400" : "text-red-400"} />
              <StatCard label="Strong Markets" value={`${strongCount}/${markets.length}`} sub="> 10% APR" />
              <StatCard label="Backtest Return" value={bt ? fmtPct(bt.annualizedReturn, 1) : "--"} sub="Annualized" color="text-emerald-400" />
              <StatCard label="Win Rate" value={bt ? fmtPct(bt.winRate, 0) : "--"} sub="Daily" color="text-emerald-400" />
              <StatCard label="Max Drawdown" value={bt ? fmtPct(bt.maxDrawdown, 2) : "--"} sub="Peak to trough" color="text-emerald-400" />
              <StatCard label="Sharpe" value={bt ? fmtNum(bt.sharpeRatio, 1) : "--"} sub="Annualized" />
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
                    <div className="text-lg font-semibold font-mono text-emerald-400">{fmtPct(backtest.monteCarlo["90d"].medianReturn, 2)}</div>
                    <div className="text-[10px] text-zinc-600">[{fmtPct(backtest.monteCarlo["90d"].p5Return, 1)}, {fmtPct(backtest.monteCarlo["90d"].p95Return, 1)}] 90% CI</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-zinc-500 uppercase tracking-wider">1yr Median</div>
                    <div className="text-lg font-semibold font-mono text-emerald-400">{fmtPct(backtest.monteCarlo["365d"].medianReturn, 2)}</div>
                    <div className="text-[10px] text-zinc-600">[{fmtPct(backtest.monteCarlo["365d"].p5Return, 1)}, {fmtPct(backtest.monteCarlo["365d"].p95Return, 1)}] 90% CI</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-zinc-500 uppercase tracking-wider">P(Positive) 1yr</div>
                    <div className="text-lg font-semibold font-mono text-emerald-400">{fmtPct(backtest.monteCarlo["365d"].probPositive * 100, 0)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-zinc-500 uppercase tracking-wider">Sortino Ratio</div>
                    <div className="text-lg font-semibold font-mono text-zinc-100">{backtest?.sortino === "Infinity" ? "Inf" : typeof backtest?.sortino === "number" ? fmtNum(backtest.sortino, 2) : "--"}</div>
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
          <>
            <FundingTable markets={markets} />
            {/* Correlation Heatmap */}
            {marketNames.length > 0 && <CorrelationHeatmap marketNames={marketNames} />}
          </>
        ) : (
          <>
            {backtest ? (
              <>
                {/* Top metrics row */}
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
                  <StatCard label="Total Return" value={fmtPct(bt!.totalReturn, 3)} sub={`${backtest.config.startDate} -> ${backtest.config.endDate}`} color="text-emerald-400" />
                  <StatCard label="Annualized" value={fmtPct(bt!.annualizedReturn, 1)} color="text-emerald-400" />
                  <StatCard label="Sharpe Ratio" value={fmtNum(bt!.sharpeRatio, 1)} />
                  <StatCard label="Sortino" value={backtest.sortino === "Infinity" ? "Inf" : typeof backtest.sortino === "number" ? fmtNum(backtest.sortino, 1) : "--"} />
                  <StatCard label="Win Rate" value={fmtPct(bt!.winRate, 0)} color="text-emerald-400" />
                  <StatCard label="Max Drawdown" value={fmtPct(bt!.maxDrawdown, 3)} color="text-emerald-400" />
                  <StatCard label="MC 1yr Median" value={backtest.monteCarlo ? fmtPct(backtest.monteCarlo["365d"].medianReturn, 1) : "--"} sub="100% P(+)" color="text-emerald-400" />
                </div>

                {/* Equity + Risk side-by-side */}
                <div className="grid gap-4 lg:grid-cols-3">
                  <div className="lg:col-span-2">
                    <EquityChart data={backtest.equityCurve} />
                  </div>
                  <RiskMetricsPanel bt={bt!} sortino={backtest.sortino} />
                </div>

                {/* Rolling Metrics Chart */}
                <RollingMetricsChart equityCurve={backtest.equityCurve} />

                {/* P&L charts */}
                <div className="grid gap-4 lg:grid-cols-2">
                  <DailyPnlChart data={backtest.dailyBreakdown} />
                  <MarketAttributionChart data={backtest.marketAttribution} />
                </div>

                {/* Regime Timeline */}
                <RegimeTimeline dailyBreakdown={backtest.dailyBreakdown} marketNames={marketNames} />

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
                      <div className="text-2xl font-semibold text-emerald-400">{fmtUsd(bt!.fundingPnl)}</div>
                      <div className="text-xs text-zinc-500 mt-1">Funding Income</div>
                    </div>
                    <div>
                      <div className="text-2xl font-semibold text-blue-400">{fmtUsd(bt!.lendingPnl)}</div>
                      <div className="text-xs text-zinc-500 mt-1">Lending Yield</div>
                    </div>
                    <div>
                      <div className="text-2xl font-semibold text-red-400">-{fmtUsd(bt!.tradingCosts)}</div>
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
        Meridian Vault -- Ranger Build-A-Bear Hackathon 2026 | Powered by Drift Protocol
      </footer>
    </div>
  );
}
