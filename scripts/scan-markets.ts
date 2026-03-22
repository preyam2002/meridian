import { fetchFundingRates } from "../src/data/funding.js";

const ALL_MARKETS = [
  "SOL-PERP", "BTC-PERP", "ETH-PERP", "APT-PERP", "1MBONK-PERP",
  "MATIC-PERP", "ARB-PERP", "DOGE-PERP", "BNB-PERP", "SUI-PERP",
  "1MPEPE-PERP", "OP-PERP", "AVAX-PERP", "1KWEN-PERP", "W-PERP",
  "JTO-PERP", "JUP-PERP", "RENDER-PERP", "TIA-PERP", "PYTH-PERP",
  "INJ-PERP", "SEI-PERP", "RNDR-PERP", "HNT-PERP", "WIF-PERP",
];

async function main() {
  console.log("\n══════════ MARKET SCANNER ══════════\n");
  console.log("Market".padEnd(18) + "30d Avg APR".padEnd(14) + "Positive %".padEnd(13) + "Latest APR".padEnd(13) + "Signal");
  console.log("─".repeat(70));

  const results: { name: string; avg: number; pct: number; latest: number }[] = [];

  for (const m of ALL_MARKETS) {
    const rates = await fetchFundingRates(m);
    if (rates.length === 0) continue;

    const avg = rates.reduce((s, r) => s + r.fundingRateApr, 0) / rates.length;
    const pct = (rates.filter((r) => r.fundingRateApr > 0).length / rates.length) * 100;
    const latest = rates[0].fundingRateApr;

    results.push({ name: m, avg, pct, latest });
  }

  results.sort((a, b) => b.avg - a.avg);

  for (const r of results) {
    const signal = r.avg > 10 ? "STRONG" : r.avg > 5 ? "GOOD" : r.avg > 0 ? "WEAK" : "AVOID";
    const color = r.avg > 10 ? "+" : r.avg > 0 ? " " : "-";
    console.log(
      `${color} ${r.name.padEnd(17)}${r.avg.toFixed(2).padStart(8)}%     ${r.pct.toFixed(1).padStart(5)}%      ${r.latest.toFixed(2).padStart(8)}%    ${signal}`
    );
  }

  const tradeable = results.filter((r) => r.avg > 5);
  console.log(`\nTradeable markets (>5% avg APR): ${tradeable.length}/${results.length}`);
  console.log(`Best markets: ${tradeable.map((r) => r.name).join(", ")}`);
}

main().catch(console.error);
