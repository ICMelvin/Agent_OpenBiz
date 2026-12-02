import { generatePrivateKey } from "viem/accounts";
import { addressFromPrivateKey } from "@bountygate/gateway";

export function generateDeskWalletCredentials(): {
  privateKey: `0x${string}`;
  address: `0x${string}`;
} {
  const privateKey = generatePrivateKey();
  return { privateKey, address: addressFromPrivateKey(privateKey) };
}
