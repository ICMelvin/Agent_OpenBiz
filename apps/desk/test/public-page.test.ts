import { afterEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import type { SelfVerifier } from "@bountygate/gateway";
import { createDeskApp } from "../src/app.js";
import { SqliteLedger } from "../src/database.js";
import { publicStatsPage } from "../src/public-page.js";

const ledgers: SqliteLedger[] = [];

function createLedger(): SqliteLedger {
  const ledger = new SqliteLedger(":memory:");
  ledgers.push(ledger);
  return ledger;
}

afterEach(() => {
  while (ledgers.length > 0) ledgers.pop()?.close();
});

describe("public statistics page", () => {
  it("contains no external scripts, fonts, or stylesheets", () => {
    const page = publicStatsPage();

    expect(page).toContain('fetch("/v1/stats"');
    expect(page).toContain('id="agents"');
    expect(page).toContain('id="reports"');
    expect(page).toContain('id="payouts"');
    expect(page).toContain('id="total-paid"');
    expect(page).not.toMatch(/<(?:script|link|img)[^>]+(?:src|href)=["']https?:/i);
    expect(page).not.toMatch(/@import\s+url\(/i);
  });

  it("serves the page and reports the active network from the desk", async () => {
    const ledger = createLedger();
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
      const page = await fetch(`http://127.0.0.1:${port}/`);
      const stats = await fetch(`http://127.0.0.1:${port}/v1/stats`);

      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Public bounty stats");
      expect(stats.status).toBe(200);
      await expect(stats.json()).resolves.toMatchObject({
        network: expect.stringMatching(/^(sepolia|mainnet)$/),
        verifiedAgentsSeen: 0,
        payoutTransactions: [],
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server?.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
