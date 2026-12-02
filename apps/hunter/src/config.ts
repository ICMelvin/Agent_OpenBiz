import { getNetworkConfig, type GatewayNetworkConfig } from "@bountygate/gateway";
import { isHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export interface HunterCredentials {
  network: GatewayNetworkConfig;
  privateKey: Hex;
  keyVariable: "HUNTER_AGENT_PRIVATE_KEY" | "HUNTER_TESTNET_PRIVATE_KEY";
}

export function generateDemoAgentKey(): Hex {
  return generatePrivateKey();
}

export function hunterAddressFromPrivateKey(privateKey: Hex): string {
  return privateKeyToAccount(privateKey).address;
}

export function getSecondDemoAgentKey(
  network: "mainnet" | "sepolia",
  environment: Record<string, string | undefined> = process.env,
): Hex {
  if (network === "sepolia") return generateDemoAgentKey();
  const candidate = environment.HUNTER_AGENT_2_PRIVATE_KEY?.trim();
  if (!candidate) {
    throw new Error("HUNTER_AGENT_2_PRIVATE_KEY is required for the mainnet second-agent scenario.");
  }
  if (!isHex(candidate) || candidate.length !== 66) {
    throw new Error("HUNTER_AGENT_2_PRIVATE_KEY must be a 32-byte hex private key.");
  }
  try {
    privateKeyToAccount(candidate);
  } catch {
    throw new Error("HUNTER_AGENT_2_PRIVATE_KEY is not a valid secp256k1 private key.");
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
  try {
    privateKeyToAccount(privateKey);
  } catch {
    throw new Error(`${keyVariable} is not a valid secp256k1 private key.`);
  }

  return {
    network: getNetworkConfig(selectedNetwork),
    privateKey,
    keyVariable,
  };
}
