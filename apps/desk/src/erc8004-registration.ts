import {
  createPublicClient,
  decodeEventLog,
  getAddress,
  http,
  isHex,
  toEventSelector,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  addressFromPrivateKey,
  createNetworkChain,
  createTaggedWalletFromEnv,
  getNetworkConfig,
} from "@bountygate/gateway";

export const erc8004IdentityAbi = [
  {
    type: "function",
    name: "register",
    stateMutability: "nonpayable",
    inputs: [{ name: "agentURI", type: "string" }],
    outputs: [{ name: "agentId", type: "uint256" }],
  },
  {
    type: "event",
    name: "Registered",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "agentURI", type: "string", indexed: false },
      { name: "owner", type: "address", indexed: true },
    ],
  },
] as const;

export interface Erc8004EventLog {
  address: Address;
  data: Hex;
  topics: readonly Hex[];
}

const registeredTopic = toEventSelector("Registered(uint256,string,address)");

export function registeredAgentIdFromReceipt(
  logs: readonly Erc8004EventLog[],
  registryAddress: Address,
  expectedOwner: Address,
  expectedUri: string,
): bigint {
  const registry = getAddress(registryAddress);
  const owner = getAddress(expectedOwner);
  const matches: bigint[] = [];

  for (const log of logs) {
    const signature = log.topics[0];
    if (
      getAddress(log.address) !== registry ||
      signature === undefined ||
      signature.toLowerCase() !== registeredTopic.toLowerCase()
    ) {
      continue;
    }

    const topics: [Hex, ...Hex[]] = [signature, ...log.topics.slice(1)];
    const event = decodeEventLog({
      abi: erc8004IdentityAbi,
      eventName: "Registered",
      data: log.data,
      topics,
    });
    if (
      getAddress(event.args.owner) === owner &&
      event.args.agentURI === expectedUri
    ) {
      matches.push(event.args.agentId);
    }
  }

  if (matches.length !== 1) {
    throw new Error("Receipt must contain exactly one matching ERC-8004 Registered event.");
  }
  const [agentId] = matches;
  if (agentId === undefined) {
    throw new Error("The matching ERC-8004 Registered event has no agent ID.");
  }
  return agentId;
}

function parseArguments(argumentsList: string[]): boolean {
  if (argumentsList.some((argument) => argument !== "--send")) {
    throw new Error("Only the optional --send flag is supported.");
  }
  return argumentsList.includes("--send");
}

export async function registerDeskOnErc8004(
  argumentsList: string[],
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const shouldSend = parseArguments(argumentsList);
  if (environment.NETWORK !== "sepolia") {
    throw new Error("Keep NETWORK=sepolia; this script explicitly targets Celo Mainnet.");
  }

  const network = getNetworkConfig("mainnet");
  const keyName = "DESK_PRIVATE_KEY";
  const privateKey = environment[keyName]?.trim();
  if (!privateKey) throw new Error(`${keyName} is required.`);
  if (!isHex(privateKey) || privateKey.length !== 66) {
    throw new Error(`${keyName} must be a 32-byte hex private key.`);
  }
  const uri = environment.DESK_AGENT_URI?.trim();
  if (!uri) throw new Error("DESK_AGENT_URI is required.");
  if (!environment.ATTRIBUTION_TAG?.trim()) {
    throw new Error("ATTRIBUTION_TAG is required for tagged registration.");
  }

  let account: ReturnType<typeof privateKeyToAccount>;
  try {
    account = privateKeyToAccount(privateKey);
  } catch {
    throw new Error(`${keyName} is not a valid secp256k1 private key.`);
  }
  const configuredPayTo = environment.PAY_TO_ADDRESS?.trim();
  if (!configuredPayTo) throw new Error("PAY_TO_ADDRESS is required.");
  let payToAddress: Address;
  try {
    payToAddress = getAddress(configuredPayTo);
  } catch {
    throw new Error("PAY_TO_ADDRESS must be a valid EVM address.");
  }
  if (payToAddress !== addressFromPrivateKey(privateKey)) {
    throw new Error("PAY_TO_ADDRESS must match the DESK_PRIVATE_KEY address.");
  }

  const registryAddress = getAddress(network.erc8004.identityRegistry);
  const chain = createNetworkChain(network);
  const publicClient = createPublicClient({
    chain,
    transport: http(network.rpcUrl),
  });
  const estimatedGas = await publicClient.estimateContractGas({
    account: account.address,
    address: registryAddress,
    abi: erc8004IdentityAbi,
    functionName: "register",
    args: [uri],
  });

  console.log(`Network: ${network.chainName} (${network.chainId})`);
  console.log(`Contract: ${registryAddress}`);
  console.log("Function: register(string agentURI)");
  console.log(`Arguments: ${JSON.stringify([uri])}`);
  console.log(`Estimated gas: ${estimatedGas.toString()}`);
  if (!shouldSend) {
    console.log("Dry run only. Review the registration details, then rerun with --send.");
    return;
  }

  const wallet = createTaggedWalletFromEnv(keyName, network.name);
  const hash = await wallet.sendTagged({
    address: registryAddress,
    abi: erc8004IdentityAbi,
    functionName: "register",
    args: [uri],
    chain,
    account: null,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`ERC-8004 registration transaction ${hash} reverted.`);
  }
  const agentId = registeredAgentIdFromReceipt(
    receipt.logs,
    registryAddress,
    account.address,
    uri,
  );
  console.log(`Transaction: ${hash}`);
  console.log(`Explorer: ${network.explorerUrl}/tx/${hash}`);
  console.log(`Registered agent ID: ${agentId.toString()}`);
}
