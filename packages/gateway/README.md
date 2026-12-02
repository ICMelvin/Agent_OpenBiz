# @bountygate/gateway

Self Agent ID request verification, nullifier-keyed limits, Celo x402 seller
middleware, and the attributed viem wallet chokepoint used by BountyGate.

## Install

```sh
npm install @bountygate/gateway
```

The package requires Node.js 20 or newer and is published as ESM with TypeScript
declarations. Chain selection defaults to Celo Sepolia; set `NETWORK=mainnet`
only after completing the repository's mainnet readiness checks.

## Self gate

`selfAgentGate()` verifies the Self signature against the exact raw request
body using `@selfxyz/agent-sdk`. Fresh Self proofs use full limits, expired
proofs from Self's provider use reduced limits, and invalid/unverified
signatures are rejected before the x402 middleware. RPC errors fail closed.

The verifier keeps its registry agent-count ceiling effectively non-blocking
while still fetching the human nullifier. The application quota store groups
requests by that nullifier, so a second agent for the same human shares the
same daily cap.

```ts
const app = new Hono<SelfGateEnvironment>();
app.post(
  "/v1/reports",
  selfAgentGate(createSelfAgentVerifier()),
  humanQuota(ledger, {
    freshLimit: 10,
    staleLimit: 1,
    windowMs: 86_400_000,
  }),
  createX402SellerMiddleware(),
  handler,
);
```

The route order is important: authenticate and reserve quota before the
payment middleware. The x402 v2 Hono middleware verifies payment before calling
the handler and settles only after a successful handler response. Failed or
unpaid requests release their quota reservation.

## x402 configuration

`NETWORK` is `sepolia` by default and selects all chain-specific values from
`src/config.ts`. Set `X402_API_KEY` and `PAY_TO_ADDRESS` in the ignored `.env`.
The facilitator key is sent only in server-side facilitator request headers.
The report fee defaults to 0.01 USDC and is converted using the configured
token's six decimals and EIP-712 domain.

## Tagged transactions

Use `TaggedWallet.fromEnv()` and its `sendTagged()` method for transactions
signed by this service. It requires `ATTRIBUTION_TAG`, appends the tag through
`@celo/attribution-tags`, and checks the mined transaction with `verifyTx()`.
Do not create another wallet client for application transactions.

The hosted Celo facilitator does not yet emit Schema 2 attribution tags, so its
x402 settlement transactions are not tagged by this package.

## License

MIT. See [LICENSE](./LICENSE).
