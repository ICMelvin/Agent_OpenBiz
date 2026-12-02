# Mainnet operator runbook

This runbook is for the human operator. No command in the current coding task
submits a transaction. Keep the repository `.env` value `NETWORK=sepolia`;
commands that need mainnet use a process-local `NETWORK=mainnet` prefix and do
not rewrite `.env`. Never display `.env` contents. To list only variable names:

```sh
grep -o '^[A-Z0-9_]*=' .env
```

The ERC-8004 registration command targets Celo Mainnet explicitly and requires
`NETWORK=sepolia` to remain selected in the environment. It uses the official
Celo Identity Registry `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`, calls
`register(string agentURI)`, and extracts the agent ID from the matching
`Registered(uint256,string,address)` event. Reference:
https://docs.celo.org/build/agents/8004

## 1. Prepare configuration without exposing values

1. List names only; do not print or search `.env` values:

   ```sh
   grep -o '^[A-Z0-9_]*=' .env
   ```

2. Open `.env` in an editor and ensure `NETWORK=sepolia`. Set the public
   `DESK_AGENT_URI` to the hosted desk registration JSON URL. Configure
   `MAINNET_MAX_PAYOUT_USDC` and `MAINNET_TOTAL_BUDGET_USDC` to values you
   explicitly approve. Ensure every `PAYOUT_*_USDC` reward is at or below
   `MAINNET_MAX_PAYOUT_USDC`. The desk refuses mainnet startup if either
   mainnet cap is unset, invalid, or the configured reward exceeds the
   per-payout maximum.
3. Register two mainnet hunter agents for the same human. Slot 1 uses
   `HUNTER_AGENT_PRIVATE_KEY`; slot 2 uses `HUNTER_AGENT_2_PRIVATE_KEY`. The
   second agent must be separately Self-verified for the same human. For each
   slot, start registration, scan the QR code with the Self app, then complete
   registration. The completion command writes the matching variable to `.env`
   and never prints the key:

   ```sh
   ./scripts/register-hunter.sh --slot 1
   ./scripts/register-hunter.sh --slot 1 --complete
   ./scripts/register-hunter.sh --slot 2
   ./scripts/register-hunter.sh --slot 2 --complete
   ```

   If the selected key variable already has a value, completion refuses to
   overwrite it. To explicitly replace it, pass `--confirm`:

   ```sh
   ./scripts/register-hunter.sh --slot 1 --complete --confirm
   ./scripts/register-hunter.sh --slot 2 --complete --confirm
   ```

   Configure the matching public addresses in `HUNTER_AGENT_ADDRESS` and
   `DEMO_SECOND_AGENT_ADDRESS`. The demo checks both addresses against their
   slot keys before proceeding.
4. Rotate the desk signing key and registered PayTo address. This writes both
   `DESK_PRIVATE_KEY` and `PAY_TO_ADDRESS`, refuses populated values unless
   `--confirm` is present, and prints only the new address:

   ```sh
   NETWORK=sepolia corepack pnpm exec tsx scripts/rotate-desk-wallet.ts --confirm
   ```

   Keep the printed address private until you choose to publish it. The
   rotation itself does not send a transaction.
5. Re-list names only to confirm required assignments exist; never inspect
   values with shell output:

   ```sh
   grep -o '^[A-Z0-9_]*=' .env
   ```

## 2. Validate locally

Run these before any mainnet transaction:

```sh
corepack pnpm --filter @bountygate/desk build:poc-sandbox
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm test
```

## 3. Review the desk's ERC-8004 registration

The dry run performs a read-only gas estimate and prints the chain, contract,
function, arguments, and estimated gas. It requires the desk PayTo address to
match the address derived from `DESK_PRIVATE_KEY`; no transaction is sent
without `--send`.

```sh
NETWORK=sepolia corepack pnpm exec tsx scripts/register-erc8004.ts
```

Review the printed `agentURI`, target contract, function, arguments, and gas
estimate. Confirm that the registration key is the intended desk owner: Celo's
guide notes that the registering address owns the NFT and is initially
published as its agent wallet.

Only after you approve those exact details and confirm the wallet is funded for
gas, send the tagged registration:

```sh
NETWORK=sepolia corepack pnpm exec tsx scripts/register-erc8004.ts --send
```

The script sends through `TaggedWallet.sendTagged()` with
`ATTRIBUTION_TAG`, waits for the receipt, verifies the tag, and prints the
transaction and the agent ID parsed from the matching `Registered` event.
Update the hosted registration JSON at `DESK_AGENT_URI` with that ID and
registry reference.

## 4. Review the mainnet demo plan

The demo's mainnet mode always uses the real Self verifier; requesting
`DEMO_MOCK_SELF=1` on mainnet hard-fails. Without `--send`, it validates the
configured hunter addresses and payout caps, then prints the expected fee and
payout totals without making network requests or transactions.

Keep the `.env` value `NETWORK=sepolia`; this override applies only to the
command process:

```sh
DEMO_MOCK_SELF=0 NETWORK=mainnet corepack pnpm exec tsx scripts/demo.ts
```

Review the addresses, the one expected x402 fee, the expected high-severity
payout, the per-payout hard maximum, and the total mainnet budget. The mainnet
budget is also constrained by `PAYOUT_GLOBAL_BUDGET_CAP_USDC` when that value
is lower. Actual payout remains subject to remaining ledger budget.

## 5. Run the approved mainnet demo

This command can submit a real mainnet x402 fee and a tagged USDC payout.
Run it only after reviewing the dry-run plan, confirming the test agents are
registered to the same human, verifying balances and caps, and explicitly
approving the transaction amounts:

```sh
DEMO_MOCK_SELF=0 NETWORK=mainnet corepack pnpm exec tsx scripts/demo.ts --send
```

Expected scenarios: (a) an unverified key receives 403 before payment; (b) the
verified hunter submits the pinned PoC and receives a tagged payout if it
passes and remains within caps; (c) the same-human second agent receives 429
before x402. The script prints transaction hashes, explorer links, and the
stored attribution-tag verification result.

To run the desk service separately on mainnet, still leave `.env` at Sepolia
and apply a process-only override. Startup performs the same mandatory cap
validation before opening the ledger or serving requests:

```sh
NETWORK=mainnet corepack pnpm --filter @bountygate/desk dev
```

## 6. Post-run checks

- [ ] Check the registration and payout receipts and their attribution tags on
  the Celo explorer.
- [ ] Confirm the registered ID and URI in the hosted agent registration JSON.
- [ ] Confirm payout totals, recipients, and remaining caps in the desk ledger
  and public stats endpoint.
- [ ] Keep `NETWORK=sepolia` in `.env`; do not store a mainnet override there.
- [ ] Keep private keys and API credentials only in `.env`; do not paste them
  into commands, logs, or reports.
