import { fetchFundingRates } from "../src/data/funding.js";

async function main() {
  const markets = ["SOL-PERP", "BTC-PERP", "ETH-PERP", "APT-PERP", "1MBONK-PERP"];

  console.log("\n══════════ LIVE FUNDING RATES ══════════\n");

  for (const m of markets) {
    const rates = await fetchFundingRates(m);
    if (rates.length === 0) {
      console.log(`${m}: No data`);
      continue;
    }

    const recent10 = rates.slice(0, 10);
    const recent50 = rates.slice(0, 50);
    const all = rates;

    const avg10 = recent10.reduce((s, r) => s + r.fundingRateApr, 0) / recent10.length;
    const avg50 = recent50.reduce((s, r) => s + r.fundingRateApr, 0) / recent50.length;
    const avgAll = all.reduce((s, r) => s + r.fundingRateApr, 0) / all.length;

    const positive = all.filter((r) => r.fundingRateApr > 0).length;
    const positivePct = ((positive / all.length) * 100).toFixed(1);

    console.log(`${m}:`);
    console.log(`  Latest:       ${rates[0].fundingRateApr.toFixed(2)}% APR`);
    console.log(`  Avg (10h):    ${avg10.toFixed(2)}% APR`);
    console.log(`  Avg (50h):    ${avg50.toFixed(2)}% APR`);
    console.log(`  Avg (30d):    ${avgAll.toFixed(2)}% APR`);
    console.log(`  Positive:     ${positivePct}% of hours (${positive}/${all.length})`);
    console.log();
  }
}

main().catch(console.error);
