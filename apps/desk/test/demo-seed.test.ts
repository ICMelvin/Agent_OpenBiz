import { afterEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import type { SelfVerifier } from "@bountygate/gateway";
import { createDeskApp } from "../src/app.js";
import { SqliteLedger } from "../src/database.js";
import { seedSepoliaDemoData } from "../src/demo-seed.js";

const ledgers: SqliteLedger[] = [];

function createLedger(): SqliteLedger {
  const ledger = new SqliteLedger(":memory:");
  ledgers.push(ledger);
  return ledger;
}

afterEach(() => {
  while (ledgers.length > 0) ledgers.pop()?.close();
});

describe("Sepolia demo data seeder", () => {
  it("seeds recorded reports, fee and payout transactions, and outcomes idempotently", async () => {
    const ledger = createLedger();
    seedSepoliaDemoData(ledger, "sepolia");
    seedSepoliaDemoData(ledger, "sepolia");

    expect(ledger.stats()).toMatchObject({
      verifiedAgentsSeen: 2,
      reports: 2,
      payouts: 1,
      totalPaid: "500000",
      demoReports: 2,
      demoPayouts: 1,
    });
    expect(ledger.reportFeeTransactions()).toHaveLength(2);
    expect(ledger.reportFeeTransactions().every((transaction) => transaction.demoData)).toBe(true);
    expect(ledger.payoutTransactions()).toMatchObject([
      {
        txHash: "0xdde6ca8b6bbea3e9f8b5f107eb1000b3613e57b0a64c04bb3ed812a132381f6c",
        amountUnits: "500000",
        demoData: true,
      },
    ]);
    expect(ledger.demoScenarioOutcomes().map((scenario) => scenario.httpStatus)).toEqual([
      403,
      202,
      429,
    ]);
    expect(ledger.getReport("5f162463-7a78-4bc0-9f57-10ebc69480a8")?.demoData).toBe(true);
    expect(ledger.getPayout("5f162463-7a78-4bc0-9f57-10ebc69480a8")?.tagVerified).toBe(true);

    const seededPayout = ledger.payoutTransactions()[0];
    expect(seededPayout?.recipient).toBe("0x7cdE7368F137229b26689b69AA095fd73807a8f5");
  });

  it("refuses mainnet without writing any records", () => {
    const ledger = createLedger();

    expect(() => seedSepoliaDemoData(ledger, "mainnet")).toThrow(
      "Sepolia demo data cannot be seeded when NETWORK=mainnet.",
    );
    expect(ledger.stats().reports).toBe(0);
  });

  it("does not count seeded demo payouts toward real payout caps", () => {
    const ledger = createLedger();
    seedSepoliaDemoData(ledger, "sepolia");
    const id = "d197e4fa-98ae-4225-a09b-cbdd6819e005";
    ledger.createReport({
      id,
      normalizedHash: "f".repeat(64),
      targetId: "vault-demo",
      contractAddress: "0x0000000000000000000000000000000000000001",
      category: "access_control",
      title: "Cap accounting fixture",
      description: "Test-only report for real payout cap accounting.",
      proofOfConcept: null,
      pocTest: null,
      pocResult: "passed",
      agentAddress: "0x7cdE7368F137229b26689b69AA095fd73807a8f5",
      agentId: "1",
      nullifier: "65421604733695644162348191669055442283365976048177611946864122552077611459007",
      freshness: "fresh",
      createdAt: new Date().toISOString(),
    });

    expect(
      ledger.startPayout({
        reportId: id,
        severity: "low",
        amount: 500_000n,
        nullifierLifetimeCap: 500_000n,
        globalBudgetCap: 500_000n,
      }).kind,
    ).toBe("reserved");
  });

  it("exposes seeded Sepolia transaction and scenario links through stats", async () => {
    const ledger = createLedger();
    seedSepoliaDemoData(ledger, "sepolia");
    const previousNetwork = process.env.NETWORK;
    process.env.NETWORK = "sepolia";

    try {
      const verifier: SelfVerifier = {
        verify: async () => {
          throw new Error("No verifier call expected.");
        },
        isSelfProvider: async () => false,
      };
      const { app } = createDeskApp({
        ledger,
        verifier,
        paymentMiddleware: async (_context, next) => next(),
        payout: async () => {
          throw new Error("No payout call expected.");
        },
      });

      let server: ReturnType<typeof serve> | undefined;
      const port = await new Promise<number>((resolve, reject) => {
        const started = serve({ fetch: app.fetch, port: 0 }, (info) => resolve(info.port));
        server = started;
        started.on("error", reject);
      });
      try {
        const baseUrl = `http://127.0.0.1:${port}`;
        const response = await fetch(`${baseUrl}/v1/stats`);
        const stats = await response.json();
        expect(response.status).toBe(200);
        expect(stats).toMatchObject({
          demoData: true,
          demoReports: 2,
          demoPayouts: 1,
          transactions: [
            { demoData: true, url: expect.stringContaining("celo-sepolia.blockscout.com/tx/") },
            { demoData: true, url: expect.stringContaining("celo-sepolia.blockscout.com/tx/") },
          ],
          payoutTransactions: [
            { demoData: true, url: expect.stringContaining("celo-sepolia.blockscout.com/tx/") },
          ],
          demoScenarios: [
            { httpStatus: 403, feeTxUrl: null, payoutTxUrl: null },
            {
              httpStatus: 202,
              feeTxUrl: expect.stringContaining("celo-sepolia.blockscout.com/tx/"),
              payoutTxUrl: expect.stringContaining("celo-sepolia.blockscout.com/tx/"),
            },
            { httpStatus: 429, feeTxUrl: null, payoutTxUrl: null },
          ],
        });

        const reportResponse = await fetch(
          `${baseUrl}/v1/reports/5f162463-7a78-4bc0-9f57-10ebc69480a8`,
        );
        expect(reportResponse.status).toBe(200);
        await expect(reportResponse.json()).resolves.toMatchObject({
          demoData: true,
          txUrl: expect.stringContaining("celo-sepolia.blockscout.com/tx/"),
          payout: {
            demoData: true,
            txUrl: expect.stringContaining("celo-sepolia.blockscout.com/tx/"),
          },
        });
      } finally {
        await new Promise<void>((resolve, reject) => {
          server?.close((error) => (error ? reject(error) : resolve()));
        });
      }
    } finally {
      if (previousNetwork === undefined) delete process.env.NETWORK;
      else process.env.NETWORK = previousNetwork;
    }
  });
});
