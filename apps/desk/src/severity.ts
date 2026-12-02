import { z } from "zod";
import { severityConfig } from "./severity-config.js";

export const PocImpactSchema = z
  .object({
    fundsExtractedBps: z.number().int().min(0).max(10_000).default(0),
    privilegedFunctionReached: z.boolean().default(false),
  })
  .strict();

export type PocImpact = z.infer<typeof PocImpactSchema>;
export type ReportBugClass = "access_control" | "reentrancy" | "other";
export type Severity = "low" | "medium" | "high";

export function scoreSeverity(
  bugClass: ReportBugClass,
  impact: PocImpact,
): Severity {
  const thresholds = severityConfig.impact[bugClass];

  if (bugClass === "access_control" && impact.privilegedFunctionReached) {
    return severityConfig.impact.access_control.privilegedFunctionSeverity;
  }
  if (impact.fundsExtractedBps >= thresholds.highFundsExtractedBps) return "high";
  if (impact.fundsExtractedBps >= thresholds.mediumFundsExtractedBps) return "medium";
  return "low";
}
