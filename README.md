# BountyGate

A Celo-based bug-bounty desk gated by Self Agent ID. M1 implements the reusable
Self verification, human-nullifier limits, x402 seller, and tagged wallet
gateway. M2 implements the desk API, SQLite decision ledger, report triage, and
manager routing. Foundry PoC execution and payouts are not implemented yet.

## Workspace

- `packages/gateway` — Self verification, payment, limits, and tagged wallet
  client.
- `apps/desk` — Bounty desk service and manager/specialist pipeline.
- `apps/hunter` — Demo hunter agent.
- `targets/` — Deliberately vulnerable demo contracts and scope.
- `docs/` — Architecture and operation notes.

## Requirements

- Node.js 20+
- pnpm
- A Self app and a real supported identity document for Celo Mainnet registration

## Setup

```sh
corepack pnpm install
cp .env.example .env
```

`.env` and `.self/` contain local secrets and are ignored by Git. Never publish
private keys or facilitator/model API keys. Set `NETWORK=sepolia` for
development, `PAY_TO_ADDRESS`, `ATTRIBUTION_TAG`, and `X402_API_KEY` before
starting the desk. `NETWORK` defaults to Sepolia; network-specific values live
in the gateway's central config.

## Run the desk

```sh
corepack pnpm --filter @bountygate/desk dev
```

The service provides `POST /v1/reports` (Self-gated and x402-protected),
`GET /v1/reports/:id`, and public `GET /v1/stats`. Reports are validated and
deduplicated before being recorded. LLM routing is optional; without an
`OPENAI_API_KEY` and `OPENAI_MODEL`, the deterministic PoC-specialist fallback
is used. If enabled, only the validated vulnerability category is sent to the
model; report text and PoC content stay local. The SQLite database defaults to
`./data/desk.sqlite`.

The real Sepolia payment check makes an actual testnet payment from
`HUNTER_TESTNET_PRIVATE_KEY` and uses the facilitator key server-side:

```sh
corepack pnpm --filter @bountygate/desk test:x402:sepolia
```

It refuses to run unless `NETWORK` selects Sepolia. It prints the settlement
transaction hash and explorer URL, not any key or API credential.

## Register the hunter

Run `scripts/register-hunter.sh` to initialize a wallet-free Self Agent ID
registration on Celo Mainnet and display the QR handoff. Scan it with the Self
app, then tell the operator `scanned`. The operator completes the registration
with:

```sh
./scripts/register-hunter.sh --complete
```

The CLI stores its session in `.self/session.json`; after verification the
script writes the private key to `.env` without printing it.

## Current status

The hunter is registered and verified on Self Agent ID Mainnet:

- Agent address: `0x2CF844D1dCbedE6bb6799DE874fe79bB5ECa43CB`
- Self Agent ID: `234`

The separate reference ERC-8004 registration has not been completed, and the
agent is not currently discoverable on 8004scan. M1/M2 do not broadcast
mainnet transactions. The hosted Celo x402 facilitator currently does not add
ERC-8021 attribution tags to its settlement transactions; only transactions
sent through the gateway's wallet client are tagged. See
[the mainnet checklist](./docs/mainnet-checklist.md) before switching networks.
# Agent_OpenBiz
