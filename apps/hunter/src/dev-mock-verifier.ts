import type { VerificationResult } from "@selfxyz/agent-sdk";
import type { SelfVerifier } from "@bountygate/gateway";

export interface DemoIdentity {
  address: string;
  agentKey: string;
  agentId: bigint;
  nullifier: bigint;
  agentCount: bigint;
}

interface SignedRequestRecord {
  method: string;
  url: string;
  body: string;
  identity: DemoIdentity;
}

function rejectedResult(): VerificationResult {
  return {
    valid: false,
    agentAddress: "0x0000000000000000000000000000000000000000",
    agentKey: `0x${"0".repeat(64)}`,
    agentId: 0n,
    agentCount: 0n,
    nullifier: 0n,
    error: "No dev-only mock identity was registered for this signature.",
  };
}

export class SepoliaDemoVerifier {
  private readonly signedRequests = new Map<string, SignedRequestRecord>();

  constructor(network: string) {
    if (network !== "sepolia") {
      throw new Error("The dev-only mock Self verifier is forbidden when NETWORK=mainnet.");
    }
  }

  record(signature: string, request: Omit<SignedRequestRecord, "identity">, identity: DemoIdentity): void {
    this.signedRequests.set(signature, { ...request, identity });
  }

  readonly verifier: SelfVerifier = {
    verify: async (request) => {
      const record = this.signedRequests.get(request.signature);
      if (
        !record ||
        record.method !== request.method ||
        record.url !== request.url ||
        record.body !== request.body
      ) {
        return rejectedResult();
      }

      const result = {
        valid: true,
        agentAddress: record.identity.address,
        agentKey: record.identity.agentKey,
        agentId: record.identity.agentId,
        agentCount: record.identity.agentCount,
        nullifier: record.identity.nullifier,
      } satisfies VerificationResult;
      return result;
    },
    isSelfProvider: async () => true,
  };
}
