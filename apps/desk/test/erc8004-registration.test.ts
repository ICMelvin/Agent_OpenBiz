import { describe, expect, it } from "vitest";
import {
  encodeAbiParameters,
  getAddress,
  toEventSelector,
} from "viem";
import {
  type Erc8004EventLog,
  registeredAgentIdFromReceipt,
} from "../src/erc8004-registration.js";

const registry = getAddress("0x8004A169FB4a3325136EB29fA0ceB6D2e539a432");
const owner = getAddress("0x0000000000000000000000000000000000000001");
const uri = "https://example.test/desk-agent.json";

function registrationLog(agentId: bigint, eventUri: string, eventOwner: `0x${string}`): Erc8004EventLog {
  return {
    address: registry,
    topics: [
      toEventSelector("Registered(uint256,string,address)"),
      encodeAbiParameters([{ type: "uint256" }], [agentId]),
      encodeAbiParameters([{ type: "address" }], [eventOwner]),
    ],
    data: encodeAbiParameters([{ type: "string" }], [eventUri]),
  };
}

describe("ERC-8004 registration receipt", () => {
  it("extracts the ID from the matching Registered event", () => {
    expect(
      registeredAgentIdFromReceipt(
        [registrationLog(234n, uri, owner)],
        registry,
        owner,
        uri,
      ),
    ).toBe(234n);
  });

  it("rejects a receipt without a matching owner and URI", () => {
    expect(() =>
      registeredAgentIdFromReceipt(
        [registrationLog(234n, uri, owner)],
        registry,
        getAddress("0x0000000000000000000000000000000000000002"),
        uri,
      ),
    ).toThrow("Receipt must contain exactly one matching ERC-8004 Registered event.");
  });
});
