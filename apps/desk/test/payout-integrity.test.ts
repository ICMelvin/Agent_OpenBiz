import { afterEach, describe, expect, it, vi } from "vitest";
import { serve } from "@hono/node-server";
import type { SelfVerifier } from "@bountygate/gateway";
import { createDeskApp } from "../src/app.js";
import { SqliteLedger } from "../src/database.js";
import type { PayoutOutcome } from "../src/payout.js";

const ledgers: SqliteLedger[] = [];
const agentAddress = "0x0000000000000000000000000000000000000002";

afterEach(() => {
  while (ledgers.length > 0) ledgers.pop()?.close();
});

describe("payout integrity", () => {
  it("does not pay a report claiming high severity when its passing PoC has no trusted measurement", async () => {
    const ledger = new SqliteLedger(":memory:");
    ledgers.push(ledger);
    const payout = vi.fn(async (): Promise<PayoutOutcome> => ({
      status: "paid",
      severity: "high",
      amount: "0.5",
      recipient: agentAddress,
    }));
    const verifier: SelfVerifier = {
      verify: async () => ({
        valid: true,
        agentAddress,
        agentKey: `0x${"1".repeat(64)}`,
        agentId: 123n,
        agentCount: 1n,
        nullifier: 7n,
      }),
      isSelfProvider: async () => true,
    };
    const { app } = createDeskApp({
      ledger,
      verifier,
      paymentMiddleware: async (_context, next) => {
        await next();
      },
      pocRunner: async () => ({
        status: "passed",
        detail: "Trivial test passed.",
        durationMs: 1,
      }),
      payout,
    });

    let server: ReturnType<typeof serve> | undefined;
    const port = await new Promise<number>((resolve, reject) => {
      const started = serve({ fetch: app.fetch, port: 0 }, (info) => resolve(info.port));
      server = started;
      started.on("error", reject);
    });

    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/reports`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-self-agent-signature": "test-signature",
          "x-self-agent-timestamp": Date.now().toString(),
        },
        body: JSON.stringify({
          targetId: "vault-demo",
          contractAddress: agentAddress,
          category: "access_control",
          title: "Claimed high impact",
          description: "The report claims a critical access-control issue.",
          claimedSeverity: "high",
          pocImpact: {
            fundsExtractedBps: 10_000,
            privilegedFunctionReached: true,
          },
          pocTest: "trivial test source",
        }),
      });

      expect(response.status).toBe(202);
      const result = await response.json();
      expect(result).not.toHaveProperty("severity");
      expect(result).not.toHaveProperty("payout");
      expect(payout).not.toHaveBeenCalled();
      expect(ledger.stats().payouts).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server?.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
