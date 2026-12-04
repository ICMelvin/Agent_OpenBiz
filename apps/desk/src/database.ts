import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import type { HumanQuotaStore, QuotaReservation } from "@bountygate/gateway";
import type { Severity } from "./severity.js";

export interface NewReportRecord {
  id: string;
  normalizedHash: string;
  targetId: string;
  contractAddress: string;
  category: "access_control" | "reentrancy" | "oracle" | "arithmetic" | "other";
  title: string;
  description: string;
  proofOfConcept: string | null;
  pocTest: string | null;
  pocResult: "passed" | "failed" | "rejected" | "timed_out" | "unavailable" | null;
  agentAddress: string;
  agentId: string;
  nullifier: string;
  freshness: "fresh" | "stale";
  createdAt: string;
  demoData?: boolean;
}

export interface ReportRecord extends NewReportRecord {
  status: string;
  txHash: string | null;
  severity: Severity | null;
  demoData: boolean;
}

export interface PayoutRecord {
  reportId: string;
  nullifier: string;
  recipient: string;
  severity: Severity;
  amountUnits: string;
  status: "pending" | "paid" | "blocked" | "failed";
  txHash: string | null;
  tagVerified: boolean | null;
  tagResult: string | null;
  reason: string | null;
  createdAt: string;
  demoData: boolean;
}

export interface StartPayoutInput {
  reportId: string;
  severity: Severity;
  amount: bigint;
  nullifierLifetimeCap: bigint;
  globalBudgetCap: bigint;
  blockedReason?: string;
}

export type StartPayoutResult =
  | { kind: "reserved"; payout: PayoutRecord }
  | { kind: "blocked"; payout: PayoutRecord }
  | { kind: "duplicate"; payout: PayoutRecord };

export interface LedgerEvent {
  reportId?: string;
  stage: string;
  decision: string;
  txHash?: string;
  details?: Record<string, unknown>;
  occurredAt?: string;
  demoData?: boolean;
  demoKey?: string;
}

export interface DemoScenarioOutcome {
  scenario: string;
  outcome: string;
  httpStatus: number;
  feePaid: boolean;
  reportId?: string;
  feeTxHash?: string;
  payoutTxHash?: string;
}

export interface DemoPayoutSeed {
  reportId: string;
  severity: Severity;
  amountUnits: string;
  txHash: string;
  tagResult: string;
  createdAt: string;
}

export class SqliteLedger implements HumanQuotaStore {
  private readonly database: Database.Database;

