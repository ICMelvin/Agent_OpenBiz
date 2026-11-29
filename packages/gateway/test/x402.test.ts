import { describe, expect, it } from "vitest";
import { readX402Settlement } from "../src/x402.js";

const transactionHash = `0x${"a".repeat(64)}`;
const encodedSettlement = Buffer.from(
  JSON.stringify({
    success: true,
    transaction: transactionHash,
    network: "eip155:11142220",
  }),
).toString("base64");

describe("x402 settlement response", () => {
  it.each(["payment-response", "x-payment-response"])(
    "reads the %s header",
    (headerName) => {
      const response = new Response(null, {
        headers: { [headerName]: encodedSettlement },
      });

      expect(readX402Settlement(response)).toMatchObject({
        success: true,
        transaction: transactionHash,
      });
    },
  );
});
