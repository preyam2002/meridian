import { NextResponse } from "next/server";
import { readFileSync } from "fs";
import { join } from "path";

export async function GET() {
  try {
    const backtestPath = join(process.cwd(), "public", "backtest.json");
    const raw = readFileSync(backtestPath, "utf-8");
    const backtest = JSON.parse(raw);
    const metrics = backtest.metrics ?? {};

    return NextResponse.json({
      strategy: "meridian",
      version: "2.0",
      mode: "balanced",
      markets: 8,
      features: [
        "regime-detection",
        "momentum-filter",
        "vol-scaling",
        "kelly-sizing",
        "twap-execution",
        "circuit-breaker",
      ],
      riskLimits: {
        maxDrawdown: 5,
        healthFactorMin: 1.5,
        maxSingleMarketPct: 30,
      },
      uptime: "running",
      tests: 156,
      lastBacktest: {
        totalReturn: metrics.totalReturn ?? null,
        annualizedReturn: metrics.annualizedReturn ?? null,
        sharpeRatio: metrics.sharpeRatio ?? null,
        maxDrawdown: metrics.maxDrawdown ?? null,
        calmarRatio: metrics.calmarRatio ?? null,
        winRate: metrics.winRate ?? null,
        fundingPnl: metrics.fundingPnl ?? null,
        lendingPnl: metrics.lendingPnl ?? null,
        tradingCosts: metrics.tradingCosts ?? null,
        startDate: backtest.config?.startDate ?? null,
        endDate: backtest.config?.endDate ?? null,
      },
    });
  } catch {
    return NextResponse.json(
      {
        strategy: "meridian",
        version: "2.0",
        mode: "balanced",
        markets: 8,
        features: [
          "regime-detection",
          "momentum-filter",
          "vol-scaling",
          "kelly-sizing",
          "twap-execution",
          "circuit-breaker",
        ],
        riskLimits: {
          maxDrawdown: 5,
          healthFactorMin: 1.5,
          maxSingleMarketPct: 30,
        },
        uptime: "running",
        tests: 156,
        lastBacktest: null,
      },
      { status: 200 }
    );
  }
}
