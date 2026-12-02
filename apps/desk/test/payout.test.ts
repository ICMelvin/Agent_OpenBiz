import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteLedger, type NewReportRecord } from "../src/database.js";
import { createPayoutProcessor, type PayoutWallet } from "../src/payout.js";
import { getPayoutConfig, type PayoutConfig } from "../src/payout-config.js";
import { normalizedReportHash, ReportSchema } from "../src/triage.js";

const verifiedAddress = "0x0000000000000000000000000000000000000002";
const maliciousBodyAddress = "0x0000000000000000000000000000000000000003";
const txHash = `0x${"a".repeat(64)}` as const;
const config: PayoutConfig = {
  amounts: { low: 100_000n, medium: 250_000n, high: 500_000n },
  nullifierLifetimeCap: 1_000_000n,
  globalBudgetCap: 10_000_000n,
};

const ledgers: SqliteLedger[] = [];

function createLedger(): SqliteLedger {
  const ledger = new SqliteLedger(":memory:");
  ledgers.push(ledger);
  return ledger;
}

function addReport(
  ledger: SqliteLedger,
  id: string,
  overrides: Partial<NewReportRecord> = {},
): void {
  ledger.createReport({
    id,
    normalizedHash: id,
    targetId: "vault-demo",
    contractAddress: verifiedAddress,
    category: "access_control",
    title: "Unauthorized withdrawal",
    description: "An unprivileged caller can withdraw funds.",
    proofOfConcept: null,
    pocTest: null,
    pocResult: "passed",
    agentAddress: verifiedAddress,
    agentId: "123",
    nullifier: "7",
    freshness: "fresh",
    createdAt: new Date(0).toISOString(),
    ...overrides,
  });
}

function walletMock(overrides: Partial<PayoutWallet> = {}): PayoutWallet {
  return {
    sendTagged: vi.fn(async () => txHash),
    verifyTx: vi.fn(async () => ({ codes: ["test-attribution"] })),
    waitForTransactionReceipt: vi.fn(async () => ({ status: "success" as const })),
    ...overrides,
  };
}

afterEach(() => {
  while (ledgers.length > 0) ledgers.pop()?.close();
  vi.restoreAllMocks();
});

