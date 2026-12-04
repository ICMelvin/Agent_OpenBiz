import { randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import { bodyLimit } from "hono/body-limit";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import {
  createSelfAgentVerifier,
  createX402SellerMiddleware,
  getNetworkConfig,
  humanQuota,
  isX402SettlementSuccessful,
  readX402Settlement,
  selfAgentGate,
  type SelfGateEnvironment,
  type SelfVerifier,
} from "@bountygate/gateway";
import { z } from "zod";
import { SqliteLedger } from "./database.js";
import { routeReport } from "./manager.js";
import { runPocTest } from "./poc-runner.js";
import { createPayoutProcessor, type PayoutOutcome } from "./payout.js";
import { formatUsdc, getPayoutConfig } from "./payout-config.js";
import { publicLandingPage } from "./landing-page.js";
import { publicStatsPage } from "./public-page.js";
import { scoreSeverity } from "./severity.js";
import { normalizedReportHash, ReportSchema } from "./triage.js";

const routeIdSchema = z.string().uuid();
const quotaWindowMs = 86_400_000;
const freshDailyLimit = 10;
const staleDailyLimit = 1;
const defaultRepositoryUrl = "https://github.com/ICMelvin/Agent_OpenBiz";
const defaultMainnetSafetyCaps = {
  MAINNET_MAX_PAYOUT_USDC: 500_000n,
  MAINNET_TOTAL_BUDGET_USDC: 10_000_000n,
  PAYOUT_NULLIFIER_LIFETIME_CAP_USDC: 1_000_000n,
  PAYOUT_GLOBAL_BUDGET_CAP_USDC: 10_000_000n,
} as const;

function isLoopbackAddress(address: string | undefined): boolean {
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1"
  );
}

function requestClientAddress(context: Context<SelfGateEnvironment>): string {
  const connectionEnvironment = context.env;
  if (
    typeof connectionEnvironment !== "object" ||
    connectionEnvironment === null ||
    (!("incoming" in connectionEnvironment) && !("server" in connectionEnvironment))
  ) {
    return "unknown";
  }

  const peerAddress = getConnInfo(context).remote.address;
  if (!isLoopbackAddress(peerAddress)) return peerAddress ?? "unknown";

  const forwardedAddress = context.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  return forwardedAddress && isIP(forwardedAddress)
    ? forwardedAddress
    : peerAddress ?? "unknown";
}

function assertMainnetSafetyCaps(
  payoutConfig: ReturnType<typeof getPayoutConfig>,
  environment: NodeJS.ProcessEnv,
): void {
  const actualCaps = {
    MAINNET_MAX_PAYOUT_USDC: payoutConfig.maximumPerPayout,
    MAINNET_TOTAL_BUDGET_USDC: payoutConfig.mainnetTotalBudget,
    PAYOUT_NULLIFIER_LIFETIME_CAP_USDC: payoutConfig.nullifierLifetimeCap,
    PAYOUT_GLOBAL_BUDGET_CAP_USDC: payoutConfig.globalBudgetCap,
  };

  for (const [name, defaultValue] of Object.entries(defaultMainnetSafetyCaps)) {
    if (!environment[name]?.trim()) {
      throw new Error(`${name} must be explicitly configured when NETWORK=mainnet.`);
    }
    if (actualCaps[name as keyof typeof actualCaps] === defaultValue) {
      throw new Error(`${name} must be changed from its default when NETWORK=mainnet.`);
    }
  }
}

function publicHttpsUrl(environmentName: string, fallback: string | null = null): string | null {
  const value = process.env[environmentName]?.trim();
  if (!value) return fallback;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${environmentName} must be a valid public HTTPS URL.`);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${environmentName} must be a public HTTPS URL without credentials or query data.`);
  }
  return url.href;
}

