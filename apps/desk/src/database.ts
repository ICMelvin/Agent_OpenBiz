import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import type { HumanQuotaStore, QuotaReservation } from "@bountygate/gateway";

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
}

export interface ReportRecord extends NewReportRecord {
  status: string;
  txHash: string | null;
}

export interface LedgerEvent {
  reportId?: string;
  stage: string;
  decision: string;
  txHash?: string;
  details?: Record<string, unknown>;
  occurredAt?: string;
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
        tx_hash TEXT
      );
      CREATE TABLE IF NOT EXISTS ledger_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        report_id TEXT REFERENCES reports(id),
        stage TEXT NOT NULL,
        decision TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        tx_hash TEXT,
        details_json TEXT NOT NULL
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
  }

  recordEvent(event: LedgerEvent): void {
    this.database
      .prepare(
        `INSERT INTO ledger_events
          (report_id, stage, decision, occurred_at, tx_hash, details_json)
         VALUES (@reportId, @stage, @decision, @occurredAt, @txHash, @detailsJson)`,
      )
      .run({
        reportId: event.reportId ?? null,
        stage: event.stage,
        decision: event.decision,
        occurredAt: event.occurredAt ?? new Date().toISOString(),
        txHash: event.txHash ?? null,
        detailsJson: JSON.stringify(event.details ?? {}),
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
             status, created_at, tx_hash)
           VALUES
            (@id, @normalizedHash, @targetId, @contractAddress, @title, @description,
             @category, @proofOfConcept, @pocTest, @pocResult,
             @agentAddress, @agentId, @nullifier, @freshness,
             'queued', @createdAt, NULL)
           ON CONFLICT(normalized_hash) DO NOTHING`,
        )
        .run(report);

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
      .prepare("UPDATE reports SET tx_hash = ?, status = 'accepted' WHERE id = ?")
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
      .prepare<[string], ReportRecord>(
        `SELECT id, normalized_hash AS normalizedHash, target_id AS targetId,
                contract_address AS contractAddress, category, title, description,
                proof_of_concept AS proofOfConcept, poc_test AS pocTest,
                poc_result AS pocResult, agent_address AS agentAddress,
                agent_id AS agentId, nullifier, freshness, status,
                created_at AS createdAt, tx_hash AS txHash
         FROM reports WHERE id = ?`,
      )
      .get(id);
    return row;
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
    transactionHashes: string[];
  } {
    const row = this.database
      .prepare<[], {
        verifiedAgentsSeen: number;
        reports: number;
        payouts: number | null;
      }>(
        `SELECT
           COUNT(DISTINCT agent_address) AS verifiedAgentsSeen,
           COUNT(*) AS reports,
           SUM(CASE WHEN status = 'paid_out' THEN 1 ELSE 0 END) AS payouts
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
      transactionHashes,
    };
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
