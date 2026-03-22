import { NextResponse } from "next/server";

const DRIFT_API = "https://data.api.drift.trade";

const MARKETS = [
  { index: 0, name: "SOL-PERP" },
  { index: 1, name: "BTC-PERP" },
  { index: 2, name: "ETH-PERP" },
  { index: 4, name: "1MBONK-PERP" },
  { index: 7, name: "DOGE-PERP" },
  { index: 9, name: "SUI-PERP" },
  { index: 8, name: "BNB-PERP" },
  { index: 6, name: "ARB-PERP" },
];

interface RawRate {
  fundingRate: string;
  oraclePriceTwap: string;
  ts: string;
}

export async function GET() {
  try {
    const results = await Promise.all(
      MARKETS.map(async (m) => {
        const res = await fetch(
          `${DRIFT_API}/fundingRates?marketName=${m.name}`,
          { next: { revalidate: 60 } }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as { fundingRates: RawRate[] };
        const rates = data.fundingRates ?? [];

        const parsed = rates.map((r) => {
          const funding =
            parseFloat(r.fundingRate) /
            1e9 /
            (parseFloat(r.oraclePriceTwap) / 1e6);
          return {
            apr: funding * 24 * 365 * 100,
            price: parseFloat(r.oraclePriceTwap) / 1e6,
            ts: Number(r.ts),
          };
        });

        const latest = parsed[0];
        const avg24h =
          parsed.slice(0, 24).reduce((s, r) => s + r.apr, 0) /
          Math.min(parsed.length, 24);
        const avg7d =
          parsed.reduce((s, r) => s + r.apr, 0) / parsed.length;
        const positivePct =
          (parsed.filter((r) => r.apr > 0).length / parsed.length) * 100;

        return {
          market: m.name,
          index: m.index,
          latestApr: latest?.apr ?? 0,
          avg24hApr: avg24h,
          avg7dApr: avg7d,
          price: latest?.price ?? 0,
          positivePct,
          signal:
            avg7d > 10 ? "STRONG" : avg7d > 5 ? "GOOD" : avg7d > 0 ? "WEAK" : "AVOID",
          history: parsed.slice(0, 168).map((r) => ({
            apr: Number(r.apr.toFixed(2)),
            ts: r.ts,
          })),
        };
      })
    );

    return NextResponse.json({
      markets: results.filter(Boolean),
      timestamp: Date.now(),
    });
  } catch (err) {
    return NextResponse.json({ error: "Failed to fetch" }, { status: 500 });
  }
}
