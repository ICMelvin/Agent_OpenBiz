import { describe, expect, it, vi } from "vitest";
import { runSepoliaDevPayout } from "../scripts/dev-payout-sepolia.js";

describe("Sepolia dev-only payout guard", () => {
  it("refuses to run on any network except explicitly selected Sepolia", async () => {
    const walletFactory = vi.fn(() => {
      throw new Error("Wallet factory must not run.");
    });

    await expect(runSepoliaDevPayout(
      { NETWORK: "mainnet" },
      walletFactory,
    )).rejects.toThrow("NETWORK is not set to sepolia");
    expect(walletFactory).not.toHaveBeenCalled();
  });

  it("requires an attribution tag before constructing the wallet", async () => {
    const walletFactory = vi.fn(() => {
      throw new Error("Wallet factory must not run.");
    });

    await expect(runSepoliaDevPayout(
      { NETWORK: "sepolia", ATTRIBUTION_TAG: "" },
      walletFactory,
    )).rejects.toThrow("ATTRIBUTION_TAG is empty or not set");
    expect(walletFactory).not.toHaveBeenCalled();
  });
});
