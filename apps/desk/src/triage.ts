import { createHash } from "node:crypto";
import { z } from "zod";
import { PocImpactSchema } from "./severity.js";

export const ReportSchema = z
  .object({
    targetId: z.string().trim().min(1).max(100),
    contractAddress: z.string().regex(/^0x[0-9a-f]{40}$/i),
    category: z.enum(["access_control", "reentrancy", "oracle", "arithmetic", "other"]),
    title: z.string().trim().min(8).max(160),
    description: z.string().trim().min(20).max(10_000),
    proofOfConcept: z.string().trim().max(16_000).optional(),
    pocTest: z
      .string()
      .min(1)
      .max(16_000)
      .refine((value) => value.trim().length > 0)
      .optional(),
    pocImpact: PocImpactSchema.optional(),
    payoutAddress: z.string().regex(/^0x[0-9a-f]{40}$/i).optional(),
    claimedSeverity: z.enum(["low", "medium", "high"]).optional(),
  })
  .strict();

export type ReportPayload = z.infer<typeof ReportSchema>;

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function normalizedReportHash(report: ReportPayload): string {
  const normalized = {
    targetId: normalizeText(report.targetId),
    contractAddress: report.contractAddress.toLowerCase(),
    category: report.category,
    title: normalizeText(report.title),
    description: normalizeText(report.description),
    proofOfConcept: report.proofOfConcept?.trim() ?? "",
    pocTest: report.pocTest?.trim() ?? "",
    pocImpact: report.pocImpact ?? {},
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}
