import { getAddress, parseAbi, type Hash } from "viem";
import {
  createTaggedWalletFromEnv,
  createNetworkChain,
  getNetworkConfig,
  TaggedTransactionError,
  type TaggedWallet,
} from "@bountygate/gateway";
import { SqliteLedger } from "./database.js";
import { formatUsdc, getPayoutConfig } from "./payout-config.js";
import type { Severity } from "./severity.js";

const transferAbi = parseAbi([
  "function transfer(address to, uint256 value) returns (bool)",
]);

export interface PayoutWallet {
  sendTagged: TaggedWallet["sendTagged"];
  verifyTx(hash: Hash): Promise<{ codes: string[] }>;
  waitForTransactionReceipt(hash: Hash): Promise<{ status: "success" | "reverted" }>;
}

export interface PayoutOutcome {
  status: "paid" | "blocked" | "duplicate" | "failed";
  reason?: string;
  amount?: string;
  recipient?: string;
  severity: Severity;
  txHash?: Hash;
  tagVerified?: boolean;
}

export interface PayoutProcessorOptions {
  tag?: string;
  walletFactory?: () => PayoutWallet;
  config?: ReturnType<typeof getPayoutConfig>;
  network?: string;
}

export function createPayoutProcessor(
  ledger: SqliteLedger,
  options: PayoutProcessorOptions = {},
): (reportId: string, severity: Severity) => Promise<PayoutOutcome> {
  const network = options.network ?? getNetworkConfig().name;
  const selectedNetwork = getNetworkConfig(network);
  const config =
    options.config ?? getPayoutConfig(process.env, selectedNetwork.name);
  const tag = options.tag ?? process.env.ATTRIBUTION_TAG?.trim();
  const keyConfigured = Boolean(process.env.DESK_PRIVATE_KEY);
  const walletFactory =
    options.walletFactory ?? (() => createTaggedWalletFromEnv("DESK_PRIVATE_KEY"));

  return async (reportId, severity) => {
    let blockedReason: string | undefined;
    const maximumPerPayout = config.maximumPerPayout;
    if (selectedNetwork.name === "mainnet" &&
      (!maximumPerPayout || !config.mainnetTotalBudget)) {
      blockedReason = "mainnet_payout_caps_missing";
    } else if (
      selectedNetwork.name === "mainnet" &&
      maximumPerPayout !== undefined &&
      config.amounts[severity] > maximumPerPayout
    ) {
      blockedReason = "mainnet_maximum_per_payout_exceeded";
    } else if (!tag) blockedReason = "attribution_tag_missing";
    else if (!keyConfigured && !options.walletFactory) blockedReason = "desk_wallet_not_configured";

    const start = ledger.startPayout({
      reportId,
      severity,
      amount: config.amounts[severity],
      nullifierLifetimeCap: config.nullifierLifetimeCap,
      globalBudgetCap: config.globalBudgetCap,
      ...(blockedReason ? { blockedReason } : {}),
    });

    if (start.kind === "duplicate") {
      ledger.recordEvent({
        reportId,
        stage: "payout",
        decision: "duplicate_attempt",
      });
      return { status: "duplicate", reason: start.payout.status, severity };
    }

    if (start.kind === "blocked") {
      ledger.recordEvent({
        reportId,
        stage: "payout",
        decision: "blocked",
        details: { reason: start.payout.reason, amount: formatUsdc(start.payout.amountUnits) },
      });
      return {
        status: "blocked",
        reason: start.payout.reason ?? "payout_blocked",
        amount: formatUsdc(start.payout.amountUnits),
        recipient: start.payout.recipient,
        severity,
      };
    }

    ledger.recordEvent({
      reportId,
      stage: "payout",
      decision: "reserved",
      details: {
        amount: formatUsdc(start.payout.amountUnits),
        recipient: start.payout.recipient,
        severity,
      },
    });

    let hash: Hash | undefined;
    let tagVerified: boolean | undefined;
    let tagResultJson: string | undefined;
    try {
      if (!tag) throw new Error("ATTRIBUTION_TAG is required before sending a payout.");
      const wallet = walletFactory();
      hash = await wallet.sendTagged({
        address: selectedNetwork.paymentToken.address,
        abi: transferAbi,
        functionName: "transfer",
        chain: createNetworkChain(selectedNetwork),
        account: null,
        args: [
          getAddress(start.payout.recipient),
          BigInt(start.payout.amountUnits),
        ],
      });
      const tagResult = await wallet.verifyTx(hash);
      tagVerified = tagResult.codes.includes(tag);
      tagResultJson = JSON.stringify({ verified: tagVerified, codes: tagResult.codes });
      if (!tagVerified) {
        throw new Error(`Attribution tag verification failed for transaction ${hash}.`);
      }

      const receipt = await wallet.waitForTransactionReceipt(hash);
      if (receipt.status !== "success") {
        throw new Error(`Tagged transaction ${hash} reverted.`);
      }

      ledger.finishPayout(reportId, { txHash: hash, tagResult: tagResultJson });
      ledger.recordEvent({
        reportId,
        stage: "payout",
        decision: "paid",
        txHash: hash,
        details: {
          amount: formatUsdc(start.payout.amountUnits),
          recipient: start.payout.recipient,
          severity,
          tagVerified: true,
        },
      });
      return {
        status: "paid",
        amount: formatUsdc(start.payout.amountUnits),
        recipient: start.payout.recipient,
        severity,
        txHash: hash,
        tagVerified: true,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Payout transaction failed.";
      if (!hash && error instanceof TaggedTransactionError) hash = error.hash;
      if (hash && tagVerified === undefined) {
        tagVerified = false;
        tagResultJson = JSON.stringify({ verified: false, error: reason });
      }
      ledger.failPayout(
        reportId,
        reason,
        hash,
        tagVerified === undefined || tagResultJson === undefined
          ? undefined
          : { verified: tagVerified, result: tagResultJson },
      );
      return {
        status: "failed",
        reason,
        amount: formatUsdc(start.payout.amountUnits),
        recipient: start.payout.recipient,
        severity,
        ...(hash ? { txHash: hash } : {}),
        tagVerified: tagVerified ?? false,
      };
    }
  };
}
