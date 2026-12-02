import { afterEach, describe, expect, it, vi } from "vitest";
import { createWalletClient } from "viem";

const mocks = vi.hoisted(() => ({
  events: [] as string[],
  send: vi.fn(),
  waitForReceipt: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("@celo/attribution-tags", () => ({
  withAttribution: vi.fn(() => ({})),
  verifyTx: (...args: unknown[]) => mocks.verify(...args),
}));

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: vi.fn(() => ({
      waitForTransactionReceipt: mocks.waitForReceipt,
    })),
    createWalletClient: vi.fn(() => ({
      extend: vi.fn(() => ({
        sendTransaction: mocks.send,
        writeContract: mocks.send,
      })),
    })),
  };
});

import { TaggedWallet } from "../src/tagged-wallet.js";

describe("TaggedWallet", () => {
  const environmentKeys = ["NETWORK", "ATTRIBUTION_TAG", "TEST_DESK_PRIVATE_KEY"] as const;
  const originalEnvironment = new Map(
    environmentKeys.map((key) => [key, process.env[key]]),
  );

  afterEach(() => {
    for (const key of environmentKeys) {
      const originalValue = originalEnvironment.get(key);
      if (originalValue === undefined) delete process.env[key];
      else process.env[key] = originalValue;
    }
    mocks.events.length = 0;
    vi.clearAllMocks();
  });

  it("waits for a successful receipt before checking the attribution tag", async () => {
    const txHash = `0x${"a".repeat(64)}`;
    process.env.NETWORK = "sepolia";
    process.env.ATTRIBUTION_TAG = "test-tag";
    process.env.TEST_DESK_PRIVATE_KEY = `0x${"1".repeat(64)}`;
    mocks.send.mockImplementation(async () => {
      mocks.events.push("send");
      return txHash;
    });
    mocks.waitForReceipt.mockImplementation(async () => {
      mocks.events.push("receipt");
      return { status: "success" };
    });
    mocks.verify.mockImplementation(async () => {
      mocks.events.push("verify");
      return { codes: ["test-tag"] };
    });

    const wallet = TaggedWallet.fromEnv("TEST_DESK_PRIVATE_KEY");
    await wallet.sendTagged({
      account: "0x0000000000000000000000000000000000000002",
      chain: null,
      to: "0x0000000000000000000000000000000000000001",
      value: 1n,
    });

    expect(mocks.events).toEqual(["send", "receipt", "verify"]);
  });

  it("can explicitly target mainnet while NETWORK remains Sepolia", () => {
    process.env.NETWORK = "sepolia";
    process.env.ATTRIBUTION_TAG = "test-tag";
    process.env.TEST_DESK_PRIVATE_KEY = `0x${"1".repeat(64)}`;

    TaggedWallet.fromEnv("TEST_DESK_PRIVATE_KEY", "mainnet");

    expect(createWalletClient).toHaveBeenCalledWith(
      expect.objectContaining({
        chain: expect.objectContaining({ id: 42220 }),
      }),
    );
  });
});
