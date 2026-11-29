import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import type { ProofFreshness, SelfGateEnvironment } from "./self-gate.js";

export interface QuotaReservation {
  requestId: string;
  nullifier: string;
  limit: number;
  windowMs: number;
  now: number;
}

export interface HumanQuotaStore {
  reserve(input: QuotaReservation): Promise<boolean>;
  commit(requestId: string): Promise<void>;
  release(requestId: string): Promise<void>;
}

export interface HumanQuotaPolicy {
  freshLimit: number;
  staleLimit: number;
  windowMs: number;
  isPaymentSettled?: (response: Response) => boolean;
  onDecision?: (decision: HumanQuotaDecision) => void | Promise<void>;
  onPaymentResponse?: (observation: HumanPaymentObservation) => void | Promise<void>;
}

export interface HumanQuotaDecision {
  decision: "rate_limited" | "reserved" | "settled" | "unpaid";
  requestId: string;
  nullifier: string;
  freshness: ProofFreshness;
  reportId?: string;
  responseStatus?: number;
}

export interface HumanPaymentObservation {
  response: Response;
  requestId: string;
  nullifier: string;
  freshness: ProofFreshness;
  reportId?: string;
}

interface Usage {
  used: number;
  periodStart: number;
}

interface PendingReservation {
  nullifier: string;
  periodStart: number;
  expiresAt: number;
}

export class InMemoryHumanQuotaStore implements HumanQuotaStore {
  private readonly usage = new Map<string, Usage>();
  private readonly pending = new Map<string, PendingReservation>();

  async reserve(input: QuotaReservation): Promise<boolean> {
    const periodStart = Math.floor(input.now / input.windowMs) * input.windowMs;
    const key = `${input.nullifier}:${periodStart}`;

    for (const [usageKey, usage] of this.usage) {
      if (usage.periodStart < periodStart) this.usage.delete(usageKey);
    }
    for (const [requestId, reservation] of this.pending) {
      if (reservation.expiresAt <= input.now) this.pending.delete(requestId);
    }

    const current = this.usage.get(key);
    const used = current?.periodStart === periodStart ? current.used : 0;
    const pendingCount = [...this.pending.values()].filter(
      (reservation) =>
        reservation.nullifier === input.nullifier &&
        reservation.periodStart === periodStart,
    ).length;

    if (used + pendingCount >= input.limit) return false;

    this.pending.set(input.requestId, {
      nullifier: input.nullifier,
      periodStart,
      expiresAt: periodStart + input.windowMs,
    });
    return true;
  }

  async commit(requestId: string): Promise<void> {
    const reservation = this.pending.get(requestId);
    if (!reservation) return;

    const key = `${reservation.nullifier}:${reservation.periodStart}`;
    const current = this.usage.get(key);
    this.usage.set(key, {
      periodStart: reservation.periodStart,
      used: (current?.used ?? 0) + 1,
    });
    this.pending.delete(requestId);
  }

  async release(requestId: string): Promise<void> {
    this.pending.delete(requestId);
  }
}

export function humanQuota(
  store: HumanQuotaStore,
  policy: HumanQuotaPolicy,
  now: () => number = Date.now,
): MiddlewareHandler<SelfGateEnvironment> {
  return async (context, next) => {
    const identity = context.get("selfAgent");
    const requestId = randomUUID();
    const limit = identity.freshness === "fresh" ? policy.freshLimit : policy.staleLimit;
    const reserved = await store.reserve({
      requestId,
      nullifier: identity.nullifier.toString(),
      limit,
      windowMs: policy.windowMs,
      now: now(),
    });

    if (!reserved) {
      await policy.onDecision?.({
        decision: "rate_limited",
        requestId,
        nullifier: identity.nullifier.toString(),
        freshness: identity.freshness,
        ...(context.get("reportId") ? { reportId: context.get("reportId") } : {}),
      });
      return context.json(
        { error: "The human-nullifier request limit has been reached." },
        429,
      );
    }

    try {
      await policy.onDecision?.({
        decision: "reserved",
        requestId,
        nullifier: identity.nullifier.toString(),
        freshness: identity.freshness,
        ...(context.get("reportId") ? { reportId: context.get("reportId") } : {}),
      });
      await next();
      const paymentSettled =
        policy.isPaymentSettled?.(context.res) ??
        (context.res.headers.has("payment-response") ||
          context.res.headers.has("x-payment-response"));
      const reportId = context.get("reportId");
      if (paymentSettled) {
        await store.commit(requestId);
        await policy.onDecision?.({
          decision: "settled",
          requestId,
          nullifier: identity.nullifier.toString(),
          freshness: identity.freshness,
          ...(reportId ? { reportId } : {}),
          responseStatus: context.res.status,
        });
      } else {
        await store.release(requestId);
        await policy.onDecision?.({
          decision: "unpaid",
          requestId,
          nullifier: identity.nullifier.toString(),
          freshness: identity.freshness,
          ...(reportId ? { reportId } : {}),
          responseStatus: context.res.status,
        });
      }
      await policy.onPaymentResponse?.({
        response: context.res,
        requestId,
        nullifier: identity.nullifier.toString(),
        freshness: identity.freshness,
        ...(reportId ? { reportId } : {}),
      });
    } catch (error) {
      await store.release(requestId);
      throw error;
    }
  };
}
