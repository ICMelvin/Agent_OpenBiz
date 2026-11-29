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
}

export function createDeskApp(options: DeskAppOptions = {}) {
  const ledger = options.ledger ?? new SqliteLedger();
  const verifier = options.verifier ?? createSelfAgentVerifier();
  const paymentMiddleware = options.paymentMiddleware ?? createX402SellerMiddleware();
  const config = getNetworkConfig();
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
      freshLimit: freshDailyLimit,
      staleLimit: staleDailyLimit,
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
        details: { normalizedHash },
      });

      const route = await routeReport(report);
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
      if (route.decision.specialist === "poc_checker") {
        if (report.pocTest) {
          pocResult = await runPocTest(report.targetId, report.pocTest);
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
            return context.json({ error: "The PoC sandbox is unavailable." }, 503);
          }
        } else {
          ledger.recordEvent({
            reportId: result.reportId,
            stage: "poc_checker",
            decision: "no_test_submitted",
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
        },
        202,
      );
    },
  );

  app.get("/v1/reports/:id", (context) => {
    const parsedId = routeIdSchema.safeParse(context.req.param("id"));
    if (!parsedId.success) {
      ledger.recordEvent({ stage: "report_lookup", decision: "invalid_id" });
      return context.json({ error: "Report ID must be a UUID." }, 400);
    }

    const report = ledger.getReport(parsedId.data);
    if (!report) return context.json({ error: "Report not found." }, 404);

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
      createdAt: report.createdAt,
      txHash: report.txHash,
      txUrl: report.txHash ? `${config.explorerUrl}/tx/${report.txHash}` : null,
    });
  });

  app.get("/v1/stats", (context) => {
    const stats = ledger.stats();
    return context.json({
      ...stats,
      transactions: stats.transactionHashes.map((hash) => ({
        hash,
        url: `${config.explorerUrl}/tx/${hash}`,
      })),
    });
  });

  return { app, ledger };
}
