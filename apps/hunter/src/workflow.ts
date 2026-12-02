import { z } from "zod";
import { getNetworkConfig, readX402Settlement } from "@bountygate/gateway";
import type { HunterClient } from "./client.js";
import { buildSeededReport } from "./scope.js";

const submissionSchema = z.object({ id: z.string().uuid() });
const payoutSchema = z
  .object({
    status: z.enum(["pending", "paid", "blocked", "failed"]),
    txHash: z.string().nullable(),
    tagVerified: z.boolean().nullable(),
    txUrl: z.string().nullable(),
    amount: z.string(),
    severity: z.enum(["low", "medium", "high"]),
    reason: z.string().nullable(),
  })
  .nullable();
const reportStatusSchema = z.object({
  id: z.string().uuid(),
  status: z.string(),
  pocResult: z.enum(["passed", "failed", "rejected", "timed_out", "unavailable"]).nullable(),
  severity: z.enum(["low", "medium", "high"]).nullable(),
  payout: payoutSchema,
});

export type HunterReportStatus = z.infer<typeof reportStatusSchema> & {
  feeTransactionHash: string;
  feeExplorerUrl: string;
};

export async function submitSeededReport(
  client: HunterClient,
  deskUrl: string,
  transport: typeof fetch = globalThis.fetch,
  options: { pollIntervalMs?: number; pollAttempts?: number; reportLabel?: string } = {},
): Promise<HunterReportStatus> {
  const seeded = await buildSeededReport();
  if (options.reportLabel) {
    seeded.report.title = `${seeded.report.title} (${options.reportLabel})`;
  }
  const baseUrl = new URL(deskUrl);
  if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
    throw new Error("DESK_BASE_URL must use HTTP or HTTPS.");
  }
  const response = await client.fetchWithPayment(new URL("/v1/reports", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(seeded.report),
  });
  if (!response.ok) {
    throw new Error(`Desk report submission failed with HTTP ${response.status}.`);
  }

  const settlement = readX402Settlement(response);
  if (!settlement?.success) {
    throw new Error("The desk did not confirm successful x402 settlement.");
  }

  const submission = submissionSchema.safeParse(await response.json());
  if (!submission.success) throw new Error("The desk returned an invalid report identifier.");

  const pollAttempts = options.pollAttempts ?? 10;
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
    const statusResponse = await transport(
      new URL(`/v1/reports/${submission.data.id}`, baseUrl),
      { headers: { accept: "application/json" } },
    );
    if (!statusResponse.ok) {
      throw new Error(`Desk status request failed with HTTP ${statusResponse.status}.`);
    }
    const parsedStatus = reportStatusSchema.safeParse(await statusResponse.json());
    if (!parsedStatus.success) throw new Error("The desk returned an invalid report status.");
    if (parsedStatus.data.pocResult !== null) {
      return {
        ...parsedStatus.data,
        feeTransactionHash: settlement.transaction,
        feeExplorerUrl: `${getNetworkConfig().explorerUrl}/tx/${settlement.transaction}`,
      };
    }
    if (attempt + 1 < pollAttempts) {
      await new Promise((resolveWait) => setTimeout(resolveWait, pollIntervalMs));
    }
  }
  throw new Error("The desk did not complete PoC processing before the polling deadline.");
}
