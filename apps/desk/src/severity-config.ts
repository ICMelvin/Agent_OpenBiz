export const severityConfig = {
  impact: {
    access_control: {
      mediumFundsExtractedBps: 1_000,
      highFundsExtractedBps: 5_000,
      privilegedFunctionSeverity: "high",
    },
    reentrancy: {
      mediumFundsExtractedBps: 1_000,
      highFundsExtractedBps: 5_000,
    },
    other: {
      mediumFundsExtractedBps: 2_500,
      highFundsExtractedBps: 7_500,
    },
  },
  payout: {
    amountsUsdc: {
      low: "0.10",
      medium: "0.25",
      high: "0.50",
    },
    nullifierLifetimeCapUsdc: "1.00",
    globalBudgetCapUsdc: "10.00",
  },
} as const;
