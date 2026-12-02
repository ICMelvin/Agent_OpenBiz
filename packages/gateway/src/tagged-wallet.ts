import { withAttribution, verifyTx, type DecodedSuffix } from "@celo/attribution-tags";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  isHex,
  type Abi,
  type ContractFunctionName,
  type Hash,
  type SendTransactionParameters,
  type WriteContractParameters,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createNetworkChain,
  getNetworkConfig,
  type NetworkName,
} from "./config.js";

function requiredTag(): string {
  const tag = process.env.ATTRIBUTION_TAG?.trim();
  if (!tag) throw new Error("ATTRIBUTION_TAG is required in .env.");
  return tag;
}

export class TaggedTransactionError extends Error {
  constructor(
    readonly hash: Hash,
    message: string,
  ) {
    super(`Tagged transaction ${hash} verification failed: ${message}`);
    this.name = "TaggedTransactionError";
  }
}

export class TaggedWallet {
  private readonly tag: string;
  private readonly account: ReturnType<typeof privateKeyToAccount>;
  private readonly publicClient: ReturnType<typeof createPublicClient>;
  private readonly walletClient: ReturnType<typeof createWalletClient>;

  private constructor(
    privateKey: `0x${string}`,
    tag: string,
    networkName?: NetworkName,
  ) {
    const config = getNetworkConfig(networkName);
    const chain = createNetworkChain(config);
    const account = privateKeyToAccount(privateKey);

    this.account = account;
    this.tag = tag;
    this.publicClient = createPublicClient({
      chain,
      transport: http(config.rpcUrl),
    });
    this.walletClient = createWalletClient({
      account,
      chain,
      transport: http(config.rpcUrl),
    }).extend(withAttribution(tag));
  }

  static fromEnv(
    keyName = "DESK_PRIVATE_KEY",
    networkName?: NetworkName,
  ): TaggedWallet {
    const privateKey = process.env[keyName];
    if (!privateKey || !isHex(privateKey) || privateKey.length !== 66) {
      throw new Error(`${keyName} must contain a valid 32-byte private key in .env.`);
    }
    return new TaggedWallet(privateKey, requiredTag(), networkName);
  }

  async sendTagged<TAbi extends Abi, TFunctionName extends ContractFunctionName<TAbi>>(
    request: WriteContractParameters<TAbi, TFunctionName>,
  ): Promise<Hash>;
  async sendTagged(request: SendTransactionParameters): Promise<Hash>;
  async sendTagged(
    request: WriteContractParameters | SendTransactionParameters,
  ): Promise<Hash> {
    const hash =
      "functionName" in request
        ? await this.walletClient.writeContract({
            ...request,
            account: request.account ?? this.account,
          })
        : await this.walletClient.sendTransaction(request);
    await this.waitForTransactionReceipt(hash);
    try {
      await this.verifyTx(hash);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Attribution verification failed.";
      throw new TaggedTransactionError(hash, message);
    }
    return hash;
  }

  async verifyTx(hash: Hash): Promise<DecodedSuffix> {
    const attribution = await verifyTx({ client: this.publicClient, hash });
    if (!attribution || !attribution.codes.includes(this.tag)) {
      throw new Error(`Attribution tag verification failed for transaction ${hash}.`);
    }
    return attribution;
  }

  async waitForTransactionReceipt(hash: Hash) {
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`Tagged transaction ${hash} reverted.`);
    }
    return receipt;
  }
}

export function createTaggedWalletFromEnv(
  keyName = "DESK_PRIVATE_KEY",
  networkName?: NetworkName,
): TaggedWallet {
  return TaggedWallet.fromEnv(keyName, networkName);
}

export function addressFromPrivateKey(privateKey: `0x${string}`): `0x${string}` {
  return getAddress(privateKeyToAccount(privateKey).address);
}