describe("tagged USDC payouts", () => {
  it("uses the documented default USDC rewards and caps", () => {
    expect(getPayoutConfig({})).toEqual(config);
  });

  it("requires explicit mainnet caps and rejects payout defaults above the hard maximum", () => {
    expect(() => getPayoutConfig({ NETWORK: "mainnet" }, "mainnet")).toThrow(
      "MAINNET_MAX_PAYOUT_USDC is required when NETWORK=mainnet.",
    );
    expect(() =>
      getPayoutConfig(
        {
          NETWORK: "mainnet",
          MAINNET_MAX_PAYOUT_USDC: "0.25",
          MAINNET_TOTAL_BUDGET_USDC: "2.00",
        },
        "mainnet",
      ),
    ).toThrow("PAYOUT_HIGH_USDC exceeds MAINNET_MAX_PAYOUT_USDC.");
    expect(() =>
      getPayoutConfig(
        {
          NETWORK: "mainnet",
          MAINNET_MAX_PAYOUT_USDC: "0.50",
        },
        "mainnet",
      ),
    ).toThrow("MAINNET_TOTAL_BUDGET_USDC is required when NETWORK=mainnet.");
  });

  it("clamps the global budget to the required mainnet total budget", () => {
    expect(
      getPayoutConfig(
        {
          NETWORK: "mainnet",
          MAINNET_MAX_PAYOUT_USDC: "0.50",
          MAINNET_TOTAL_BUDGET_USDC: "2.00",
          PAYOUT_GLOBAL_BUDGET_CAP_USDC: "10.00",
        },
        "mainnet",
      ),
    ).toMatchObject({
      maximumPerPayout: 500_000n,
      mainnetTotalBudget: 2_000_000n,
      globalBudgetCap: 2_000_000n,
    });
  });

  it("pays the Self-verified address and persists the tag verification result", async () => {
    const ledger = createLedger();
    addReport(ledger, "report-paid");
    const wallet = walletMock();
    const payout = createPayoutProcessor(ledger, {
      tag: "test-attribution",
      walletFactory: () => wallet,
      config,
      network: "sepolia",
    });

    await expect(payout("report-paid", "medium")).resolves.toMatchObject({
      status: "paid",
      amount: "0.25",
      recipient: verifiedAddress,
      severity: "medium",
      txHash,
      tagVerified: true,
    });
    expect(wallet.sendTagged).toHaveBeenCalledWith(expect.objectContaining({
      args: [verifiedAddress, 250_000n],
    }));
    expect(ledger.getPayout("report-paid")).toMatchObject({
      status: "paid",
      recipient: verifiedAddress,
      tagVerified: true,
      tagResult: JSON.stringify({ verified: true, codes: ["test-attribution"] }),
    });
    ledger.setReportPayment("report-paid", txHash);
    expect(ledger.getReport("report-paid")?.status).toBe("paid_out");
    expect(ledger.stats()).toMatchObject({ payouts: 1, totalPaid: "250000" });
  });

  it("ignores a report-body payout address and uses the verified agent address", async () => {
    const submitted = ReportSchema.parse({
      targetId: "vault-demo",
      contractAddress: verifiedAddress,
      category: "access_control",
      title: "Unauthorized withdrawal",
      description: "An unprivileged caller can withdraw funds.",
      payoutAddress: maliciousBodyAddress,
    });
    expect(submitted.payoutAddress).toBe(maliciousBodyAddress);
    expect(normalizedReportHash(submitted)).toBe(
      normalizedReportHash(ReportSchema.parse({
        targetId: "vault-demo",
        contractAddress: verifiedAddress,
        category: "access_control",
        title: "Unauthorized withdrawal",
        description: "An unprivileged caller can withdraw funds.",
      })),
    );

    const ledger = createLedger();
    addReport(ledger, "report-address", { agentAddress: verifiedAddress });
    const wallet = walletMock();
    const payout = createPayoutProcessor(ledger, {
      tag: "test-attribution",
      walletFactory: () => wallet,
      config,
      network: "sepolia",
    });
    await payout("report-address", "low");

    expect(wallet.sendTagged).toHaveBeenCalledWith(expect.objectContaining({
      args: [verifiedAddress, 100_000n],
    }));
    expect(ledger.getPayout("report-address")?.recipient).not.toBe(maliciousBodyAddress);
  });

  it("blocks a payout above the per-nullifier lifetime cap", async () => {
    const ledger = createLedger();
    addReport(ledger, "report-first");
    addReport(ledger, "report-second");
    const wallet = walletMock();
    const payout = createPayoutProcessor(ledger, {
      tag: "test-attribution",
      walletFactory: () => wallet,
      config: { ...config, nullifierLifetimeCap: 100_000n },
      network: "sepolia",
    });

    await payout("report-first", "low");
    await expect(payout("report-second", "low")).resolves.toMatchObject({
      status: "blocked",
      reason: "nullifier_lifetime_cap",
    });
    expect(ledger.getPayout("report-second")?.reason).toBe("nullifier_lifetime_cap");
    expect(wallet.sendTagged).toHaveBeenCalledTimes(1);
  });

  it("blocks a payout above the global budget cap", async () => {
    const ledger = createLedger();
    addReport(ledger, "report-first");
    addReport(ledger, "report-other-human", { nullifier: "8" });
    const payout = createPayoutProcessor(ledger, {
      tag: "test-attribution",
      walletFactory: () => walletMock(),
      config: { ...config, globalBudgetCap: 100_000n },
      network: "sepolia",
    });

    await payout("report-first", "low");
    await expect(payout("report-other-human", "low")).resolves.toMatchObject({
      status: "blocked",
      reason: "global_budget_cap",
    });
  });

  it("does not pay without a passing PoC", async () => {
    const ledger = createLedger();
    addReport(ledger, "report-failed-poc", { pocResult: "failed" });
    const wallet = walletMock();
    const payout = createPayoutProcessor(ledger, {
      tag: "test-attribution",
      walletFactory: () => wallet,
      config,
      network: "sepolia",
    });

    await expect(payout("report-failed-poc", "low")).resolves.toMatchObject({
      status: "blocked",
      reason: "poc_not_passed",
    });
    expect(wallet.sendTagged).not.toHaveBeenCalled();
  });

  it.each([
    { tag: "", network: "sepolia", reason: "attribution_tag_missing" },
    { tag: "test-attribution", network: "mainnet", reason: "mainnet_payout_caps_missing" },
  ])("blocks unsafe payout configuration ($reason)", async ({ tag, network, reason }) => {
    const ledger = createLedger();
    addReport(ledger, `report-${reason}`);
    const wallet = walletMock();
    const payout = createPayoutProcessor(ledger, {
      tag,
      walletFactory: () => wallet,
      config,
      network,
    });

    await expect(payout(`report-${reason}`, "low")).resolves.toMatchObject({
      status: "blocked",
      reason,
    });
    expect(wallet.sendTagged).not.toHaveBeenCalled();
  });

  it("uses mainnet token and chain when explicit safety caps allow payout", async () => {
    const ledger = createLedger();
    addReport(ledger, "report-mainnet-cap");
    const wallet = walletMock();
    const payout = createPayoutProcessor(ledger, {
      tag: "test-attribution",
      walletFactory: () => wallet,
      config: {
        ...config,
        maximumPerPayout: 500_000n,
        mainnetTotalBudget: 2_000_000n,
      },
      network: "mainnet",
    });

    await expect(payout("report-mainnet-cap", "high")).resolves.toMatchObject({
      status: "paid",
      amount: "0.5",
    });
    expect(wallet.sendTagged).toHaveBeenCalledWith(
      expect.objectContaining({
        address: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
        chain: expect.objectContaining({ id: 42220 }),
      }),
    );
  });

  it("blocks any payout that exceeds an injected mainnet hard maximum", async () => {
    const ledger = createLedger();
    addReport(ledger, "report-over-hard-maximum");
    const wallet = walletMock();
    const payout = createPayoutProcessor(ledger, {
      tag: "test-attribution",
      walletFactory: () => wallet,
      config: {
        ...config,
        maximumPerPayout: 250_000n,
        mainnetTotalBudget: 2_000_000n,
      },
      network: "mainnet",
    });

    await expect(payout("report-over-hard-maximum", "high")).resolves.toMatchObject({
      status: "blocked",
      reason: "mainnet_maximum_per_payout_exceeded",
    });
    expect(wallet.sendTagged).not.toHaveBeenCalled();
  });

  it("does not retry a report and preserves failed transaction state", async () => {
    const ledger = createLedger();
    addReport(ledger, "report-failed-tx");
    const wallet = walletMock({
      sendTagged: vi.fn(async () => {
        throw new Error("simulated transaction failure");
      }),
    });
    const payout = createPayoutProcessor(ledger, {
      tag: "test-attribution",
      walletFactory: () => wallet,
      config,
      network: "sepolia",
    });

    await expect(payout("report-failed-tx", "low")).resolves.toMatchObject({
      status: "failed",
      reason: "simulated transaction failure",
    });
    await expect(payout("report-failed-tx", "low")).resolves.toMatchObject({
      status: "duplicate",
    });
    expect(ledger.getPayout("report-failed-tx")).toMatchObject({
      status: "failed",
      reason: "simulated transaction failure",
    });
    expect(ledger.stats()).toMatchObject({ payouts: 0, totalPaid: "0" });
    expect(wallet.sendTagged).toHaveBeenCalledTimes(1);
    expect(ledger.getReport("report-failed-tx")).toBeDefined();
  });

  it("records a reverted transaction with its hash and prevents a retry", async () => {
    const ledger = createLedger();
    addReport(ledger, "report-reverted-tx");
    const wallet = walletMock({
      waitForTransactionReceipt: vi.fn(async () => ({ status: "reverted" as const })),
    });
    const payout = createPayoutProcessor(ledger, {
      tag: "test-attribution",
      walletFactory: () => wallet,
      config,
      network: "sepolia",
    });

    await expect(payout("report-reverted-tx", "low")).resolves.toMatchObject({
      status: "failed",
      reason: `Tagged transaction ${txHash} reverted.`,
      txHash,
      tagVerified: true,
    });
    expect(ledger.getPayout("report-reverted-tx")).toMatchObject({
      status: "failed",
      txHash,
      reason: `Tagged transaction ${txHash} reverted.`,
      tagVerified: true,
      tagResult: JSON.stringify({ verified: true, codes: ["test-attribution"] }),
    });
    expect(wallet.sendTagged).toHaveBeenCalledTimes(1);
  });
});
