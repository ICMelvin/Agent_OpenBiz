import { afterEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import type { SelfVerifier } from "@bountygate/gateway";
import { createDeskApp } from "../src/app.js";
import { SqliteLedger } from "../src/database.js";
import { publicLandingPage } from "../src/landing-page.js";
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

describe("public landing and statistics pages", () => {
  it("contains only inline, nonce-ready page assets and safe DOM data handling", () => {
    const landing = publicLandingPage({
      nonce: "unit-test-nonce",
      networkName: "sepolia",
      networkLabel: "Celo Sepolia",
      explorerUrl: "https://celo-sepolia.blockscout.com",
      sepoliaExplorerUrl: "https://celo-sepolia.blockscout.com",
      reportFee: "0.01",
      payoutAmounts: { low: "0.10", medium: "0.25", high: "0.50" },
      repositoryUrl: "https://github.com/ICMelvin/Agent_OpenBiz",
      agentExplorerUrl: null,
      contactUrl: null,
    });
    const statsPage = publicStatsPage("unit-test-nonce");

    expect(landing).toContain("Verified agents only. Paid bug bounties.");
    expect(landing).toContain('fetch("/v1/stats"');
    expect(landing).toContain("x-self-agent-signature");
    expect(landing).toContain("PROJECT_CONTACT_URL");
    expect(landing).toContain('nonce="unit-test-nonce"');
    expect(landing).toContain('<header class="topbar">');
    expect(landing).toContain('<div class="topbar-inner">');
    expect(landing).not.toContain('class="shell topbar-inner"');
    expect(landing).toMatch(/\.topbar\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;[^}]*z-index:\s*1000;[^}]*width:\s*100%;/s);
    expect(landing).toMatch(/\.topbar\s*\{[^}]*border-bottom:[^;]+;[^}]*background:\s*#101923;/s);
    expect(landing).toMatch(/\.topbar-inner\s*\{[^}]*width:\s*100%;[^}]*padding-inline:\s*24px;/s);
    expect(landing).toContain("@media (max-width: 639px)");
    expect(landing).toContain(".topbar-inner { padding-inline: 16px; }");
    expect(landing).toContain(".nav { justify-content: flex-end;");
    expect(landing).toContain(".shell { width: min(calc(100% - 48px), 1360px); margin-inline: auto; }");
    expect(landing).toContain(".shell { width: min(calc(100% - 32px), 1360px); }");
    expect(landing).toMatch(/\.hero\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(landing).toMatch(/@media \(min-width: 960px\)\s*\{\s*\.hero\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1\.02fr\)\s+minmax\(0, \.98fr\);/);
    expect(landing).toContain("class=\"hero-visual\"");
    expect(landing).toContain("class=\"hero-mini-flow\"");
    expect(landing).toMatch(/\.flow\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
    expect(landing).toContain(".principles, .truth-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }");
    expect(landing).toContain(".principles, .truth-grid { grid-template-columns: 1fr; }");
    expect(landing).toContain(".stat-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));");
    expect(landing).toContain(".cost-list { grid-template-columns: repeat(2, minmax(0, 1fr)); }");
    expect(landing).toContain(".hero-pitch { max-width: 65ch;");
    expect(landing).toContain(".section-heading p { max-width: 65ch;");
    expect(landing).toContain("pre { overflow-x: auto;");
    expect(landing).toContain(".scope-box { overflow: auto;");
    expect(landing).toContain("backdrop-filter: blur(14px)");
    expect(landing).toContain("scroll-padding-top: 120px");
    expect(landing).toContain("section[id] { scroll-margin-top: 120px; }");
    expect(landing).toMatch(/@keyframes hero-orbit-drift\s*\{/);
    expect(landing).toMatch(/@keyframes hero-orbit-pulse\s*\{/);
    expect(landing).toMatch(/@keyframes hero-orbit-float\s*\{/);
    expect(landing).toMatch(/animation: hero-orbit-drift 17s ease-in-out/);
    expect(landing).toMatch(/animation: hero-orbit-pulse 19s ease-in-out/);
    expect(landing).toMatch(/animation: hero-orbit-float 11s ease-in-out/);
    expect(landing).toMatch(/animation: hero-orbit-float 15s ease-in-out/);
    expect(landing.match(/class="hero-orbit hero-orbit-/g)).toHaveLength(3);
    expect(landing).toContain("@media (max-width: 430px)");
    expect(landing).toContain("prefers-reduced-motion: reduce");
    expect(landing).toContain("Reduced motion keeps a faint static hero treatment without any motion.");
    expect(landing).toContain("IntersectionObserver");
    expect(landing).toContain("link.textContent = hash");
    expect(landing).not.toMatch(/<(?:script|link|img)\b[^>]*(?:src|href)=["']https?:/i);
    expect(landing).not.toMatch(/@import\s+url\(|url\(\s*["']?https?:/i);
    expect(landing).not.toMatch(/\b(?:innerHTML|insertAdjacentHTML|document\.write)\b/);
    expect(landing).toContain("textContent");

    expect(statsPage).toContain('fetch("/v1/stats"');
    expect(statsPage).toContain('id="agents"');
    expect(statsPage).toContain('id="reports"');
    expect(statsPage).toContain('id="payouts"');
    expect(statsPage).toContain('id="total-paid"');
    expect(statsPage).toContain('id="payout-transactions"');
    expect(statsPage).toContain('id="fee-transactions"');
    expect(statsPage).toContain('id="demo-scenarios"');
    expect(statsPage).toContain('nonce="unit-test-nonce"');
  });

  it("serves the landing page with nonce CSP and keeps stats/API routes available", async () => {
    const ledger = createLedger();
    const reportId = "8d577890-670f-4e31-a8ec-769df4af7e57";
    const injectionPayload = "<script>alert(1)</script>";
    ledger.createReport({
      id: reportId,
      normalizedHash: "b".repeat(64),
      targetId: "vault-demo",
      contractAddress: "0x0000000000000000000000000000000000000001",
      category: "access_control",
      title: "Stats escaping fixture",
      description: "Test-only report with deliberately unsafe transaction text.",
      proofOfConcept: null,
      pocTest: null,
      pocResult: null,
      agentAddress: "0x0000000000000000000000000000000000000001",
      agentId: "1",
      nullifier: "1",
      freshness: "fresh",
      createdAt: new Date().toISOString(),
    });
    ledger.setReportPayment(reportId, injectionPayload);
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
      const landingHtml = await page.text();
      const csp = page.headers.get("content-security-policy");
      const nonce = csp?.match(/script-src 'nonce-([^']+)'/)?.[1];
      const statsPage = await fetch(`http://127.0.0.1:${port}/stats`);
      const stats = await fetch(`http://127.0.0.1:${port}/v1/stats`);

      expect(page.status).toBe(200);
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("connect-src 'self'");
      expect(csp).not.toContain("unsafe-inline");
      expect(nonce).toBeTruthy();
      expect(landingHtml).toContain(`<script nonce="${nonce}">`);
      expect(landingHtml).toContain(`<style nonce="${nonce}">`);
      expect(landingHtml).toContain("Verified agents only. Paid bug bounties.");
      expect(landingHtml).not.toContain(injectionPayload);
      expect(landingHtml).not.toMatch(/<img\b/i);
      expect(statsPage.status).toBe(200);
      expect(statsPage.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(await statsPage.text()).toContain("Public bounty stats");
      expect(stats.status).toBe(200);
      const statsBody = await stats.json();
      expect(statsBody).toMatchObject({
        network: expect.stringMatching(/^(sepolia|mainnet)$/),
        verifiedAgentsSeen: 1,
        payoutTransactions: [],
        demoScenarios: [],
      });
      expect(statsBody.transactions).toMatchObject([{ hash: injectionPayload }]);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server?.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
