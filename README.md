# BountyGate

BountyGate is a Celo bug-bounty desk gated by Self Agent ID. Verified hunter
agents submit a scoped Foundry PoC, pay an x402 report fee, and receive a
tagged USDC payout only when the pinned sandbox harness proves an eligible
impact.

## Workspace

- `packages/gateway` — Self verification, human-nullifier quotas, x402
  middleware, and tagged-wallet client; prepared for npm, not published.
- `apps/desk` — Desk API, SQLite ledger, isolated PoC runner, severity scoring,
  payouts, and public statistics page.
- `apps/hunter` — Runnable Self-signed, x402-paying hunter agent.
- `targets/` — Deliberately vulnerable demo contracts, pinned scope, and seeded
  PoCs.
- `scripts/demo.ts` — Three-scenario local desk transcript.

## Quickstart

Requires Node.js 20+, pnpm, Docker, and Foundry for the isolated PoC image.

```sh
corepack pnpm install
cp .env.example .env
corepack pnpm --filter @bountygate/desk build:poc-sandbox
```

Keep `NETWORK=sepolia`. Configure the local Sepolia testnet values in `.env`:
`X402_API_KEY`, `PAY_TO_ADDRESS`, `ATTRIBUTION_TAG`, `DESK_PRIVATE_KEY`,
`HUNTER_TESTNET_PRIVATE_KEY`, and `HUNTER_TESTNET_ADDRESS`. Do not print or
commit keys or API credentials. Scripts load the repository-root `.env`
independently of the working directory.

Start the desk:

```sh
corepack pnpm --filter @bountygate/desk dev
```

In another terminal, run the hunter:

```sh
corepack pnpm --filter @bountygate/hunter start
```

The hunter reads `targets/vault-demo/scope.json`, verifies the seeded PoC hash,
signs the exact POST body with `@selfxyz/agent-sdk`, makes an x402 payment
limited to the configured report fee and Celo network, submits the report,
polls its public status, and prints any payout transaction and tag result.
`NETWORK=mainnet` selects `HUNTER_AGENT_PRIVATE_KEY`; `NETWORK=sepolia` selects
`HUNTER_TESTNET_PRIVATE_KEY`.

The desk serves a public landing page at `GET /` and keeps the detailed
statistics page at `GET /stats`. The landing page loads `GET /v1/stats` and
shows verified agents seen, reports, payout count, total USDC paid, and
network-specific explorer links. Seeded historical Sepolia rows are labeled
as demo data and always link to the Sepolia explorer. Both pages use a
nonce-based Content-Security-Policy and no external page assets.

Set `PUBLIC_REPO_URL`, `DESK_ERC8004_URL` (the full 8004scan agent profile
URL), and `PROJECT_CONTACT_URL` to configure the public links. The repository
link defaults to this source repository; the agent and contact links show a
configuration placeholder until supplied.

The SQLite path is relative to each process's working directory. With
`DATABASE_PATH=./data/desk.sqlite`, the desk command runs from `apps/desk` and
uses `apps/desk/data/desk.sqlite`; `pnpm demo` runs from the repository root
and otherwise uses `data/desk.sqlite`. Set `DEMO_DB_PATH` to make the demo and
seed script use the same file as the desk. For the default desk database, run
the commands below from the repository root:

```sh
DEMO_DB_PATH=apps/desk/data/desk.sqlite corepack pnpm seed:sepolia-demo
xdg-open http://localhost:3000/
```

This dev-only seeder writes the already-recorded Sepolia fee, payout, and
three scenario outcomes to SQLite; it sends no transactions and refuses
`NETWORK=mainnet`. The second command opens the refreshed stats page (use
Ctrl+R if it is already open). To point the demo itself at the desk database,
set the same override:

```sh
DEMO_DB_PATH=apps/desk/data/desk.sqlite corepack pnpm demo
```

## Three-scenario demo

The Sepolia demo uses a **dev-only mock Self verifier** because Sepolia uses
mock passports and does not provide production Self verification. It cannot
be enabled when `NETWORK=mainnet`; mainnet mode selects the real Self verifier.
The mock accepts only request signatures registered in the local demo process,
does not validate a passport or on-chain identity, and must never be used in a
deployed service.

```sh
DEMO_MOCK_SELF=1 corepack pnpm demo
```

Scenario (b) uses the configured Sepolia x402 facilitator and tagged payout
wallet and can broadcast real **testnet** transactions. Confirm the testnet
keys, fee, recipient, attribution tag, and available balances before running.
The script refuses Sepolia mode unless the mock is explicitly enabled and
hard-fails if that mock is selected on mainnet. Mainnet demo mode uses the real
Self verifier; no mainnet transaction is part of this milestone.

The transcript covers: (a) an unverified agent is rejected with HTTP 403
before x402 and is not charged; (b) a verified hunter submits the hash-pinned
PoC, the sandbox computes severity, and a tagged payout is sent and verified;
(c) a second agent sharing the human nullifier receives HTTP 429 before x402.

## Architecture

```text
Hunter ── Self-signed request ──▶ Self verifier ──▶ nullifier quota
  │                                      │                 │
  └──────── x402 exact-USDC fee ─────────┴──────▶ Desk / PoC sandbox
                                                   │
                                  pinned harness ──┤ severity
                                                   ▼
                                          tagged USDC payout
                                                   │
                                   SQLite ledger ──┴──▶ /v1/stats, /, /stats
```

## Gateway usage

```ts
app.post(
  "/v1/reports",
  selfAgentGate(createSelfAgentVerifier()),
  humanQuota(ledger, {
    freshLimit: 10,
    staleLimit: 1,
    windowMs: 86_400_000,
  }),
  createX402SellerMiddleware(),
  reportHandler,
);
```

The order ensures invalid agents and quota-rejected requests do not reach the
x402 seller. See [`packages/gateway/README.md`](./packages/gateway/README.md)
for package usage and tagged wallet requirements.

## Real vs mocked

- **Real when executed:** The normal desk uses the Self Agent ID SDK verifier,
  Celo x402 facilitator, isolated Docker/Foundry sandbox, tagged USDC payout
  path, and `verifyTx` tag verification on the selected network.
- **Mocked:** The local three-scenario Sepolia demo uses an in-process mock
  Self identity decision because Sepolia uses mock passports. It does not
  validate a real passport or on-chain Self proof and is forbidden on mainnet.
- **Not payout-eligible:** A passing PoC outside the exact hash-pinned seeded
  PoCs has no trusted impact measurement, receives no automatic payout, and
  requires human review and additional harness coverage.

The attribution tag is added to desk wallet payouts; the hosted x402
facilitator does not currently tag its own settlement transactions. Severity
thresholds and payout caps are configured in
`apps/desk/src/severity-config.ts`. Review
[`docs/mainnet-checklist.md`](./docs/mainnet-checklist.md) before any network
change. Keep `NETWORK=sepolia` for development and never use this demo to
broadcast on mainnet.
# Agent_OpenBiz
