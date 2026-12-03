import type { Severity } from "./severity.js";
import { SqliteLedger, type NewReportRecord } from "./database.js";

const firstReport: NewReportRecord = {
  id: "78a9edad-e4b6-4569-8f7b-4a555756f6a3",
  normalizedHash: "1faf3f9436687a162ed2a7bce01cc9287b7f4013700a5bddd81fb3e61a6822d9",
  targetId: "vault-demo",
  contractAddress: "0x0000000000000000000000000000000000000001",
  category: "access_control",
  title: "Seeded unauthorized vault withdrawal (8306dac1)",
  description: "The pinned demo PoC checks whether an unprivileged caller can reach a privileged vault function.",
  proofOfConcept: null,
  pocTest: null,
  pocResult: "passed",
  agentAddress: "0x7cdE7368F137229b26689b69AA095fd73807a8f5",
  agentId: "1",
  nullifier: "82551328339399793576723338575597908044914948685647442899709405222685501691300",
  freshness: "fresh",
  createdAt: "2026-12-01T22:35:20.107Z",
  demoData: true,
};

const successfulReport: NewReportRecord = {
  ...firstReport,
  id: "5f162463-7a78-4bc0-9f57-10ebc69480a8",
  normalizedHash: "88446ceb8b31eb1c36d90143876fe8aa821dfc9ca45923f23394a5c15bc044d1",
  title: "Seeded unauthorized vault withdrawal (23474548)",
  nullifier: "65421604733695644162348191669055442283365976048177611946864122552077611459007",
  createdAt: "2026-12-01T22:41:15.756Z",
};

const firstFeeTx = "0x4b2254618ec5b16b33ddb41f6469df9338abd564210b064b62de96bfc3810991";
const successfulFeeTx = "0x2e6acf3a3fc1914cec955bc2fd3f905500c4cc6fafce034fce170b149e8d70c9";
const payoutTx = "0xdde6ca8b6bbea3e9f8b5f107eb1000b3613e57b0a64c04bb3ed812a132381f6c";
const secondAgentAddress = "0xD26311525a8423898Dc3dAbaD98424A1c2B36E31";

function seedReport(
  ledger: SqliteLedger,
  report: NewReportRecord,
  feeTxHash: string,
  severity: Severity | null,
): void {
  const result = ledger.createReport(report);
  if (result.reportId !== report.id) {
    throw new Error(`Demo report ${report.id} conflicts with an existing report hash.`);
  }

  const existing = ledger.getReport(report.id);
  if (
    !existing?.demoData ||
    (existing.txHash !== null && existing.txHash !== feeTxHash) ||
    (existing.severity !== null && existing.severity !== severity)
  ) {
    throw new Error(`Demo report ${report.id} conflicts with existing ledger data.`);
  }

  ledger.setReportPayment(report.id, feeTxHash);
  ledger.setReportPocResult(report.id, "passed");
  if (severity) ledger.setReportSeverity(report.id, severity);
  ledger.recordEvent({
    reportId: report.id,
    stage: "payment",
    decision: "settled",
    txHash: feeTxHash,
    details: { amount: "0.01", demoData: true },
    demoData: true,
    demoKey: `sepolia-demo-fee-${report.id}`,
  });
}

export function seedSepoliaDemoData(ledger: SqliteLedger, network: string): void {
  if (network !== "sepolia") {
    throw new Error("Sepolia demo data cannot be seeded when NETWORK=mainnet.");
  }

  seedReport(ledger, firstReport, firstFeeTx, null);
  seedReport(ledger, successfulReport, successfulFeeTx, "high");

  ledger.recordEvent({
    reportId: firstReport.id,
    stage: "payout",
    decision: "not_paid",
    details: {
      reason: "no_trusted_impact_measurement",
      note: "The initial demo attempt did not produce trusted severity after PoC newline normalization.",
    },
    demoData: true,
    demoKey: "sepolia-demo-initial-attempt-no-severity",
  });

  ledger.seedDemoPayout({
    reportId: successfulReport.id,
    severity: "high",
    amountUnits: "500000",
    txHash: payoutTx,
    tagResult: JSON.stringify({ verified: true, source: "recorded Sepolia demo transaction" }),
    createdAt: "2026-12-01T22:41:25.838Z",
  });

  ledger.recordEvent({
    stage: "self_verification",
    decision: "fresh",
    details: { agentAddress: secondAgentAddress },
    demoData: true,
    demoKey: "sepolia-demo-second-agent-verified",
  });

  const scenarios = [
    {
      scenario: "a_unverified_agent",
      outcome: "Rejected before payment; no fee charged.",
      httpStatus: 403,
      feePaid: false,
    },
    {
      scenario: "b_verified_hunter",
      outcome: "PoC passed; high severity; tagged payout paid.",
      httpStatus: 202,
      feePaid: true,
      reportId: successfulReport.id,
      feeTxHash: successfulFeeTx,
      payoutTxHash: payoutTx,
    },
    {
      scenario: "c_same_human_second_agent",
      outcome: "Rate limited before payment; no second fee charged.",
      httpStatus: 429,
      feePaid: false,
    },
  ] as const;

  for (const scenario of scenarios) {
    ledger.recordEvent({
      stage: "demo_scenario",
      decision: scenario.scenario,
      details: scenario,
      demoData: true,
      demoKey: `sepolia-demo-scenario-${scenario.scenario}`,
    });
  }
}
