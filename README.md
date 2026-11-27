# BountyGate

A Celo-based bug-bounty desk gated by Self Agent ID. This repository is at
milestone M0: the workspace and registration flow are being set up. Product
features, payments, and real bounty activity are not implemented yet.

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
the hunter private key.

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
agent is not currently discoverable on 8004scan. Gateway behavior, bounty
processing, and real payments are not implemented.
# Agent_OpenBiz
