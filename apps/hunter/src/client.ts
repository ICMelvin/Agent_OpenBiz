import { SelfAgent } from "@selfxyz/agent-sdk";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { getAddress, parseUnits, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { GatewayNetworkConfig } from "@bountygate/gateway";

export interface SignedRequest {
  method: string;
  url: string;
  body: string;
  headers: Record<string, string>;
}

export interface HunterClientOptions {
  privateKey: Hex;
  network: GatewayNetworkConfig;
  baseFetch?: typeof fetch;
  reportFeeUsdc?: string;
  onSignedRequest?: (request: SignedRequest) => void;
}

export interface HunterClient {
  agent: SelfAgent;
  account: ReturnType<typeof privateKeyToAccount>;
  fetchWithPayment: typeof fetch;
}

function paymentLimit(
  network: GatewayNetworkConfig,
  configuredFee: string | undefined,
): { fee: string; atomicFee: string } {
  const fee = configuredFee?.trim() || "0.01";
  if (!/^\d+(?:\.\d{1,6})?$/.test(fee)) {
    throw new Error("REPORT_FEE_USDC must be a positive USDC amount with at most six decimals.");
  }
  let atomicFee: bigint;
  try {
    atomicFee = parseUnits(fee, network.paymentToken.decimals);
  } catch {
    throw new Error("REPORT_FEE_USDC must be a valid USDC amount.");
  }
  if (atomicFee <= 0n) {
    throw new Error("REPORT_FEE_USDC must be greater than zero.");
  }
  return { fee, atomicFee: atomicFee.toString() };
}

export function createHunterClient(options: HunterClientOptions): HunterClient {
  const agent = new SelfAgent({
    privateKey: options.privateKey,
    network: options.network.selfNetwork,
    rpcUrl: options.network.rpcUrl,
  });
  const account = privateKeyToAccount(options.privateKey);
  const baseFetch = options.baseFetch ?? globalThis.fetch;
  let lastSignedTimestamp = 0;
  let signingQueue = Promise.resolve();

  const signRequest = async (
    method: string,
    url: string,
    body: string,
  ): Promise<Record<string, string>> => {
    let release: (() => void) | undefined;
    const queued = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = signingQueue;
    signingQueue = queued;
    await previous;
    try {
      while (Date.now() <= lastSignedTimestamp) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 1));
      }
      const headers = await agent.signRequest(method, url, body);
      const timestamp = Number(headers["x-self-agent-timestamp"]);
      if (!Number.isSafeInteger(timestamp) || timestamp <= lastSignedTimestamp) {
        throw new Error("Self Agent SDK returned a non-increasing request timestamp.");
      }
      lastSignedTimestamp = timestamp;
      return headers;
    } finally {
      release?.();
    }
  };

  const signedFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? ""
        : await request.clone().text();
    const authHeaders = await signRequest(request.method, request.url, body);
    options.onSignedRequest?.({
      method: request.method,
      url: request.url,
      body,
      headers: authHeaders,
    });
    const headers = new Headers(request.headers);
    for (const [name, value] of Object.entries(authHeaders)) {
      headers.set(name, value);
    }
    return baseFetch(new Request(request, { headers }));
  };

  const { fee, atomicFee } = paymentLimit(options.network, options.reportFeeUsdc);
  const paymentClient = new x402Client();
  paymentClient.setSpendControls({
    allowedAssets: [
      {
        network: options.network.x402Network,
        asset: getAddress(options.network.paymentToken.address),
        maxAmountPerPayment: atomicFee,
      },
    ],
    maxAmountPerPayment: `$${fee}`,
  });
  paymentClient.register(
    options.network.x402Network,
    new ExactEvmScheme(account, { rpcUrl: options.network.rpcUrl }),
  );

  return {
    agent,
    account,
    fetchWithPayment: wrapFetchWithPayment(signedFetch, paymentClient),
  };
}
