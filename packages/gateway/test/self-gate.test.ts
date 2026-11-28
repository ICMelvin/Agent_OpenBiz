import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  humanQuota,
  InMemoryHumanQuotaStore,
  selfAgentGate,
  type SelfGateEnvironment,
  type SelfVerifier,
} from "../src/index.js";
import type { VerificationResult } from "@selfxyz/agent-sdk";

const signedBody = '{ "report": "raw bytes matter" }';
const validIdentity = {
  valid: true,
  agentAddress: "0x0000000000000000000000000000000000000001",
  agentKey: `0x${"1".repeat(64)}`,
  agentId: 7n,
  agentCount: 2n,
  nullifier: 99n,
} satisfies VerificationResult;

function verifierFor(result: VerificationResult): SelfVerifier {
  return {
    verify: vi.fn(async (request) => {
      expect(request.body).toBe(signedBody);
      return result;
    }),
    isSelfProvider: vi.fn(async () => true),
  };
}

function createReportApp(
  result: VerificationResult,
  limits: { freshLimit: number; staleLimit: number },
  onPayment: () => void = () => undefined,
) {
  const app = new Hono<SelfGateEnvironment>();
  const store = new InMemoryHumanQuotaStore();

  app.post(
    "/v1/reports",
    selfAgentGate(verifierFor(result)),
    humanQuota(
      store,
      {
        ...limits,
        windowMs: 86_400_000,
        isPaymentSettled: () => true,
      },
    ),
    (context) => {
      onPayment();
      context.header("x-payment-response", "unit-test-settlement");
      return context.json({ ok: true });
    },
  );

  return app;
}

function signedRequest() {
  return new Request("http://desk.test/v1/reports", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-self-agent-signature": "fixture-signature",
      "x-self-agent-timestamp": "1700000000000",
    },
    body: signedBody,
  });
}

describe("Self Agent ID gate", () => {
  it("rejects an unverified request before payment or work", async () => {
    const payment = vi.fn();
    const app = createReportApp(
      {
        valid: false,
        agentAddress: "0x0000000000000000000000000000000000000000",
        agentKey: `0x${"0".repeat(64)}`,
        agentId: 0n,
        agentCount: 0n,
        nullifier: 0n,
        error: "Agent not verified on-chain",
      },
      { freshLimit: 5, staleLimit: 1 },
      payment,
    );

    const response = await app.request(signedRequest());

    expect(response.status).toBe(403);
    expect(payment).not.toHaveBeenCalled();
  });

  it("allows a verified fresh proof", async () => {
    const app = createReportApp(validIdentity, { freshLimit: 5, staleLimit: 1 });
    const response = await app.request(signedRequest());

    expect(response.status).toBe(200);
  });

  it("applies the reduced quota to stale proofs", async () => {
    const staleIdentity: VerificationResult = {
      ...validIdentity,
      valid: false,
      error: "Agent's human proof has expired",
    };
    const app = createReportApp(staleIdentity, { freshLimit: 5, staleLimit: 1 });

    const first = await app.request(signedRequest());
    const second = await app.request(signedRequest());

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
  });

  it("shares the quota between agents with the same human nullifier", async () => {
    const store = new InMemoryHumanQuotaStore();
    const app = new Hono<SelfGateEnvironment>();
    let verification = validIdentity;

    app.post(
      "/v1/reports",
      selfAgentGate({
        verify: async () => verification,
        isSelfProvider: async () => true,
      }),
      humanQuota(store, {
        freshLimit: 1,
        staleLimit: 1,
        windowMs: 86_400_000,
        isPaymentSettled: () => true,
      }),
      (context) => {
        context.header("x-payment-response", "unit-test-settlement");
        return context.json({ ok: true });
      },
    );

    const first = await app.request(signedRequest());
    verification = {
      ...validIdentity,
      agentAddress: "0x0000000000000000000000000000000000000002",
      agentKey: `0x${"2".repeat(64)}`,
    };
    const second = await app.request(signedRequest());

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
  });
});