function secureHtmlPage(
  context: Context<SelfGateEnvironment>,
  render: (nonce: string) => string,
): Response {
  const nonce = randomBytes(18).toString("base64url");
  context.header(
    "Content-Security-Policy",
    [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "img-src 'none'",
      "font-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ].join("; "),
  );
  context.header("X-Content-Type-Options", "nosniff");
  context.header("Referrer-Policy", "strict-origin-when-cross-origin");
  return context.html(render(nonce));
}

interface RateWindow {
  count: number;
  resetAt: number;
}

function requestRateLimit(
  limit: number,
  windowMs: number,
  onLimit: () => void,
): MiddlewareHandler<SelfGateEnvironment> {
  const windows = new Map<string, RateWindow>();

  return async (context, next) => {
    const now = Date.now();
    const address = requestClientAddress(context);
    for (const [key, window] of windows) {
      if (window.resetAt <= now) windows.delete(key);
    }

    const window = windows.get(address);
    if (!window || window.resetAt <= now) {
      windows.set(address, { count: 1, resetAt: now + windowMs });
      await next();
      return;
    }

    if (window.count >= limit) {
      onLimit();
      context.header("retry-after", Math.max(1, Math.ceil((window.resetAt - now) / 1000)).toString());
      context.json({ error: "Request rate limit exceeded." }, 429);
      return;
    }

    window.count += 1;
    await next();
  };
}

export interface DeskAppOptions {
  ledger?: SqliteLedger;
  verifier?: SelfVerifier;
  paymentMiddleware?: ReturnType<typeof createX402SellerMiddleware>;
  payout?: (reportId: string, severity: "low" | "medium" | "high") => Promise<PayoutOutcome>;
  pocRunner?: typeof runPocTest;
  freshDailyLimit?: number;
  staleDailyLimit?: number;
  reportRouter?: typeof routeReport;
}

export function createDeskApp(options: DeskAppOptions = {}) {
  const config = getNetworkConfig();
  if (config.name === "mainnet" && process.env.DEMO_MOCK_SELF === "1") {
    throw new Error("DEMO_MOCK_SELF must not be enabled when NETWORK=mainnet.");
  }
  const sepoliaExplorerUrl = getNetworkConfig("sepolia").explorerUrl;
  const payoutConfig = getPayoutConfig(process.env, config.name);
  if (config.name === "mainnet") assertMainnetSafetyCaps(payoutConfig, process.env);
  const ledger = options.ledger ?? new SqliteLedger();
  if (config.name === "mainnet" && ledger.hasDemoData()) {
    if (!options.ledger) ledger.close();
    throw new Error("The mainnet database must not contain rows marked as demo data.");
  }
  const verifier = options.verifier ?? createSelfAgentVerifier();
  const paymentMiddleware = options.paymentMiddleware ?? createX402SellerMiddleware();
  const payout =
    options.payout ??
    createPayoutProcessor(ledger, { config: payoutConfig, network: config.name });
  const pocRunner = options.pocRunner ?? runPocTest;
  const reportRouter = options.reportRouter ?? routeReport;
  const landingOptions = {
    networkName: config.name,
    networkLabel: config.chainName,
    explorerUrl: config.explorerUrl,
    sepoliaExplorerUrl,
    reportFee: process.env.REPORT_FEE_USDC?.trim() || "0.01",
    payoutAmounts: {
      low: formatUsdc(payoutConfig.amounts.low),
      medium: formatUsdc(payoutConfig.amounts.medium),
      high: formatUsdc(payoutConfig.amounts.high),
    },
    repositoryUrl: publicHttpsUrl("PUBLIC_REPO_URL", defaultRepositoryUrl) ?? defaultRepositoryUrl,
    agentExplorerUrl: publicHttpsUrl("DESK_ERC8004_URL"),
    contactUrl: publicHttpsUrl("PROJECT_CONTACT_URL"),
  };
  const app = new Hono<SelfGateEnvironment>();

  app.use("*", async (context, next) => {
    context.header("X-Content-Type-Options", "nosniff");
    context.header("X-Frame-Options", "DENY");
    context.header("Referrer-Policy", "strict-origin-when-cross-origin");
    context.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    await next();
  });
  app.use("*", async (context, next) => {
    await next();
    if (context.res.status === 413) {
      ledger.recordEvent({ stage: "request_validation", decision: "body_too_large" });
    }
  });
  app.use("*", bodyLimit({ maxSize: 32 * 1024 }));
  app.use(
    "*",
    requestRateLimit(120, 60_000, () =>
      ledger.recordEvent({ stage: "request_rate_limit", decision: "rejected" }),
    ),
  );

  app.get("/healthz", (context) => context.json({ network: config.name }));

  app.post(
    "/v1/reports",
    selfAgentGate(verifier, {
      onDecision: (decision) =>
        ledger.recordEvent({
          stage: "self_verification",
          decision: decision.decision,
          details: {
            ...(decision.address ? { agentAddress: decision.address } : {}),
            ...(decision.agentId ? { agentId: decision.agentId.toString() } : {}),
          },
        }),
    }),
    humanQuota(ledger, {
      freshLimit: options.freshDailyLimit ?? freshDailyLimit,
      staleLimit: options.staleDailyLimit ?? staleDailyLimit,
      windowMs: quotaWindowMs,
      isPaymentSettled: isX402SettlementSuccessful,
      onDecision: (decision) =>
        ledger.recordEvent({
          ...(decision.reportId ? { reportId: decision.reportId } : {}),
          stage: "human_quota",
          decision: decision.decision,
          details: {
            freshness: decision.freshness,
            responseStatus: decision.responseStatus,
          },
        }),
      onPaymentResponse: ({ response, reportId, requestId, freshness }) => {
        const settlement = readX402Settlement(response);
        if (settlement?.success) {
          if (reportId) ledger.setReportPayment(reportId, settlement.transaction);
          ledger.recordEvent({
            ...(reportId ? { reportId } : {}),
            stage: "payment",
            decision: "settled",
            txHash: settlement.transaction,
            details: {
              requestId,
              network: settlement.network,
              freshness,
            },
          });
          return;
        }

        if (settlement && !settlement.success) {
          ledger.markReportPaymentFailed(reportId, {
            requestId,
            responseStatus: response.status,
            errorReason: settlement.errorReason,
          });
          return;
        }

        ledger.recordEvent({
          ...(reportId ? { reportId } : {}),
          stage: "payment",
          decision: "not_settled",
          details: { requestId, responseStatus: response.status },
        });
      },
    }),
    paymentMiddleware,
    async (context) => {
      let rawBody: unknown;
      try {
        rawBody = await context.req.json();
      } catch {
        ledger.recordEvent({ stage: "triage", decision: "malformed_json" });
        return context.json({ error: "Request body must be valid JSON." }, 400);
      }

      const parsed = ReportSchema.safeParse(rawBody);
      if (!parsed.success) {
        ledger.recordEvent({
          stage: "triage",
          decision: "malformed_report",
          details: { issueCount: parsed.error.issues.length },
        });
        return context.json(
          { error: "Report does not match the required schema." },
          400,
        );
      }

      const report = parsed.data;
      const normalizedHash = normalizedReportHash(report);
      const existingId = ledger.findReportIdByHash(normalizedHash);
      if (existingId) {
        ledger.recordEvent({
          reportId: existingId,
          stage: "triage",
          decision: "duplicate",
          details: { normalizedHash },
        });
        return context.json({ error: "A matching report already exists." }, 409);
      }

      const identity = context.get("selfAgent");
      const reportId = randomUUID();
      const result = ledger.createReport({
        id: reportId,
        normalizedHash,
        targetId: report.targetId,
        contractAddress: report.contractAddress.toLowerCase(),
        category: report.category,
        title: report.title,
        description: report.description,
        proofOfConcept: report.proofOfConcept ?? null,
        pocTest: report.pocTest ?? null,
        pocResult: null,
        agentAddress: identity.address,
        agentId: identity.agentId.toString(),
        nullifier: identity.nullifier.toString(),
        freshness: identity.freshness,
        createdAt: new Date().toISOString(),
      });

      if (!result.created) {
        ledger.recordEvent({
          reportId: result.reportId,
          stage: "triage",
          decision: "duplicate",
          details: { normalizedHash },
        });
        return context.json({ error: "A matching report already exists." }, 409);
      }

      context.set("reportId", result.reportId);
      ledger.recordEvent({
        reportId: result.reportId,
        stage: "triage",
        decision: "accepted",
        details: {
          normalizedHash,
          claimedCategory: report.category,
          ...(report.pocImpact ? { claimedImpact: report.pocImpact } : {}),
          ...(report.claimedSeverity ? { claimedSeverity: report.claimedSeverity } : {}),
        },
      });

      const route = await reportRouter(report);
      ledger.recordEvent({
        reportId: result.reportId,
        stage: "manager",
        decision: route.decision.specialist,
        details: {
          rationale: route.decision.rationale,
          source: route.source,
          ...(route.fallbackCode ? { fallbackCode: route.fallbackCode } : {}),
        },
      });

      let pocResult: Awaited<ReturnType<typeof runPocTest>> | undefined;
      let severity: "low" | "medium" | "high" | undefined;
      let payoutResult: PayoutOutcome | undefined;
      if (route.decision.specialist === "poc_checker") {
        if (report.pocTest) {
          pocResult = await pocRunner(report.targetId, report.pocTest);
          ledger.setReportPocResult(result.reportId, pocResult.status);
          ledger.recordEvent({
            reportId: result.reportId,
            stage: "poc_checker",
            decision: pocResult.status,
            details: {
              detail: pocResult.detail,
              durationMs: pocResult.durationMs,
              ...(pocResult.rejectionReason
                ? { rejectionReason: pocResult.rejectionReason }
                : {}),
            },
          });
          if (pocResult.status === "unavailable") {
            return context.json(
              { error: "The PoC sandbox is unavailable.", detail: pocResult.detail },
              503,
            );
          }
          if (pocResult.status === "passed") {
            if (pocResult.assessment) {
              const { bugClass, impact, nonce } = pocResult.assessment;
              severity = scoreSeverity(bugClass, impact);
              ledger.setReportSeverity(result.reportId, severity);
              ledger.recordEvent({
                reportId: result.reportId,
                stage: "severity",
                decision: severity,
                details: { bugClass, impact, harnessNonce: nonce },
              });
              payoutResult = await payout(result.reportId, severity);
            } else {
              ledger.recordEvent({
                reportId: result.reportId,
                stage: "payout",
                decision: "not_paid",
                details: { reason: "no_trusted_impact_measurement" },
              });
            }
          } else {
            ledger.recordEvent({
              reportId: result.reportId,
              stage: "payout",
              decision: "not_paid",
              details: { reason: "poc_not_passed", pocResult: pocResult.status },
            });
          }
        } else {
          ledger.recordEvent({
            reportId: result.reportId,
            stage: "poc_checker",
            decision: "no_test_submitted",
          });
          ledger.recordEvent({
            reportId: result.reportId,
            stage: "payout",
            decision: "not_paid",
            details: { reason: "poc_not_passed" },
          });
        }
      }

      return context.json(
        {
          id: result.reportId,
          status: "queued",
          nextSpecialist: route.decision.specialist,
          ...(pocResult
            ? {
                pocResult: {
                  status: pocResult.status,
                  detail: pocResult.detail,
                  ...(pocResult.rejectionReason
                    ? { rejectionReason: pocResult.rejectionReason }
                    : {}),
                },
              }
            : {}),
          ...(severity ? { severity } : {}),
          ...(payoutResult ? { payout: payoutResult } : {}),
        },
        202,
      );
    },
  );

  app.get("/", (context) =>
    secureHtmlPage(context, (nonce) => publicLandingPage({ ...landingOptions, nonce })),
  );

  app.get("/stats", (context) =>
    secureHtmlPage(context, (nonce) => publicStatsPage(nonce)),
  );

  app.get("/v1/reports/:id", (context) => {
    const parsedId = routeIdSchema.safeParse(context.req.param("id"));
    if (!parsedId.success) {
      ledger.recordEvent({ stage: "report_lookup", decision: "invalid_id" });
      return context.json({ error: "Report ID must be a UUID." }, 400);
    }

    const report = ledger.getReport(parsedId.data);
    if (!report) return context.json({ error: "Report not found." }, 404);
    const payoutRecord = ledger.getPayout(report.id);

    ledger.recordEvent({
      reportId: report.id,
      stage: "report_lookup",
      decision: "found",
    });
    return context.json({
      id: report.id,
      targetId: report.targetId,
      contractAddress: report.contractAddress,
      title: report.title,
      description: report.description,
      proofOfConcept: report.proofOfConcept,
      pocResult: report.pocResult,
      status: report.status,
      severity: report.severity,
      createdAt: report.createdAt,
      txHash: report.txHash,
      demoData: report.demoData,
      txUrl: report.txHash
        ? `${report.demoData ? sepoliaExplorerUrl : config.explorerUrl}/tx/${report.txHash}`
        : null,
      payout: payoutRecord
        ? {
            ...payoutRecord,
            amount: formatUsdc(payoutRecord.amountUnits),
            txUrl: payoutRecord.txHash
              ? `${payoutRecord.demoData ? sepoliaExplorerUrl : config.explorerUrl}/tx/${payoutRecord.txHash}`
              : null,
          }
        : null,
    });
  });

  app.get("/v1/stats", (context) => {
    const stats = ledger.stats();
    return context.json({
      network: config.name,
      ...stats,
      totalPaid: formatUsdc(stats.totalPaid),
      demoData: stats.demoReports > 0 || stats.demoPayouts > 0,
      transactions: ledger.reportFeeTransactions().map(({ txHash, demoData }) => ({
        hash: txHash,
        demoData,
        url: `${demoData ? sepoliaExplorerUrl : config.explorerUrl}/tx/${txHash}`,
      })),
      payoutTransactions: ledger.payoutTransactions().map((payoutTx) => ({
        ...payoutTx,
        amount: formatUsdc(payoutTx.amountUnits),
        url: `${payoutTx.demoData ? sepoliaExplorerUrl : config.explorerUrl}/tx/${payoutTx.txHash}`,
      })),
      demoScenarios: ledger.demoScenarioOutcomes().map((scenario) => ({
        ...scenario,
        feeTxUrl: scenario.feeTxHash
          ? `${sepoliaExplorerUrl}/tx/${scenario.feeTxHash}`
          : null,
        payoutTxUrl: scenario.payoutTxHash
          ? `${sepoliaExplorerUrl}/tx/${scenario.payoutTxHash}`
          : null,
      })),
    });
  });

  return { app, ledger };
}
