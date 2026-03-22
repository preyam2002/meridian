import { Keypair, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { VoltrClient } from "@voltr/vault-sdk";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import BN from "bn.js";
import { config, getConnection } from "../src/config.js";
import { logger } from "../src/logger.js";

const DRIFT_ADAPTOR_PROGRAM_ID_STR = "EBN93eXs5fHGBABuajQqdsKRkCgaqtJa8vEFD6vKXiP";

async function main() {
  const connection = getConnection();
  const wallet = config.wallet.keypair;
  const client = new VoltrClient(connection, wallet);

  logger.info("Initializing Meridian vault...");
  logger.info(`Admin/Manager: ${wallet.publicKey.toBase58()}`);
  logger.info(`Asset: USDC (${config.vault.assetMint.toBase58()})`);

  // Generate vault keypair
  const vaultKeypair = Keypair.generate();
  logger.info(`Vault address: ${vaultKeypair.publicKey.toBase58()}`);

  // Step 1: Initialize vault
  const vaultConfig = {
    maxCap: new BN("1000000000000"), // 1M USDC
    startAtTs: new BN(Math.floor(Date.now() / 1000)),
    lockedProfitDegradationDuration: new BN(86400),
    managerManagementFee: config.vault.managementFeeBps,
    managerPerformanceFee: config.vault.performanceFeeBps,
    adminManagementFee: 0,
    adminPerformanceFee: 0,
    redemptionFee: 0,
    issuanceFee: 0,
    withdrawalWaitingPeriod: new BN(config.vault.withdrawalWaitingPeriodSec),
  };

  const initIx = await client.createInitializeVaultIx(
    {
      config: vaultConfig,
      name: config.vault.name,
      description: config.vault.description,
    },
    {
      vault: vaultKeypair.publicKey,
      vaultAssetMint: config.vault.assetMint,
      admin: wallet.publicKey,
      manager: wallet.publicKey,
      payer: wallet.publicKey,
    }
  );

  const tx1 = new Transaction().add(initIx);
  const sig1 = await sendAndConfirmTransaction(connection, tx1, [
    wallet,
    vaultKeypair,
  ]);
  logger.info(`Vault initialized: ${sig1}`);

  // Step 2: Create LP token metadata
  const metadataIx = await client.createCreateLpMetadataIx(
    {
      name: "Meridian Vault LP",
      symbol: "mVLT",
      uri: "",
    },
    {
      payer: wallet.publicKey,
      admin: wallet.publicKey,
      vault: vaultKeypair.publicKey,
    }
  );

  const tx2 = new Transaction().add(metadataIx);
  const sig2 = await sendAndConfirmTransaction(connection, tx2, [wallet]);
  logger.info(`LP metadata created: ${sig2}`);

  // Step 3: Add Drift adaptor
  const { PublicKey } = await import("@solana/web3.js");
  const driftAdaptorProgram = new PublicKey(DRIFT_ADAPTOR_PROGRAM_ID_STR);

  const addAdaptorIx = await client.createAddAdaptorIx({
    vault: vaultKeypair.publicKey,
    payer: wallet.publicKey,
    admin: wallet.publicKey,
    adaptorProgram: driftAdaptorProgram,
  });

  const tx3 = new Transaction().add(addAdaptorIx);
  const sig3 = await sendAndConfirmTransaction(connection, tx3, [wallet]);
  logger.info(`Drift adaptor added: ${sig3}`);

  // Output
  console.log("\n══════════════════════════════════════");
  console.log("  MERIDIAN VAULT CREATED SUCCESSFULLY");
  console.log("══════════════════════════════════════");
  console.log(`Vault:   ${vaultKeypair.publicKey.toBase58()}`);
  console.log(`Admin:   ${wallet.publicKey.toBase58()}`);
  console.log(`Manager: ${wallet.publicKey.toBase58()}`);
  console.log(`Asset:   USDC`);
  console.log("\nAdd to .env:");
  console.log(`VAULT_ADDRESS=${vaultKeypair.publicKey.toBase58()}`);
  console.log("══════════════════════════════════════\n");
}

main().catch((err) => {
  logger.error("Vault initialization failed", { error: err });
  process.exit(1);
});
