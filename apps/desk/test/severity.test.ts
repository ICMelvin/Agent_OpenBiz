import { describe, expect, it } from "vitest";
import { severityConfig } from "../src/severity-config.js";
import { scoreSeverity, type ReportBugClass } from "../src/severity.js";

const matrix: Array<{
  bugClass: ReportBugClass;
  outcome: "low" | "medium" | "high";
  fundsExtractedBps: number;
}> = [
  { bugClass: "access_control", outcome: "low", fundsExtractedBps: 0 },
  { bugClass: "access_control", outcome: "medium", fundsExtractedBps: 1_000 },
  { bugClass: "access_control", outcome: "high", fundsExtractedBps: 5_000 },
  { bugClass: "reentrancy", outcome: "low", fundsExtractedBps: 0 },
  { bugClass: "reentrancy", outcome: "medium", fundsExtractedBps: 1_000 },
  { bugClass: "reentrancy", outcome: "high", fundsExtractedBps: 5_000 },
  { bugClass: "other", outcome: "low", fundsExtractedBps: 0 },
  { bugClass: "other", outcome: "medium", fundsExtractedBps: 2_500 },
  { bugClass: "other", outcome: "high", fundsExtractedBps: 7_500 },
];

describe("deterministic severity matrix", () => {
  it.each(matrix)("scores $bugClass with $outcome impact", ({ bugClass, outcome, fundsExtractedBps }) => {
    expect(scoreSeverity(bugClass, {
      fundsExtractedBps,
      privilegedFunctionReached: false,
    })).toBe(outcome);
  });

  it("scores an unprivileged access-control breach as high", () => {
    expect(scoreSeverity("access_control", {
      fundsExtractedBps: 0,
      privilegedFunctionReached: true,
    })).toBe(severityConfig.impact.access_control.privilegedFunctionSeverity);
  });

  it("uses the other thresholds for trusted other-class evidence", () => {
    expect(scoreSeverity("other", {
      fundsExtractedBps: 2_500,
      privilegedFunctionReached: false,
    })).toBe("medium");
  });
});
