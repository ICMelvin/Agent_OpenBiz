import { describe, expect, it } from "vitest";
import { createHunterClient, type SignedRequest } from "../src/client.js";
import { getHunterCredentials } from "../src/config.js";

describe("hunter request signing", () => {
  it("signs the exact POST body before sending it", async () => {
    const credentials = getHunterCredentials({
      NETWORK: "sepolia",
      HUNTER_TESTNET_PRIVATE_KEY: `0x${"1".repeat(64)}`,
    });
    let capturedRequest: Request | undefined;
    let capturedSignature: SignedRequest | undefined;
    const client = createHunterClient({
      privateKey: credentials.privateKey,
      network: credentials.network,
      baseFetch: async (input, init) => {
        capturedRequest = new Request(input, init);
        return new Response(null, { status: 200 });
      },
      onSignedRequest: (request) => {
        capturedSignature = request;
      },
    });

    const response = await client.fetchWithPayment("https://desk.example/v1/reports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"stable":true}',
    });

    expect(response.status).toBe(200);
    expect(capturedSignature?.body).toBe('{"stable":true}');
    expect(capturedRequest?.headers.get("x-self-agent-signature")).toBeTruthy();
    expect(capturedRequest?.headers.get("x-self-agent-timestamp")).toBeTruthy();
    expect(await capturedRequest?.text()).toBe('{"stable":true}');
  });

  it("uses a unique SDK timestamp for each immediate request", async () => {
    const credentials = getHunterCredentials({
      NETWORK: "sepolia",
      HUNTER_TESTNET_PRIVATE_KEY: `0x${"1".repeat(64)}`,
    });
    const timestamps: string[] = [];
    const client = createHunterClient({
      privateKey: credentials.privateKey,
      network: credentials.network,
      baseFetch: async () => new Response(null, { status: 200 }),
      onSignedRequest: (request) => {
        timestamps.push(request.headers["x-self-agent-timestamp"] ?? "");
      },
    });

    await Promise.all([
      client.fetchWithPayment("https://desk.example/first"),
      client.fetchWithPayment("https://desk.example/second"),
    ]);

    expect(timestamps).toHaveLength(2);
    expect(timestamps[0]).not.toBe(timestamps[1]);
  });
});
