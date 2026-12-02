import { describe, expect, it } from "vitest";
import { getHunterCredentials, getSecondDemoAgentKey } from "../src/config.js";

const testKey = `0x${"1".repeat(64)}`;
const mainnetKey = `0x${"2".repeat(64)}`;

describe("hunter credentials", () => {
  it("uses the Sepolia key when NETWORK selects Sepolia", () => {
    const credentials = getHunterCredentials({
      NETWORK: "sepolia",
      HUNTER_TESTNET_PRIVATE_KEY: testKey,
      HUNTER_AGENT_PRIVATE_KEY: mainnetKey,
    });

    expect(credentials.network.name).toBe("sepolia");
    expect(credentials.privateKey).toBe(testKey);
    expect(credentials.keyVariable).toBe("HUNTER_TESTNET_PRIVATE_KEY");
  });

  it("uses the mainnet key only when NETWORK selects mainnet", () => {
    const credentials = getHunterCredentials({
      NETWORK: "mainnet",
      HUNTER_TESTNET_PRIVATE_KEY: testKey,
      HUNTER_AGENT_PRIVATE_KEY: mainnetKey,
    });

    expect(credentials.network.name).toBe("mainnet");
    expect(credentials.privateKey).toBe(mainnetKey);
    expect(credentials.keyVariable).toBe("HUNTER_AGENT_PRIVATE_KEY");
  });

  it("names the missing variable without exposing its value", () => {
    expect(() => getHunterCredentials({ NETWORK: "sepolia" })).toThrow(
      "HUNTER_TESTNET_PRIVATE_KEY is required for NETWORK=sepolia.",
    );
    expect(() => getHunterCredentials({ NETWORK: "mainnet" })).toThrow(
      "HUNTER_AGENT_PRIVATE_KEY is required for NETWORK=mainnet.",
    );
  });

  it("uses a configured sibling identity on mainnet and creates a test key on Sepolia", () => {
    expect(
      getSecondDemoAgentKey("mainnet", {
        HUNTER_AGENT_2_PRIVATE_KEY: mainnetKey,
      }),
    ).toBe(mainnetKey);
    expect(getSecondDemoAgentKey("sepolia")).toMatch(/^0x[a-f0-9]{64}$/i);
  });

  it("requires the slot 2 key for the mainnet second-agent scenario", () => {
    expect(() => getSecondDemoAgentKey("mainnet", {})).toThrow(
      "HUNTER_AGENT_2_PRIVATE_KEY is required for the mainnet second-agent scenario.",
    );
    expect(() =>
      getSecondDemoAgentKey("mainnet", {
        DEMO_SECOND_AGENT_PRIVATE_KEY: mainnetKey,
      }),
    ).toThrow("HUNTER_AGENT_2_PRIVATE_KEY is required for the mainnet second-agent scenario.");
  });
});
