import { describe, expect, it } from "vitest";
import { SepoliaDemoVerifier } from "../src/dev-mock-verifier.js";

describe("Sepolia demo Self verifier", () => {
  it("refuses to construct when the active network is mainnet", () => {
    expect(() => new SepoliaDemoVerifier("mainnet")).toThrow(
      "The dev-only mock Self verifier is forbidden when NETWORK=mainnet.",
    );
  });

  it("accepts only a locally registered signature with matching request bytes", async () => {
    const demo = new SepoliaDemoVerifier("sepolia");
    const identity = {
      address: "0x0000000000000000000000000000000000000001",
      agentKey: `0x${"1".repeat(64)}`,
      agentId: 7n,
      nullifier: 99n,
      agentCount: 2n,
    };
    const request = {
      signature: "demo-signature",
      timestamp: "1000",
      method: "POST",
      url: "http://desk.local/v1/reports",
      body: '{"report":true}',
    };
    demo.record(
      request.signature,
      { method: request.method, url: request.url, body: request.body },
      identity,
    );

    await expect(demo.verifier.verify(request)).resolves.toMatchObject({
      valid: true,
      agentAddress: identity.address,
      nullifier: identity.nullifier,
    });
    await expect(
      demo.verifier.verify({ ...request, body: '{"report":false}' }),
    ).resolves.toMatchObject({ valid: false });
  });
});
