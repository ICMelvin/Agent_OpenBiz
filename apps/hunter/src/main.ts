import "../../desk/src/load-root-env.js";
import { getHunterCredentials } from "./config.js";
import { createHunterClient } from "./client.js";
import { submitSeededReport } from "./workflow.js";

async function main(): Promise<void> {
  const deskUrl = process.env.DESK_BASE_URL?.trim();
  if (!deskUrl) throw new Error("DESK_BASE_URL is required.");
  const credentials = getHunterCredentials();
  const client = createHunterClient({
    privateKey: credentials.privateKey,
    network: credentials.network,
  });

  console.log(`Submitting pinned ${credentials.network.name} vault-demo PoC as ${client.agent.address}.`);
  const report = await submitSeededReport(client, deskUrl);
  console.log(`Report ${report.id}: ${report.status}; PoC ${report.pocResult}; severity ${report.severity ?? "not assigned"}.`);
  console.log(`x402 fee transaction: ${report.feeTransactionHash}`);
  console.log(`Fee explorer: ${report.feeExplorerUrl}`);
  if (report.payout?.txHash) {
    console.log(`Payout ${report.payout.amount} USDC: ${report.payout.txHash}`);
    console.log(`Explorer: ${report.payout.txUrl ?? "not provided"}`);
    console.log(`Attribution tag verified: ${report.payout.tagVerified === true ? "yes" : "no"}`);
  } else {
    console.log(`No payout transaction: ${report.payout?.reason ?? report.payout?.status ?? "not eligible"}.`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Hunter run failed.");
  process.exitCode = 1;
});
