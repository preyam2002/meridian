import { VoltrClient } from "@voltr/vault-sdk";
import { Connection, PublicKey, Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import BN from "bn.js";
import { config, getConnection } from "../config.js";
import type { VaultState } from "../types.js";
import { logger } from "../logger.js";

// Ranger program IDs from SDK
const DRIFT_ADAPTOR_PROGRAM_ID = new PublicKey(
  "EBN93eXs5fHGBABuajQqdsKRkCgaqtJa8vEFD6vKXiP"
);

let voltrClient: VoltrClient | null = null;

export function getVoltrClient(): VoltrClient {
  if (!voltrClient) {
    const connection = getConnection();
    voltrClient = new VoltrClient(connection, config.wallet.keypair);
  }
  return voltrClient;
}

/** Initialize a new Ranger Earn vault */
export async function initializeVault(
  vaultKeypair: Keypair
): Promise<PublicKey> {
  const client = getVoltrClient();
  const wallet = config.wallet.keypair;

  const vaultConfig = {
    maxCap: new BN("1000000000000"), // 1M USDC (6 decimals)
    startAtTs: new BN(Math.floor(Date.now() / 1000)),
    lockedProfitDegradationDuration: new BN(86400), // 24h
    managerManagementFee: config.vault.managementFeeBps,
    managerPerformanceFee: config.vault.performanceFeeBps,
    adminManagementFee: 0,
    adminPerformanceFee: 0,
    redemptionFee: 0,
    issuanceFee: 0,
    withdrawalWaitingPeriod: new BN(config.vault.withdrawalWaitingPeriodSec),
  };

  const ix = await client.createInitializeVaultIx(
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

  logger.info("Vault initialized", {
    vault: vaultKeypair.publicKey.toBase58(),
  });

  return vaultKeypair.publicKey;
}

/** Add Drift adaptor to the vault */
export async function addDriftAdaptor(vaultAddress: PublicKey): Promise<void> {
  const client = getVoltrClient();
  const wallet = config.wallet.keypair;

  const ix = await client.createAddAdaptorIx({
    vault: vaultAddress,
    payer: wallet.publicKey,
    admin: wallet.publicKey,
    adaptorProgram: DRIFT_ADAPTOR_PROGRAM_ID,
  });

  logger.info("Drift adaptor added to vault");
}

/** Deposit vault funds into Drift strategy */
export async function depositToStrategy(
  vaultAddress: PublicKey,
  strategyAddress: PublicKey,
  amount: BN
): Promise<void> {
  const client = getVoltrClient();
  const wallet = config.wallet.keypair;

  const ix = await client.createDepositStrategyIx(
    {
      depositAmount: amount,
      instructionDiscriminator: null,
      additionalArgs: null,
    },
    {
      manager: wallet.publicKey,
      vault: vaultAddress,
      vaultAssetMint: config.vault.assetMint,
      strategy: strategyAddress,
      assetTokenProgram: TOKEN_PROGRAM_ID,
      adaptorProgram: DRIFT_ADAPTOR_PROGRAM_ID,
      remainingAccounts: [],
    }
  );

  logger.info("Deposited to Drift strategy", {
    amount: amount.toString(),
    strategy: strategyAddress.toBase58(),
  });
}

/** Withdraw vault funds from Drift strategy */
export async function withdrawFromStrategy(
  vaultAddress: PublicKey,
  strategyAddress: PublicKey,
  amount: BN
): Promise<void> {
  const client = getVoltrClient();
  const wallet = config.wallet.keypair;

  const ix = await client.createWithdrawStrategyIx(
    {
      withdrawAmount: amount,
      instructionDiscriminator: null,
      additionalArgs: null,
    },
    {
      manager: wallet.publicKey,
      vault: vaultAddress,
      vaultAssetMint: config.vault.assetMint,
      strategy: strategyAddress,
      assetTokenProgram: TOKEN_PROGRAM_ID,
      adaptorProgram: DRIFT_ADAPTOR_PROGRAM_ID,
      remainingAccounts: [],
    }
  );

  logger.info("Withdrawn from Drift strategy", {
    amount: amount.toString(),
  });
}

/** Get current vault state */
export async function getVaultState(
  vaultAddress: PublicKey
): Promise<VaultState> {
  const client = getVoltrClient();
  const account = await client.fetchVaultAccount(vaultAddress);
  const { totalValue } =
    await client.getPositionAndTotalValuesForVault(vaultAddress);
  const assetPerLp = await client.getCurrentAssetPerLpForVault(vaultAddress);
  const lpBreakdown = await client.getVaultLpSupplyBreakdown(vaultAddress);

  return {
    address: vaultAddress.toBase58(),
    totalAssets: totalValue,
    totalShares: lpBreakdown.total.toNumber(),
    assetPerShare: assetPerLp,
    idleAssets: 0, // TODO: compute from idle balance
    deployedAssets: totalValue,
    pendingWithdrawals: 0,
  };
}
