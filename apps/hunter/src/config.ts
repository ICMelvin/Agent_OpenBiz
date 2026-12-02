import { getNetworkConfig, type GatewayNetworkConfig } from "@bountygate/gateway";
import { isHex, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

export interface HunterCredentials {
  network: GatewayNetworkConfig;
  privateKey: Hex;
  keyVariable: "HUNTER_AGENT_PRIVATE_KEY" | "HUNTER_TESTNET_PRIVATE_KEY";
}

export function generateDemoAgentKey(): Hex {
  return generatePrivateKey();
}

export function getSecondDemoAgentKey(
  network: "mainnet" | "sepolia",
  environment: Record<string, string | undefined> = process.env,
): Hex {
  if (network === "sepolia") return generateDemoAgentKey();
  const candidate = environment.DEMO_SECOND_AGENT_PRIVATE_KEY?.trim();
  if (!candidate) {
    throw new Error("DEMO_SECOND_AGENT_PRIVATE_KEY is required for the mainnet second-agent scenario.");
  }
  if (!isHex(candidate) || candidate.length !== 66) {
    throw new Error("DEMO_SECOND_AGENT_PRIVATE_KEY must be a 32-byte hex private key.");
  }
  return candidate;
}

export function getHunterCredentials(
  environment: Record<string, string | undefined> = process.env,
): HunterCredentials {
  const selectedNetwork = environment.NETWORK?.trim() || "sepolia";
  if (selectedNetwork !== "mainnet" && selectedNetwork !== "sepolia") {
    throw new Error("NETWORK must be either mainnet or sepolia.");
  }
  const keyVariable =
    selectedNetwork === "mainnet"
      ? "HUNTER_AGENT_PRIVATE_KEY"
      : "HUNTER_TESTNET_PRIVATE_KEY";
  const privateKey = environment[keyVariable]?.trim();
  if (!privateKey) {
    throw new Error(`${keyVariable} is required for NETWORK=${selectedNetwork}.`);
  }
  if (!isHex(privateKey) || privateKey.length !== 66) {
    throw new Error(`${keyVariable} must be a 32-byte hex private key.`);
  }

  return {
    network: getNetworkConfig(selectedNetwork),
    privateKey,
    keyVariable,
  };
}
