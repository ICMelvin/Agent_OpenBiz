import { randomUUID } from "node:crypto";
import { getConnInfo } from "@hono/node-server/conninfo";
import { bodyLimit } from "hono/body-limit";
import { Hono, type MiddlewareHandler } from "hono";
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
import { publicStatsPage } from "./public-page.js";
import { scoreSeverity } from "./severity.js";
import { normalizedReportHash, ReportSchema } from "./triage.js";

const routeIdSchema = z.string().uuid();
const quotaWindowMs = 86_400_000;
const freshDailyLimit = 10;
const staleDailyLimit = 1;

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
    const address = getConnInfo(context).remote.address ?? "unknown";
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
  const payoutConfig = getPayoutConfig(process.env, config.name);
  const ledger = options.ledger ?? new SqliteLedger();
  const verifier = options.verifier ?? createSelfAgentVerifier();
  const paymentMiddleware = options.paymentMiddleware ?? createX402SellerMiddleware();
  const payout =
    options.payout ??
    createPayoutProcessor(ledger, { config: payoutConfig, network: config.name });
  const pocRunner = options.pocRunner ?? runPocTest;
  const reportRouter = options.reportRouter ?? routeReport;
  const app = new Hono<SelfGateEnvironment>();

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

  app.get("/", (context) => context.html(publicStatsPage()));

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
      txUrl: report.txHash ? `${config.explorerUrl}/tx/${report.txHash}` : null,
      payout: payoutRecord
        ? {
            ...payoutRecord,
            amount: formatUsdc(payoutRecord.amountUnits),
            txUrl: payoutRecord.txHash
              ? `${config.explorerUrl}/tx/${payoutRecord.txHash}`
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
      transactions: stats.transactionHashes.map((hash) => ({
        hash,
        url: `${config.explorerUrl}/tx/${hash}`,
      })),
      payoutTransactions: ledger.payoutTransactions().map((payoutTx) => ({
        ...payoutTx,
        amount: formatUsdc(payoutTx.amountUnits),
        url: `${config.explorerUrl}/tx/${payoutTx.txHash}`,
      })),
    });
  });

  return { app, ledger };
}
