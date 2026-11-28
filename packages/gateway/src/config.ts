import { defineChain, type Chain } from "viem";

export type NetworkName = "sepolia" | "mainnet";

export interface GatewayNetworkConfig {
  name: NetworkName;
  chainId: number;
  rpcUrl: string;
  explorerUrl: string;
  facilitatorUrl: string;
  x402Network: `eip155:${number}`;
  paymentToken: {
    address: `0x${string}`;
    decimals: 6;
    name: "USDC";
    version: "2";
  };
  selfNetwork: "testnet" | "mainnet";
  erc8004: {
    identityRegistry: `0x${string}`;
    reputationRegistry: `0x${string}`;
  };
  chainName: string;
}

const networks = {
  sepolia: {
    name: "sepolia",
    chainId: 11142220,
    rpcUrl: "https://forno.celo-sepolia.celo-testnet.org",
    explorerUrl: "https://celo-sepolia.blockscout.com",
    facilitatorUrl: "https://api.x402.sepolia.celo.org",
    x402Network: "eip155:11142220",
    paymentToken: {
      address: "0x01C5C0122039549AD1493B8220cABEdD739BC44E",
      decimals: 6,
      name: "USDC",
      version: "2",
    },
    selfNetwork: "testnet",
    erc8004: {
      identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
      reputationRegistry: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
    },
    chainName: "Celo Sepolia",
  },
  mainnet: {
    name: "mainnet",
    chainId: 42220,
    rpcUrl: "https://forno.celo.org",
    explorerUrl: "https://celoscan.io",
    facilitatorUrl: "https://api.x402.celo.org",
    x402Network: "eip155:42220",
    paymentToken: {
      address: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
      decimals: 6,
      name: "USDC",
      version: "2",
    },
    selfNetwork: "mainnet",
    erc8004: {
      identityRegistry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
      reputationRegistry: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
    },
    chainName: "Celo",
  },
} as const satisfies Record<NetworkName, GatewayNetworkConfig>;

export function getNetworkConfig(
  networkName: string | undefined = process.env.NETWORK,
): GatewayNetworkConfig {
  const selected = networkName?.trim() || "sepolia";
  if (selected !== "sepolia" && selected !== "mainnet") {
    throw new Error("NETWORK must be either sepolia or mainnet.");
  }
  return networks[selected];
}

export const networkConfig = getNetworkConfig();

export function createNetworkChain(config = networkConfig): Chain {
  return defineChain({
    id: config.chainId,
    name: config.chainName,
    nativeCurrency: { name: "CELO", symbol: "CELO", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
    blockExplorers: { default: { name: "Blockscout", url: config.explorerUrl } },
  });
}
