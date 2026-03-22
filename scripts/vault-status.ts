import { PublicKey } from "@solana/web3.js";
import { config, getConnection } from "../src/config.js";
import { getVaultState } from "../src/vault/manager.js";
import { initDrift, getPortfolioState } from "../src/execution/engine.js";
import { fetchAllMarketData } from "../src/data/funding.js";
import { logger } from "../src/logger.js";

async function main() {
  if (!config.vault.address) {
    console.error("Set VAULT_ADDRESS in .env first");
    process.exit(1);
  }

  console.log("\n══════════════════════════════════════");
  console.log("  MERIDIAN VAULT STATUS");
  console.log("══════════════════════════════════════\n");

  // Vault state
  try {
    const vault = await getVaultState(config.vault.address);
    console.log("VAULT:");
    console.log(`  Address:        ${vault.address}`);
    console.log(`  Total Assets:   $${vault.totalAssets.toFixed(2)}`);
    console.log(`  Asset/Share:    ${vault.assetPerShare.toFixed(6)}`);
    console.log(`  Deployed:       $${vault.deployedAssets.toFixed(2)}`);
  } catch (err) {
    console.log("  (Vault not yet initialized or unreachable)");
  }

  // Drift portfolio
  try {
    await initDrift();
    const portfolio = await getPortfolioState();
    console.log("\nDRIFT PORTFOLIO:");
    console.log(`  Total Equity:   $${portfolio.totalEquity.toFixed(2)}`);
    console.log(`  Free Collateral:$${portfolio.freeCollateral.toFixed(2)}`);
    console.log(`  Health Factor:  ${portfolio.healthFactor.toFixed(3)}`);
    console.log(`  Unrealized PnL: $${portfolio.totalUnrealizedPnl.toFixed(2)}`);
    console.log(`  Positions:      ${portfolio.positions.length}`);

    for (const pos of portfolio.positions) {
      console.log(
        `    ${pos.marketName}: ${pos.side} ${pos.size.toFixed(4)} @ $${pos.markPrice.toFixed(2)} (PnL: $${pos.unrealizedPnl.toFixed(2)})`
      );
    }
  } catch (err) {
    console.log("  (Drift not connected)");
  }

  // Funding rates
  console.log("\nFUNDING RATES:");
  const markets = await fetchAllMarketData(config.strategy.markets);
  for (const m of markets) {
    const emoji =
      m.fundingRateApr > 10 ? "🟢" : m.fundingRateApr > 0 ? "🟡" : "🔴";
    console.log(
      `  ${emoji} ${m.marketName.padEnd(15)} ${m.fundingRateApr.toFixed(2)}% APR  |  OI: $${(m.openInterest / 1e6).toFixed(1)}M`
    );
  }

  console.log("\n══════════════════════════════════════\n");
}

main().catch(console.error);
