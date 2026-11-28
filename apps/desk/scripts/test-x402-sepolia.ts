import "dotenv/config";
import { serve } from "@hono/node-server";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { Hono } from "hono";
import { isHex, getAddress, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createX402SellerMiddleware,
  getNetworkConfig,
  humanQuota,
  InMemoryHumanQuotaStore,
  selfAgentGate,
  type SelfVerifier,
} from "@bountygate/gateway";
import type { VerificationResult } from "@selfxyz/agent-sdk";
import type { SelfGateEnvironment } from "@bountygate/gateway";

const config = getNetworkConfig();
if (config.name !== "sepolia") {
  throw new Error("The live x402 test refuses to run unless NETWORK selects Celo Sepolia.");
}

const buyerKey = process.env.HUNTER_TESTNET_PRIVATE_KEY;
if (!buyerKey || !isHex(buyerKey) || buyerKey.length !== 66) {
  throw new Error("HUNTER_TESTNET_PRIVATE_KEY must be set to a valid testnet key in .env.");
}

const fee = process.env.REPORT_FEE_USDC?.trim() || "0.01";
const atomicFee = parseUnits(fee, config.paymentToken.decimals).toString();
const account = privateKeyToAccount(buyerKey);
const fixture: VerificationResult = {
  valid: true,
  agentAddress: account.address,
  agentKey: `0x${"1".repeat(64)}`,
  agentId: 1n,
  agentCount: 1n,
  nullifier: 1n,
};
const verifier: SelfVerifier = {
  verify: async () => fixture,
  isSelfProvider: async () => true,
};

const app = new Hono<SelfGateEnvironment>();
app.post(
  "/v1/reports",
  selfAgentGate(verifier),
  humanQuota(new InMemoryHumanQuotaStore(), {
    freshLimit: 10,
    staleLimit: 1,
    windowMs: 86_400_000,
  }),
  createX402SellerMiddleware(),
  (context) => context.json({ accepted: true }),
);

let server: ReturnType<typeof serve> | undefined;

try {
  const port = await new Promise<number>((resolve, reject) => {
    const runningServer = serve({ fetch: app.fetch, port: 0 }, (info) => resolve(info.port));
    server = runningServer;
    runningServer.on("error", reject);
  });

  const client = new x402Client();
  client.setSpendControls({
    allowedAssets: [
      {
        network: config.x402Network,
        asset: getAddress(config.paymentToken.address),
        maxAmountPerPayment: atomicFee,
      },
    ],
    maxAmountPerPayment: "$1",
  });
  client.register(
    "eip155:*",
    new ExactEvmScheme(account, { rpcUrl: config.rpcUrl }),
  );
  const paidFetch = wrapFetchWithPayment(fetch, client);
  const response = await paidFetch(`http://127.0.0.1:${port}/v1/reports`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-self-agent-signature": "test-only-self-gate-fixture",
      "x-self-agent-timestamp": Date.now().toString(),
    },
    body: JSON.stringify({ test: "live Sepolia x402 settlement" }),
  });

  const encodedSettlement = response.headers.get("x-payment-response");
  if (!response.ok || !encodedSettlement) {
    throw new Error(`Sepolia x402 request failed with HTTP ${response.status}.`);
  }
  const settlement = decodePaymentResponseHeader(encodedSettlement);
  if (!settlement.success) {
    throw new Error("The Sepolia facilitator did not settle the payment.");
  }

  console.log(
    JSON.stringify({
      network: config.x402Network,
      status: response.status,
      transactionHash: settlement.transaction,
      explorerUrl: `${config.explorerUrl}/tx/${settlement.transaction}`,
    }),
  );
} finally {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => (error ? reject(error) : resolve()));
    });
  }
}
