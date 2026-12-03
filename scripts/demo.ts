import "../apps/desk/src/load-root-env.js";
import { randomBytes } from "node:crypto";
import { serve } from "@hono/node-server";
import { createDeskApp } from "../apps/desk/src/app.js";
import { SqliteLedger } from "../apps/desk/src/database.js";
import { routeReport } from "../apps/desk/src/manager.js";
import { createX402SellerMiddleware, getNetworkConfig } from "../packages/gateway/src/index.js";
import { createHunterClient } from "../apps/hunter/src/client.js";
import {
  generateDemoAgentKey,
  getHunterCredentials,
  getSecondDemoAgentKey,
  hunterAddressFromPrivateKey,
} from "../apps/hunter/src/config.js";
import { SepoliaDemoVerifier } from "../apps/hunter/src/dev-mock-verifier.js";
import { submitSeededReport } from "../apps/hunter/src/workflow.js";
import { formatUsdc, getPayoutConfig } from "../apps/desk/src/payout-config.js";

const network = getNetworkConfig();
const useMock = process.env.DEMO_MOCK_SELF?.trim() === "1";
if (useMock && network.name === "mainnet") {
  throw new Error("DEMO_MOCK_SELF=1 is forbidden when NETWORK=mainnet.");
}
if (network.name === "sepolia" && !useMock) {
  throw new Error("Set DEMO_MOCK_SELF=1 for the Sepolia-only local mock-verifier demo.");
}

function signedIdentity(
  client: ReturnType<typeof createHunterClient>,
  agentId: bigint,
  nullifier: bigint,
): { address: string; agentKey: string; agentId: bigint; nullifier: bigint; agentCount: bigint } {
  return {
    address: client.agent.address,
    agentKey: client.agent.agentKey,
    agentId,
    nullifier,
    agentCount: 2n,
  };
}

function reportFeeUsdc(): string {
  const fee = process.env.REPORT_FEE_USDC?.trim() || "0.01";
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(fee)) {
    throw new Error("REPORT_FEE_USDC must be a positive USDC amount with at most six decimals.");
  }
  const [whole = "0", fractional = ""] = fee.split(".");
  if (BigInt(whole) * 1_000_000n + BigInt(fractional.padEnd(6, "0") || "0") <= 0n) {
    throw new Error("REPORT_FEE_USDC must be greater than zero.");
  }
  return fee;
}

function assertMainnetAgentAddresses(hunterAddress: string, secondAddress: string): void {
  const expectedHunterAddress = process.env.HUNTER_AGENT_ADDRESS?.trim();
  if (!expectedHunterAddress) {
    throw new Error("HUNTER_AGENT_ADDRESS is required for the mainnet demo.");
  }
  if (expectedHunterAddress.toLowerCase() !== hunterAddress.toLowerCase()) {
    throw new Error("HUNTER_AGENT_ADDRESS does not match HUNTER_AGENT_PRIVATE_KEY.");
  }

  const expectedSecondAddress = process.env.DEMO_SECOND_AGENT_ADDRESS?.trim();
  if (!expectedSecondAddress) {
    throw new Error("DEMO_SECOND_AGENT_ADDRESS is required for the mainnet demo.");
  }
  if (expectedSecondAddress.toLowerCase() !== secondAddress.toLowerCase()) {
    throw new Error("DEMO_SECOND_AGENT_ADDRESS does not match HUNTER_AGENT_2_PRIVATE_KEY.");
  }
}

function printMainnetDryRun(
  hunterAddress: string,
  secondAddress: string,
  fee: string,
): void {
  const payoutConfig = getPayoutConfig(process.env, "mainnet");
  const maximumPerPayout = payoutConfig.maximumPerPayout;
  const mainnetTotalBudget = payoutConfig.mainnetTotalBudget;
  if (maximumPerPayout === undefined || mainnetTotalBudget === undefined) {
    throw new Error("Mainnet payout caps are required for the demo.");
  }

  console.log("MAINNET DRY RUN: no network requests or transactions were made.");
  console.log("Self verification: real Self Agent ID verifier will be used with --send.");
  console.log(`Hunter agent: ${hunterAddress}`);
  console.log(`Second agent (slot 2): ${secondAddress}`);
  console.log("(a) Unverified agent: expected HTTP 403; fee 0 USDC.");
  console.log(`(b) Verified hunter: expected one x402 fee of ${fee} USDC.`);
  console.log(`    Expected high-severity payout: ${formatUsdc(payoutConfig.amounts.high)} USDC.`);
  console.log("(c) Same-human second agent: expected HTTP 429; fee 0 USDC.");
  console.log(`Expected total x402 fees: ${fee} USDC.`);
  console.log(`Maximum planned payout total: ${formatUsdc(payoutConfig.amounts.high)} USDC.`);
  console.log(`Hard maximum per payout: ${formatUsdc(maximumPerPayout)} USDC.`);
  console.log(`Total mainnet budget cap: ${formatUsdc(mainnetTotalBudget)} USDC.`);
  console.log("Review the plan, then rerun this command with --send to execute.");
}

