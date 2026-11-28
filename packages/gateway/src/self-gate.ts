import {
  NETWORKS,
  REGISTRY_ABI,
  SelfAgentVerifier,
  type VerificationResult,
} from "@selfxyz/agent-sdk";
import type { MiddlewareHandler } from "hono";
import { createPublicClient, getAddress, http, parseAbi } from "viem";
import { createNetworkChain, getNetworkConfig } from "./config.js";

export type ProofFreshness = "fresh" | "stale";

export interface SelfAgentIdentity {
  address: string;
  agentId: bigint;
  nullifier: bigint;
  freshness: ProofFreshness;
}

export interface SelfGateVariables {
  selfAgent: SelfAgentIdentity;
  reportId?: string;
}

export type SelfGateEnvironment = {
  Variables: SelfGateVariables;
};

export interface SelfVerifier {
  verify: SelfAgentVerifier["verify"];
  isSelfProvider(agentId: bigint): Promise<boolean>;
}

export interface SelfGateDecision {
  decision: "fresh" | "stale" | "denied" | "unavailable";
  address?: string;
  agentId?: bigint;
  nullifier?: bigint;
}

export interface SelfGateOptions {
  onVerifierError?: (error: unknown) => void;
  onDecision?: (decision: SelfGateDecision) => void | Promise<void>;
}

const staleProofError = "Agent's human proof has expired";
const zeroAddress = "0x0000000000000000000000000000000000000000";
const registryAbi = parseAbi([...REGISTRY_ABI]);

function isUsableStaleIdentity(result: VerificationResult): boolean {
  return (
    result.error === staleProofError &&
    result.agentId > 0n &&
    result.agentAddress.toLowerCase() !== zeroAddress &&
    result.nullifier > 0n
  );
}

function isVerifierRpcFailure(result: VerificationResult): boolean {
  return result.error?.includes("RPC error") ?? false;
}

export function createSelfAgentVerifier(): SelfVerifier {
  const config = getNetworkConfig();
  const sdkVerifier = new SelfAgentVerifier({
    network: config.selfNetwork,
    rpcUrl: config.rpcUrl,
    requireSelfProvider: true,
    maxAgentsPerHuman: Number.MAX_SAFE_INTEGER,
  });
  const client = createPublicClient({
    chain: createNetworkChain(config),
    transport: http(config.rpcUrl),
  });
  const registryAddress = getAddress(NETWORKS[config.selfNetwork].registryAddress);

  return {
    verify: (params) => sdkVerifier.verify(params),
    async isSelfProvider(agentId) {
      const [proofProvider, selfProvider] = await Promise.all([
        client.readContract({
          address: registryAddress,
          abi: registryAbi,
          functionName: "getProofProvider",
          args: [agentId],
        }),
        client.readContract({
          address: registryAddress,
          abi: registryAbi,
          functionName: "selfProofProvider",
        }),
      ]);
      return proofProvider.toLowerCase() === selfProvider.toLowerCase();
    },
  };
}

export function selfAgentGate(
  verifier: SelfVerifier,
  options: SelfGateOptions = {},
): MiddlewareHandler<SelfGateEnvironment> {
  const onVerifierError =
    options.onVerifierError ??
    ((error: unknown) => console.error("Self Agent ID verification failed.", error));
  const recordDecision = async (decision: SelfGateDecision): Promise<boolean> => {
    try {
      await options.onDecision?.(decision);
      return true;
    } catch (error) {
      onVerifierError(error);
      return false;
    }
  };

  return async (context, next) => {
    const signature = context.req.header("x-self-agent-signature");
    const timestamp = context.req.header("x-self-agent-timestamp");

    if (!signature || !timestamp) {
      if (!(await recordDecision({ decision: "denied" }))) {
        return context.json({ error: "Self Agent ID verification is temporarily unavailable." }, 503);
      }
      return context.json({ error: "A valid Self Agent ID signature is required." }, 403);
    }

    let result: VerificationResult;
    const keytype = context.req.header("x-self-agent-keytype");
    const agentKey = context.req.header("x-self-agent-key");
    try {
      result = await verifier.verify({
        signature,
        timestamp,
        method: context.req.method,
        url: context.req.url,
        body: await context.req.raw.clone().text(),
        ...(keytype ? { keytype } : {}),
        ...(agentKey ? { agentKey } : {}),
      });
    } catch (error) {
      onVerifierError(error);
      await recordDecision({ decision: "unavailable" });
      return context.json({ error: "Self Agent ID verification is temporarily unavailable." }, 503);
    }

    if (isVerifierRpcFailure(result)) {
      onVerifierError(new Error("Self Agent ID registry RPC lookup failed."));
      await recordDecision({ decision: "unavailable" });
      return context.json({ error: "Self Agent ID verification is temporarily unavailable." }, 503);
    }

    if (result.valid && (result.agentId <= 0n || result.nullifier <= 0n)) {
      onVerifierError(new Error("Self Agent ID verifier returned no agent ID or human nullifier."));
      await recordDecision({ decision: "unavailable" });
      return context.json({ error: "Self Agent ID verification is temporarily unavailable." }, 503);
    }

    let freshness: ProofFreshness | undefined;
    if (result.valid) {
      freshness = "fresh";
    } else if (isUsableStaleIdentity(result)) {
      try {
        if (await verifier.isSelfProvider(result.agentId)) freshness = "stale";
      } catch (error) {
        onVerifierError(error);
        await recordDecision({ decision: "unavailable" });
        return context.json(
          { error: "Self Agent ID verification is temporarily unavailable." },
          503,
        );
      }
    }

    if (!freshness) {
      if (!(await recordDecision({ decision: "denied" }))) {
        return context.json({ error: "Self Agent ID verification is temporarily unavailable." }, 503);
      }
      return context.json({ error: "Self Agent ID verification failed." }, 403);
    }

    if (
      !(await recordDecision({
        decision: freshness,
        address: result.agentAddress,
        agentId: result.agentId,
        nullifier: result.nullifier,
      }))
    ) {
      return context.json({ error: "Self Agent ID verification is temporarily unavailable." }, 503);
    }

    context.set("selfAgent", {
      address: result.agentAddress,
      agentId: result.agentId,
      nullifier: result.nullifier,
      freshness,
    });

    await next();
  };
}
