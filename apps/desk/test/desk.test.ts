import { afterEach, describe, expect, it } from "vitest";
import { createDeskApp } from "../src/app.js";
import { SqliteLedger, type NewReportRecord } from "../src/database.js";
import { routeReport } from "../src/manager.js";
import { normalizedReportHash, ReportSchema } from "../src/triage.js";

const report = {
  targetId: "vault-demo",
  contractAddress: "0x0000000000000000000000000000000000000001",
  category: "access_control" as const,
  title: "Unauthorized withdrawal",
  description: "A caller can withdraw funds without the required authorization.",
};

const ledgers: SqliteLedger[] = [];
const startupEnvironmentKeys = [
  "NETWORK",
  "DEMO_MOCK_SELF",
  "MAINNET_MAX_PAYOUT_USDC",
  "MAINNET_TOTAL_BUDGET_USDC",
  "PAYOUT_NULLIFIER_LIFETIME_CAP_USDC",
  "PAYOUT_GLOBAL_BUDGET_CAP_USDC",
] as const;

function createLedger(): SqliteLedger {
  const ledger = new SqliteLedger(":memory:");
  ledgers.push(ledger);
  return ledger;
}

function withEnvironment(values: Record<string, string | undefined>, action: () => void): void {
  const original = new Map(startupEnvironmentKeys.map((key) => [key, process.env[key]]));
  try {
    for (const key of startupEnvironmentKeys) {
      const value = values[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    action();
  } finally {
    for (const key of startupEnvironmentKeys) {
      const value = original.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const safeMainnetCaps = {
  MAINNET_MAX_PAYOUT_USDC: "1",
  MAINNET_TOTAL_BUDGET_USDC: "20",
  PAYOUT_NULLIFIER_LIFETIME_CAP_USDC: "2",
  PAYOUT_GLOBAL_BUDGET_CAP_USDC: "20",
};

afterEach(() => {
  while (ledgers.length > 0) ledgers.pop()?.close();
});

describe("desk report triage", () => {
  it("rejects malformed report fields", () => {
    expect(ReportSchema.safeParse({ ...report, contractAddress: "not-an-address" }).success)
      .toBe(false);
    expect(ReportSchema.safeParse({ ...report, description: "" }).success).toBe(false);
  });

  it("preserves exact PoC source bytes for the pinned sandbox hash check", () => {
    const source = "contract SubmittedPoC {}\n";
    const parsed = ReportSchema.parse({ ...report, pocTest: source });

    expect(parsed.pocTest).toBe(source);
  });

  it("normalizes whitespace and case before deduplicating reports", () => {
    const first = ReportSchema.parse(report);
    const second = ReportSchema.parse({
      ...report,
      targetId: " VAULT-DEMO ",
      title: "  UNAUTHORIZED   WITHDRAWAL ",
      description: "A caller can withdraw funds without the required authorization. ",
      contractAddress: report.contractAddress.toUpperCase().replace("0X", "0x"),
    });

    expect(normalizedReportHash(first)).toBe(normalizedReportHash(second));
  });

  it("records report decisions and deduplicates normalized hashes in SQLite", () => {
    const ledger = createLedger();
    const normalizedHash = normalizedReportHash(ReportSchema.parse(report));
    const record: NewReportRecord = {
      id: "00000000-0000-4000-8000-000000000001",
      normalizedHash,
      targetId: report.targetId,
      contractAddress: report.contractAddress,
      category: report.category,
      title: report.title,
      description: report.description,
      proofOfConcept: null,
      pocTest: null,
      pocResult: null,
      agentAddress: "0x0000000000000000000000000000000000000002",
      agentId: "234",
      nullifier: "7",
      freshness: "fresh" as const,
      createdAt: new Date(0).toISOString(),
    };

    expect(ledger.createReport(record)).toEqual({
      created: true,
      reportId: record.id,
    });
    expect(ledger.createReport({ ...record, id: "00000000-0000-4000-8000-000000000002" }))
      .toEqual({ created: false, reportId: record.id });
    ledger.recordEvent({
      reportId: record.id,
      stage: "triage",
      decision: "accepted",
    });
    ledger.setReportPocResult(record.id, "passed");

    expect(ledger.getReport(record.id)?.status).toBe("queued");
    expect(ledger.getReport(record.id)?.pocResult).toBe("passed");
    expect(ledger.stats()).toMatchObject({ verifiedAgentsSeen: 1, reports: 1, payouts: 0 });
  });

  it("counts verified agents even when they have no accepted report", () => {
    const ledger = createLedger();
    ledger.recordEvent({
      stage: "self_verification",
      decision: "fresh",
      details: { agentAddress: "0x0000000000000000000000000000000000000003" },
    });
    ledger.recordEvent({
      stage: "self_verification",
      decision: "stale",
      details: { agentAddress: "0x0000000000000000000000000000000000000003" },
    });
    ledger.recordEvent({
      stage: "self_verification",
      decision: "fresh",
      details: { agentAddress: "0x0000000000000000000000000000000000000004" },
    });

    expect(ledger.stats().verifiedAgentsSeen).toBe(2);
  });

  it("shares persisted quota by human nullifier", async () => {
    const ledger = createLedger();
    const reservation = {
      nullifier: "shared-human",
      limit: 1,
      windowMs: 86_400_000,
      now: 1_000,
    };

    expect(await ledger.reserve({ ...reservation, requestId: "first" })).toBe(true);
    await ledger.commit("first");
    expect(await ledger.reserve({ ...reservation, requestId: "second" })).toBe(false);
    expect(
      await ledger.reserve({
        ...reservation,
        requestId: "different-human",
        nullifier: "other-human",
      }),
    ).toBe(true);
  });

  it("uses deterministic manager routing when no LLM is configured", async () => {
    const result = await routeReport(ReportSchema.parse(report), {});

    expect(result.source).toBe("fallback");
    expect(result.fallbackCode).toBe("not_configured");
    expect(result.decision.specialist).toBe("poc_checker");
  });

  it("refuses to create the desk on mainnet unless explicit payout caps are configured", () => {
    withEnvironment({ NETWORK: "mainnet" }, () => {
      expect(() => createDeskApp()).toThrow(
        "MAINNET_MAX_PAYOUT_USDC is required when NETWORK=mainnet.",
      );
    });
  });

  it("refuses mainnet startup when any safety cap is left at its default", () => {
    withEnvironment(
      {
        NETWORK: "mainnet",
        ...safeMainnetCaps,
        PAYOUT_GLOBAL_BUDGET_CAP_USDC: "10.00",
      },
      () => expect(() => createDeskApp()).toThrow(
        "PAYOUT_GLOBAL_BUDGET_CAP_USDC must be changed from its default when NETWORK=mainnet.",
      ),
    );
  });

  it("requires the general lifetime cap to be explicitly configured on mainnet", () => {
    withEnvironment(
      {
        NETWORK: "mainnet",
        MAINNET_MAX_PAYOUT_USDC: "1",
        MAINNET_TOTAL_BUDGET_USDC: "20",
        PAYOUT_GLOBAL_BUDGET_CAP_USDC: "20",
      },
      () => expect(() => createDeskApp()).toThrow(
        "PAYOUT_NULLIFIER_LIFETIME_CAP_USDC must be explicitly configured when NETWORK=mainnet.",
      ),
    );
  });

  it("refuses mainnet startup when the development mock verifier is enabled", () => {
    withEnvironment(
      { NETWORK: "mainnet", DEMO_MOCK_SELF: "1", ...safeMainnetCaps },
      () => expect(() => createDeskApp()).toThrow(
        "DEMO_MOCK_SELF must not be enabled when NETWORK=mainnet.",
      ),
    );
  });

  it("refuses mainnet startup when the ledger contains demo data", () => {
    const ledger = createLedger();
    ledger.recordEvent({ stage: "demo", decision: "seeded", demoData: true });

    withEnvironment(
      { NETWORK: "mainnet", DEMO_MOCK_SELF: "0", ...safeMainnetCaps },
      () => expect(() => createDeskApp({ ledger })).toThrow(
        "The mainnet database must not contain rows marked as demo data.",
      ),
    );
  });

  it("serves a minimal health response containing only the active network", async () => {
    const ledger = createLedger();
    let response: Response | undefined;
    await withEnvironmentAsync({ NETWORK: "sepolia" }, async () => {
      response = await createDeskApp({
        ledger,
        paymentMiddleware: async (_context, next) => next(),
      }).app.request("/healthz");
    });

    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual({ network: "sepolia" });
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

async function withEnvironmentAsync(
  values: Record<string, string | undefined>,
  action: () => Promise<void>,
): Promise<void> {
  const original = new Map(startupEnvironmentKeys.map((key) => [key, process.env[key]]));
  try {
    for (const key of startupEnvironmentKeys) {
      const value = values[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await action();
  } finally {
    for (const key of startupEnvironmentKeys) {
      const value = original.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