async function main(): Promise<void> {
  const argumentsList = process.argv.slice(2);
  if (argumentsList.some((argument) => argument !== "--send")) {
    throw new Error("Only the optional --send flag is supported.");
  }
  const shouldSend = argumentsList.includes("--send");
  const credentials = getHunterCredentials();
  const siblingKey = getSecondDemoAgentKey(network.name);
  const mockVerifier = useMock ? new SepoliaDemoVerifier(network.name) : undefined;
  const fee = reportFeeUsdc();
  const hunterAddress = hunterAddressFromPrivateKey(credentials.privateKey);
  const secondAddress = hunterAddressFromPrivateKey(siblingKey);

  if (network.name === "mainnet") {
    assertMainnetAgentAddresses(hunterAddress, secondAddress);
    if (!shouldSend) {
      printMainnetDryRun(hunterAddress, secondAddress, fee);
      return;
    }
  }

  const ledger = new SqliteLedger(process.env.DEMO_DB_PATH?.trim() || undefined);
  let paymentMiddlewareCalls = 0;
  let server: ReturnType<typeof serve> | undefined;

  try {
    const realPaymentMiddleware = createX402SellerMiddleware();
    const deskApp = createDeskApp({
      ledger,
      ...(mockVerifier ? { verifier: mockVerifier.verifier } : {}),
      paymentMiddleware: async (context, next) => {
        paymentMiddlewareCalls += 1;
        return realPaymentMiddleware(context, next);
      },
      freshDailyLimit: 1,
      reportRouter: (report) => routeReport(report, {}),
    }).app;
    const port = await new Promise<number>((resolve, reject) => {
      const started = serve({ fetch: deskApp.fetch, port: 0 }, (info) => resolve(info.port));
      server = started;
      started.on("error", reject);
    });
    const deskUrl = `http://127.0.0.1:${port}`;
    const transport: typeof fetch = (input, init) => fetch(input, init);

    console.log(`NETWORK=${network.name}; desk local transport; live x402 and payout rails remain configured.`);
    console.log(
      useMock
        ? "SELF VERIFIER: DEV-ONLY MOCK (Sepolia only; no passport or on-chain Self proof is checked)."
        : "SELF VERIFIER: real Self Agent ID verifier.",
    );

    const nullifier = BigInt(`0x${randomBytes(32).toString("hex")}`) || 1n;
    const reportClient = createHunterClient({
      privateKey: credentials.privateKey,
      network,
      reportFeeUsdc: fee,
      baseFetch: transport,
      onSignedRequest: (request) => {
        const signature = request.headers["x-self-agent-signature"];
        if (signature && mockVerifier) {
          mockVerifier.record(
            signature,
            { method: request.method, url: request.url, body: request.body },
            signedIdentity(reportClient, 1n, nullifier),
          );
        }
      },
    });

    console.log("\n(a) Unverified agent is rejected before x402.");
    const unverified = createHunterClient({
      privateKey: generateDemoAgentKey(),
      network,
      reportFeeUsdc: fee,
      baseFetch: transport,
    });
    const unverifiedResponse = await unverified.fetchWithPayment(new URL("/v1/reports", deskUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ demo: "unverified" }),
    });
    console.log(`HTTP ${unverifiedResponse.status}; x402 middleware calls: ${paymentMiddlewareCalls}.`);
    if (unverifiedResponse.status !== 403 || paymentMiddlewareCalls !== 0) {
      throw new Error("Scenario (a) did not reject before x402.");
    }

    console.log("\n(b) Verified hunter submits the pinned PoC and pays the fee.");
    const result = await submitSeededReport(reportClient, deskUrl, transport, {
      reportLabel: randomBytes(4).toString("hex"),
    });
    console.log(`Report ${result.id}; PoC ${result.pocResult}; severity ${result.severity ?? "not assigned"}.`);
    console.log(`x402 fee transaction: ${result.feeTransactionHash}`);
    console.log(`Fee explorer: ${result.feeExplorerUrl}`);
    if (result.pocResult !== "passed" || !result.severity) {
      throw new Error("Scenario (b) did not produce a passing PoC with computed severity.");
    }
    if (result.payout?.txHash) {
      console.log(`Payout ${result.payout.amount} USDC: ${result.payout.txHash}`);
      console.log(`Explorer: ${result.payout.txUrl ?? "not provided"}`);
      console.log(`Attribution tag verified: ${result.payout.tagVerified === true ? "yes" : "no"}`);
    } else {
      console.log(`Payout status: ${result.payout?.status ?? "not eligible"} (${result.payout?.reason ?? "no transaction"}).`);
    }
    if (
      result.payout?.status !== "paid" ||
      !result.payout.txHash ||
      result.payout.tagVerified !== true
    ) {
      throw new Error("Scenario (b) did not produce a tagged payout with a verified attribution tag.");
    }

    console.log("\n(c) A second agent for the same human is rejected by the quota.");
    const quotaClient = createHunterClient({
      privateKey: siblingKey,
      network,
      reportFeeUsdc: fee,
      baseFetch: transport,
      onSignedRequest: (request) => {
        const signature = request.headers["x-self-agent-signature"];
        if (signature && mockVerifier) {
          mockVerifier.record(
            signature,
            { method: request.method, url: request.url, body: request.body },
            signedIdentity(
              quotaClient,
              2n,
              nullifier,
            ),
          );
        }
      },
    });
    const siblingResponse = await quotaClient.fetchWithPayment(new URL("/v1/reports", deskUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ demo: "same-human-second-agent" }),
    });
    console.log(`HTTP ${siblingResponse.status}; no second x402 settlement is expected.`);
    if (siblingResponse.status !== 429) throw new Error("Scenario (c) did not return HTTP 429.");
  } finally {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server?.close((error) => (error ? reject(error) : resolve()));
      });
    }
    ledger.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Demo failed.");
  process.exitCode = 1;
});
