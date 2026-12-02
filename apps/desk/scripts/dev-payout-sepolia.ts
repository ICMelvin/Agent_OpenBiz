import "../src/load-root-env.js";
import { getAddress, parseAbi, parseUnits, type Hash } from "viem";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTaggedWalletFromEnv, createNetworkChain, getNetworkConfig, type TaggedWallet } from "@bountygate/gateway";

const transferAbi = parseAbi([
  "function transfer(address to, uint256 value) returns (bool)",
]);

export interface DevPayoutResult {
  txHash: Hash;
  amount: string;
  recipient: string;
  tagVerified: true;
}

export async function runSepoliaDevPayout(
  environment: NodeJS.ProcessEnv = process.env,
  walletFactory: () => Pick<
    TaggedWallet,
    "sendTagged" | "verifyTx" | "waitForTransactionReceipt"
  > = () => createTaggedWalletFromEnv("DESK_PRIVATE_KEY"),
): Promise<DevPayoutResult> {
  if (environment.NETWORK !== "sepolia") {
    throw new Error("NETWORK is not set to sepolia.");
  }
  const tag = environment.ATTRIBUTION_TAG?.trim();
  if (!tag) throw new Error("ATTRIBUTION_TAG is empty or not set.");
  if (!environment.DESK_PRIVATE_KEY?.trim()) {
    throw new Error("DESK_PRIVATE_KEY is empty or not set.");
  }

  const recipientValue = environment.HUNTER_TESTNET_ADDRESS?.trim();
  if (!recipientValue) throw new Error("HUNTER_TESTNET_ADDRESS is empty or not set.");
  const recipient = getAddress(recipientValue);
  const amount = environment.PAYOUT_DEV_AMOUNT_USDC ?? "0.10";
  const amountUnits = parseUnits(amount, 6);
  if (amountUnits <= 0n) throw new Error("PAYOUT_DEV_AMOUNT_USDC must be greater than zero.");

  const network = getNetworkConfig("sepolia");
  const wallet = walletFactory();
  const txHash = await wallet.sendTagged({
    address: network.paymentToken.address,
    abi: transferAbi,
    functionName: "transfer",
    chain: createNetworkChain(network),
    account: null,
    args: [recipient, amountUnits],
  });
  const receipt = await wallet.waitForTransactionReceipt(txHash);
  if (receipt.status !== "success") {
    throw new Error(`Tagged dev payout transaction ${txHash} reverted.`);
  }
  const verification = await wallet.verifyTx(txHash);
  if (!verification.codes.includes(tag)) {
    throw new Error(`Attribution tag verification failed for transaction ${txHash}.`);
  }

  return { txHash, amount, recipient, tagVerified: true };
}

const scriptPath = process.argv[1];
if (scriptPath && fileURLToPath(import.meta.url) === resolve(scriptPath)) {
  runSepoliaDevPayout()
    .then(({ txHash, amount, recipient, tagVerified }) => {
      console.log(`Sepolia dev payout sent: ${amount} USDC to ${recipient}`);
      console.log(`Attribution verified: ${tagVerified}`);
      console.log(`Transaction: ${txHash}`);
      console.log(`${getNetworkConfig("sepolia").explorerUrl}/tx/${txHash}`);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "Sepolia dev payout failed.");
      process.exitCode = 1;
    });
}