  constructor(path = process.env.DATABASE_PATH || "./data/desk.sqlite") {
    const databasePath = path === ":memory:" ? path : resolve(path);
    if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true });

    this.database = new Database(databasePath);
    this.database.pragma("journal_mode = WAL");
    this.database.pragma("foreign_keys = ON");
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY,
        normalized_hash TEXT NOT NULL UNIQUE,
        target_id TEXT NOT NULL,
        contract_address TEXT NOT NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        proof_of_concept TEXT,
        poc_test TEXT,
        poc_result TEXT,
        agent_address TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        nullifier TEXT NOT NULL,
        freshness TEXT NOT NULL CHECK (freshness IN ('fresh', 'stale')),
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        tx_hash TEXT,
        severity TEXT,
        demo_data INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS ledger_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        report_id TEXT REFERENCES reports(id),
        stage TEXT NOT NULL,
        decision TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        tx_hash TEXT,
        details_json TEXT NOT NULL,
        demo_data INTEGER NOT NULL DEFAULT 0,
        demo_key TEXT
      );
      CREATE INDEX IF NOT EXISTS ledger_events_report_id ON ledger_events(report_id);
      CREATE TABLE IF NOT EXISTS human_quota_usage (
        nullifier TEXT NOT NULL,
        period_start INTEGER NOT NULL,
        used INTEGER NOT NULL,
        PRIMARY KEY (nullifier, period_start)
      );
      CREATE TABLE IF NOT EXISTS human_quota_reservations (
        request_id TEXT PRIMARY KEY,
        nullifier TEXT NOT NULL,
        period_start INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS payouts (
        report_id TEXT PRIMARY KEY REFERENCES reports(id),
        nullifier TEXT NOT NULL,
        recipient TEXT NOT NULL,
        severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
        amount_units TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'blocked', 'failed')),
        tx_hash TEXT,
        tag_verified INTEGER,
        tag_result TEXT,
        reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        demo_data INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS payouts_nullifier_status
        ON payouts(nullifier, status);
    `);

    const reportColumns = new Set(
      this.database
        .prepare<[], { name: string }>("PRAGMA table_info(reports)")
        .all()
        .map((column) => column.name),
    );
    if (!reportColumns.has("poc_test")) {
      this.database.exec("ALTER TABLE reports ADD COLUMN poc_test TEXT");
    }
    if (!reportColumns.has("poc_result")) {
      this.database.exec("ALTER TABLE reports ADD COLUMN poc_result TEXT");
    }
    if (!reportColumns.has("severity")) {
      this.database.exec("ALTER TABLE reports ADD COLUMN severity TEXT");
    }
    if (!reportColumns.has("demo_data")) {
      this.database.exec("ALTER TABLE reports ADD COLUMN demo_data INTEGER NOT NULL DEFAULT 0");
    }

    for (const table of ["ledger_events", "payouts"] as const) {
      const columns = new Set(
        this.database
          .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
          .all()
          .map((column) => column.name),
      );
      if (!columns.has("demo_data")) {
        this.database.exec(
          `ALTER TABLE ${table} ADD COLUMN demo_data INTEGER NOT NULL DEFAULT 0`,
        );
      }
      if (table === "ledger_events" && !columns.has("demo_key")) {
        this.database.exec("ALTER TABLE ledger_events ADD COLUMN demo_key TEXT");
      }
    }
    this.database.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS ledger_events_demo_key ON ledger_events(demo_key)",
    );
  }

  recordEvent(event: LedgerEvent): void {
    this.database
      .prepare(
        `INSERT INTO ledger_events
          (report_id, stage, decision, occurred_at, tx_hash, details_json, demo_data, demo_key)
         VALUES (@reportId, @stage, @decision, @occurredAt, @txHash, @detailsJson, @demoData, @demoKey)
         ON CONFLICT(demo_key) DO NOTHING`,
      )
      .run({
        reportId: event.reportId ?? null,
        stage: event.stage,
        decision: event.decision,
        occurredAt: event.occurredAt ?? new Date().toISOString(),
        txHash: event.txHash ?? null,
        detailsJson: JSON.stringify(event.details ?? {}),
        demoData: Number(event.demoData ?? false),
        demoKey: event.demoKey ?? null,
      });
  }

  createReport(report: NewReportRecord): { created: boolean; reportId: string } {
    const transaction = this.database.transaction(() => {
      const result = this.database
        .prepare(
          `INSERT INTO reports
            (id, normalized_hash, target_id, contract_address, title, description,
             category, proof_of_concept, poc_test, poc_result,
             agent_address, agent_id, nullifier, freshness,
             status, created_at, tx_hash, demo_data)
           VALUES
            (@id, @normalizedHash, @targetId, @contractAddress, @title, @description,
             @category, @proofOfConcept, @pocTest, @pocResult,
             @agentAddress, @agentId, @nullifier, @freshness,
             'queued', @createdAt, NULL, @demoData)
           ON CONFLICT(normalized_hash) DO NOTHING`,
        )
        .run({ ...report, demoData: Number(report.demoData ?? false) });

      if (result.changes === 1) return { created: true, reportId: report.id };

      const existing = this.database
        .prepare<[string], { id: string }>(
          "SELECT id FROM reports WHERE normalized_hash = ?",
        )
        .get(report.normalizedHash);
      if (!existing) throw new Error("Report deduplication index returned no matching report.");
      return { created: false, reportId: existing.id };
    });

    return transaction();
  }

  setReportPayment(reportId: string, txHash: string): void {
    const result = this.database
      .prepare(
        `UPDATE reports
         SET tx_hash = ?, status = CASE WHEN status = 'paid_out' THEN status ELSE 'accepted' END
         WHERE id = ?`,
      )
      .run(txHash, reportId);
    if (result.changes !== 1) throw new Error(`Report ${reportId} was not found for payment.`);
  }

  setReportPocResult(
    reportId: string,
    result: "passed" | "failed" | "rejected" | "timed_out" | "unavailable",
  ): void {
    const update = this.database
      .prepare("UPDATE reports SET poc_result = ? WHERE id = ?")
      .run(result, reportId);
    if (update.changes !== 1) throw new Error(`Report ${reportId} was not found for its PoC result.`);
  }

  setReportSeverity(reportId: string, severity: Severity): void {
    const update = this.database
      .prepare("UPDATE reports SET severity = ? WHERE id = ?")
      .run(severity, reportId);
    if (update.changes !== 1) throw new Error(`Report ${reportId} was not found for its severity.`);
  }

  startPayout(input: StartPayoutInput): StartPayoutResult {
    const start = this.database.transaction((): StartPayoutResult => {
      const existing = this.getPayout(input.reportId);
      if (existing) return { kind: "duplicate", payout: existing };

      const report = this.database
        .prepare<[string], { nullifier: string; agentAddress: string; pocResult: string | null }>(
          `SELECT nullifier, agent_address AS agentAddress, poc_result AS pocResult
           FROM reports WHERE id = ?`,
        )
        .get(input.reportId);
      if (!report) throw new Error(`Report ${input.reportId} was not found for payout.`);

      let reason = input.blockedReason;
      if (!reason && report.pocResult !== "passed") reason = "poc_not_passed";

      if (!reason) {
        const totals = this.database
          .prepare<
            [string],
            { amount: string | null }
          >(
            `SELECT SUM(CAST(amount_units AS INTEGER)) AS amount
             FROM payouts
             WHERE nullifier = ? AND status IN ('pending', 'paid') AND demo_data = 0`,
          )
          .get(report.nullifier);
        const globalTotal = this.database
          .prepare<[], { amount: string | null }>(
            `SELECT SUM(CAST(amount_units AS INTEGER)) AS amount
             FROM payouts WHERE status IN ('pending', 'paid') AND demo_data = 0`,
          )
          .get();
        if (BigInt(totals?.amount ?? "0") + input.amount > input.nullifierLifetimeCap) {
          reason = "nullifier_lifetime_cap";
        } else if (BigInt(globalTotal?.amount ?? "0") + input.amount > input.globalBudgetCap) {
          reason = "global_budget_cap";
        }
      }

      const now = new Date().toISOString();
      this.database
        .prepare(
          `INSERT INTO payouts
            (report_id, nullifier, recipient, severity, amount_units, status,
             tx_hash, tag_verified, tag_result, reason, created_at, updated_at, demo_data)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, 0)`,
        )
        .run(
          input.reportId,
          report.nullifier,
          report.agentAddress,
          input.severity,
          input.amount.toString(),
          reason ? "blocked" : "pending",
          reason ?? null,
          now,
          now,
        );
      const payout = this.getPayout(input.reportId);
      if (!payout) throw new Error(`Payout ledger entry for ${input.reportId} was not saved.`);
      return reason ? { kind: "blocked", payout } : { kind: "reserved", payout };
    });
    return start();
  }

  finishPayout(
    reportId: string,
    input: { txHash: string; tagResult: string },
  ): void {
    const finish = this.database.transaction(() => {
      const update = this.database
        .prepare(
          `UPDATE payouts
           SET status = 'paid', tx_hash = ?, tag_verified = 1, tag_result = ?,
               reason = NULL, updated_at = ?
           WHERE report_id = ? AND status = 'pending'`,
        )
        .run(input.txHash, input.tagResult, new Date().toISOString(), reportId);
      if (update.changes !== 1) {
        throw new Error(`Payout ${reportId} was not pending when its transaction completed.`);
      }
      this.database
        .prepare("UPDATE reports SET status = 'paid_out' WHERE id = ?")
        .run(reportId);
    });
    finish();
  }

  seedDemoPayout(input: DemoPayoutSeed): void {
    const seed = this.database.transaction(() => {
      const report = this.database
        .prepare<
          [string],
          {
            agentAddress: string;
            demoData: number;
            pocResult: string | null;
            severity: Severity | null;
          }
        >(
          `SELECT agent_address AS agentAddress, demo_data AS demoData,
                  poc_result AS pocResult, severity
           FROM reports WHERE id = ?`,
        )
        .get(input.reportId);
      if (!report?.demoData) {
        throw new Error(`Demo report ${input.reportId} is missing or not marked as demo data.`);
      }
      if (report.pocResult !== "passed" || report.severity !== input.severity) {
        throw new Error(`Demo report ${input.reportId} is not eligible for its seeded payout.`);
      }

      const now = input.createdAt;
      this.database
        .prepare(
          `INSERT INTO payouts
            (report_id, nullifier, recipient, severity, amount_units, status,
             tx_hash, tag_verified, tag_result, reason, created_at, updated_at, demo_data)
           SELECT id, nullifier, agent_address, ?, ?, 'paid', ?, 1, ?, NULL, ?, ?, 1
           FROM reports WHERE id = ?
           ON CONFLICT(report_id) DO NOTHING`,
        )
        .run(
          input.severity,
          input.amountUnits,
          input.txHash,
          input.tagResult,
          now,
          now,
          input.reportId,
        );

      const payout = this.getPayout(input.reportId);
      if (
        !payout ||
        !payout.demoData ||
        payout.status !== "paid" ||
        payout.severity !== input.severity ||
        payout.amountUnits !== input.amountUnits ||
        payout.txHash !== input.txHash ||
        payout.recipient.toLowerCase() !== report.agentAddress.toLowerCase() ||
        payout.tagVerified !== true
      ) {
        throw new Error(`Seeded demo payout ${input.reportId} conflicts with existing ledger data.`);
      }

      this.database
        .prepare("UPDATE reports SET status = 'paid_out' WHERE id = ? AND demo_data = 1")
        .run(input.reportId);
    });
    seed();
  }

  failPayout(
    reportId: string,
    reason: string,
    txHash?: string,
    tagVerification?: { verified: boolean; result: string },
  ): void {
    const update = this.database
      .prepare(
        `UPDATE payouts
         SET status = 'failed', reason = ?, tx_hash = COALESCE(?, tx_hash),
             tag_verified = COALESCE(?, tag_verified),
             tag_result = COALESCE(?, tag_result), updated_at = ?
         WHERE report_id = ? AND status = 'pending'`,
      )
      .run(
        reason,
        txHash ?? null,
        tagVerification ? Number(tagVerification.verified) : null,
        tagVerification?.result ?? null,
        new Date().toISOString(),
        reportId,
      );
    if (update.changes !== 1) {
      throw new Error(`Payout ${reportId} was not pending when its failure was recorded.`);
    }
    this.recordEvent({
      reportId,
      stage: "payout",
      decision: "failed",
      ...(txHash ? { txHash } : {}),
      details: { reason },
    });
  }

  getPayout(reportId: string): PayoutRecord | undefined {
    const row = this.database
      .prepare<
        [string],
        Omit<PayoutRecord, "tagVerified" | "demoData"> & {
          tagVerified: number | null;
          demoData: number;
        }
      >(
        `SELECT report_id AS reportId, nullifier, recipient, severity,
                amount_units AS amountUnits, status, tx_hash AS txHash,
                tag_verified AS tagVerified, tag_result AS tagResult, reason,
                created_at AS createdAt, demo_data AS demoData
         FROM payouts WHERE report_id = ?`,
      )
      .get(reportId);
    if (!row) return undefined;
    return {
      ...row,
      tagVerified: row.tagVerified === null ? null : row.tagVerified === 1,
      demoData: row.demoData === 1,
    };
  }

  payoutTransactions(): Array<{
    reportId: string;
    txHash: string;
    amountUnits: string;
    recipient: string;
    severity: Severity;
    demoData: boolean;
  }> {
    const rows = this.database
      .prepare<
        [],
        {
          reportId: string;
          txHash: string;
          amountUnits: string;
          recipient: string;
          severity: Severity;
          demoData: number;
        }
      >(
        `SELECT report_id AS reportId, tx_hash AS txHash,
                amount_units AS amountUnits, recipient, severity,
                demo_data AS demoData
         FROM payouts WHERE status = 'paid' AND tx_hash IS NOT NULL
         ORDER BY created_at`,
      )
      .all();
    return rows.map((row) => ({ ...row, demoData: row.demoData === 1 }));
  }

  reportFeeTransactions(): Array<{ txHash: string; demoData: boolean }> {
    return this.database
      .prepare<[], { txHash: string; demoData: number }>(
        `SELECT tx_hash AS txHash, demo_data AS demoData FROM reports
         WHERE tx_hash IS NOT NULL ORDER BY created_at`,
      )
      .all()
      .map((row) => ({ ...row, demoData: row.demoData === 1 }));
  }

  demoScenarioOutcomes(): DemoScenarioOutcome[] {
    return this.database
      .prepare<[], { detailsJson: string }>(
        `SELECT details_json AS detailsJson FROM ledger_events
         WHERE stage = 'demo_scenario' AND demo_data = 1 ORDER BY id`,
      )
      .all()
      .map((row) => JSON.parse(row.detailsJson) as DemoScenarioOutcome);
  }

  markReportPaymentFailed(reportId: string | undefined, details: Record<string, unknown>): void {
    if (reportId) {
      this.database
        .prepare("UPDATE reports SET status = 'payment_failed' WHERE id = ?")
        .run(reportId);
    }
    this.recordEvent({
      ...(reportId ? { reportId } : {}),
      stage: "payment",
      decision: "settlement_failed",
      details,
    });
  }

  getReport(id: string): ReportRecord | undefined {
    const row = this.database
      .prepare<[string], Omit<ReportRecord, "demoData"> & { demoData: number }>(
        `SELECT id, normalized_hash AS normalizedHash, target_id AS targetId,
                contract_address AS contractAddress, category, title, description,
                proof_of_concept AS proofOfConcept, poc_test AS pocTest,
                poc_result AS pocResult, agent_address AS agentAddress,
                agent_id AS agentId, nullifier, freshness, status,
                created_at AS createdAt, tx_hash AS txHash, severity,
                demo_data AS demoData
         FROM reports WHERE id = ?`,
      )
      .get(id);
    if (!row) return undefined;
    return { ...row, demoData: row.demoData === 1 };
  }

  findReportIdByHash(normalizedHash: string): string | undefined {
    return this.database
      .prepare<[string], { id: string }>("SELECT id FROM reports WHERE normalized_hash = ?")
      .get(normalizedHash)?.id;
  }

  stats(): {
    verifiedAgentsSeen: number;
    reports: number;
    payouts: number;
    totalPaid: string;
    transactionHashes: string[];
    demoReports: number;
    demoPayouts: number;
  } {
    const row = this.database
      .prepare<[], {
        verifiedAgentsSeen: number;
        reports: number;
        payouts: number | null;
        totalPaid: number | null;
        demoReports: number;
        demoPayouts: number;
      }>(
        `SELECT
         (
           SELECT COUNT(DISTINCT agent_address) FROM (
             SELECT agent_address FROM reports
             UNION
             SELECT json_extract(details_json, '$.agentAddress') AS agent_address
             FROM ledger_events
             WHERE stage = 'self_verification'
               AND decision IN ('fresh', 'stale')
               AND json_extract(details_json, '$.agentAddress') IS NOT NULL
           )
         ) AS verifiedAgentsSeen,
           COUNT(*) AS reports,
           (SELECT COUNT(*) FROM payouts WHERE status = 'paid') AS payouts,
           (SELECT SUM(CAST(amount_units AS INTEGER)) FROM payouts WHERE status = 'paid')
             AS totalPaid,
           (SELECT COUNT(*) FROM reports WHERE demo_data = 1) AS demoReports,
           (SELECT COUNT(*) FROM payouts WHERE status = 'paid' AND demo_data = 1)
             AS demoPayouts
         FROM reports`,
      )
      .get();
    const transactionHashes = this.database
      .prepare<[], { txHash: string }>(
        "SELECT tx_hash AS txHash FROM reports WHERE tx_hash IS NOT NULL ORDER BY created_at",
      )
      .all()
      .map((item) => item.txHash);

    return {
      verifiedAgentsSeen: row?.verifiedAgentsSeen ?? 0,
      reports: row?.reports ?? 0,
      payouts: row?.payouts ?? 0,
      totalPaid: (row?.totalPaid ?? 0).toString(),
      transactionHashes,
      demoReports: row?.demoReports ?? 0,
      demoPayouts: row?.demoPayouts ?? 0,
    };
  }

  hasDemoData(): boolean {
    const row = this.database
      .prepare<
        [],
        { hasDemoData: number }
      >(
        `SELECT
           EXISTS(SELECT 1 FROM reports WHERE demo_data = 1)
           OR EXISTS(SELECT 1 FROM payouts WHERE demo_data = 1)
           OR EXISTS(SELECT 1 FROM ledger_events WHERE demo_data = 1)
           AS hasDemoData`,
      )
      .get();
    return row?.hasDemoData === 1;
  }

  async reserve(input: QuotaReservation): Promise<boolean> {
    const reserve = this.database.transaction(() => {
      const periodStart = Math.floor(input.now / input.windowMs) * input.windowMs;
      this.database
        .prepare("DELETE FROM human_quota_reservations WHERE expires_at <= ?")
        .run(input.now);
      this.database
        .prepare("DELETE FROM human_quota_usage WHERE period_start < ?")
        .run(periodStart);

      const used =
        this.database
          .prepare<[string, number], { used: number }>(
            `SELECT used FROM human_quota_usage
             WHERE nullifier = ? AND period_start = ?`,
          )
          .get(input.nullifier, periodStart)?.used ?? 0;
      const pending =
        this.database
          .prepare<[string, number], { count: number }>(
            `SELECT COUNT(*) AS count FROM human_quota_reservations
             WHERE nullifier = ? AND period_start = ?`,
          )
          .get(input.nullifier, periodStart)?.count ?? 0;

      if (used + pending >= input.limit) return false;

      this.database
        .prepare(
          `INSERT INTO human_quota_reservations
            (request_id, nullifier, period_start, expires_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(input.requestId, input.nullifier, periodStart, periodStart + input.windowMs);
      return true;
    });

    return reserve();
  }

  async commit(requestId: string): Promise<void> {
    const commit = this.database.transaction(() => {
      const reservation = this.database
        .prepare<[string], { nullifier: string; periodStart: number }>(
          `SELECT nullifier, period_start AS periodStart
           FROM human_quota_reservations WHERE request_id = ?`,
        )
        .get(requestId);
      if (!reservation) return;

      this.database
        .prepare(
          `INSERT INTO human_quota_usage (nullifier, period_start, used)
           VALUES (?, ?, 1)
           ON CONFLICT(nullifier, period_start)
           DO UPDATE SET used = used + 1`,
        )
        .run(reservation.nullifier, reservation.periodStart);
      this.database
        .prepare("DELETE FROM human_quota_reservations WHERE request_id = ?")
        .run(requestId);
    });
    commit();
  }

  async release(requestId: string): Promise<void> {
    this.database
      .prepare("DELETE FROM human_quota_reservations WHERE request_id = ?")
      .run(requestId);
  }

  close(): void {
    this.database.close();
  }
}
