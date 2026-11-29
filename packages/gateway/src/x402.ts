import { decodePaymentResponseHeader } from "@x402/core/http";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware } from "@x402/hono";
import { getAddress, parseUnits } from "viem";
import { getNetworkConfig } from "./config.js";

export function createX402SellerMiddleware() {
  const config = getNetworkConfig();
  const apiKey = process.env.X402_API_KEY?.trim();
  const payToAddress = process.env.PAY_TO_ADDRESS?.trim();

  if (!apiKey) throw new Error("X402_API_KEY is empty or not set.");
  if (!payToAddress) throw new Error("PAY_TO_ADDRESS is empty or not set.");

  let payTo: `0x${string}`;
  try {
    payTo = getAddress(payToAddress);
  } catch {
    throw new Error("PAY_TO_ADDRESS is not a valid EVM address.");
  }
  const price = process.env.REPORT_FEE_USDC?.trim() || "0.01";
  const amount = parseUnits(price, config.paymentToken.decimals);
  if (amount <= 0n) throw new Error("REPORT_FEE_USDC must be greater than zero.");

  const facilitator = new HTTPFacilitatorClient({
    url: config.facilitatorUrl,
    createAuthHeaders: async () => {
      const headers = { "X-API-Key": apiKey };
      return { verify: headers, settle: headers, supported: headers };
    },
  });
  const server = new x402ResourceServer(facilitator);
  server.register("eip155:*", new ExactEvmScheme());

  const routes = {
    "POST /v1/reports": {
      accepts: [
        {
          scheme: "exact",
          network: config.x402Network,
          payTo,
          price: {
            amount: amount.toString(),
            asset: getAddress(config.paymentToken.address),
            extra: {
              name: config.paymentToken.name,
              version: config.paymentToken.version,
            },
          },
        },
      ],
      description: "Submit a report to the BountyGate desk.",
    },
  };

  return paymentMiddleware(routes, server);
}

export function readX402Settlement(response: Response) {
  const header =
    response.headers.get("payment-response") ?? response.headers.get("x-payment-response");
  return header ? decodePaymentResponseHeader(header) : null;
}

export function isX402SettlementSuccessful(response: Response): boolean {
  return readX402Settlement(response)?.success === true;
}
