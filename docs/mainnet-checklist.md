# Mainnet readiness checklist

Do not switch to mainnet until every item is verified. A mainnet transaction
requires `NETWORK=mainnet` and explicit user approval after the contract,
function, arguments, and estimated gas have been presented.

## M4 payout checks (Sepolia first)

- [ ] Keep `NETWORK=sepolia` during M4 validation; confirm the configured chain
  ID and explorer are Celo Sepolia before any payout attempt.
- [ ] Use `DESK_PRIVATE_KEY` for the desk wallet on either network; `NETWORK`
  selects the chain. Do not configure or use `DESK_TESTNET_PRIVATE_KEY`.
- [ ] Ensure every operational script loads the repository-root `.env` through
  `load-root-env`, independent of its working directory. Missing-variable
  diagnostics may name the variable and reason, never its value.
- [ ] Keep the Self-bypassing dev payout helper isolated to Sepolia fixture
  testing; never use it in the production report pipeline or on mainnet.
- [ ] Confirm the report has a passing sandboxed PoC and a recorded severity.
  Reports without a passing PoC must never create a transfer.
- [ ] Confirm severity comes only from the separate nonce-bound output of the
  hash-pinned trusted impact harness. Hunter-supplied category, impact,
  amounts, or severity are informational only and cannot affect payout.
- [ ] Confirm the report PoC cannot write to or forge the harness output
  channel. Only exact hash-pinned seeded PoCs currently have trusted
  measurement coverage; other passing PoCs are not payout-eligible.
- [ ] Confirm the recipient is the `agentAddress` returned by successful Self
  verification for that report. A report-body payout address is not a recipient.
- [ ] Review the severity thresholds, USDC amounts, per-nullifier lifetime cap,
  and global budget cap in `apps/desk/src/severity-config.ts`.
- [ ] Confirm blocked cap decisions, duplicate attempts, and failed transactions
  remain visible in the SQLite payout ledger.
- [ ] Confirm the payout uses `TaggedWallet.sendTagged()` and the payout ledger
  records `verifyTx` tag verification with the transaction hash.
- [ ] Confirm CI starts Docker and builds the pinned PoC sandbox image with the
  repository build script before sandbox-dependent tests. Do not skip tests
  when the image or daemon is unavailable.
- [ ] Check the amount, recipient, USDC token, and estimated gas before each
  real testnet payout. Never use mainnet in this milestone.
- [ ] Keep `DEMO_MOCK_SELF=1` restricted to local Sepolia demonstrations. The
  demo must hard-fail if the mock is requested with `NETWORK=mainnet`.
- [ ] In mainnet mode, confirm the hunter uses `HUNTER_AGENT_PRIVATE_KEY` and
  the desk uses `DESK_PRIVATE_KEY`; no Sepolia key or mock verifier is allowed.
- [ ] Review the hunter's x402 spend controls: one configured report fee,
  Celo's selected network, and the configured USDC token only.
- [ ] Confirm the public `/` page loads no third-party scripts, fonts, or
  stylesheets and links to the configured network's explorer.
- [ ] Confirm non-seeded PoCs remain ineligible for automatic payout until a
  pinned trusted measurement harness exists and a human review approves it.

## Configuration changes

- [ ] Set `NETWORK=mainnet` in the local, ignored `.env`.
- [ ] Set `PAY_TO_ADDRESS` to the intended registered service payee and verify
  the address independently.
- [ ] Confirm `ATTRIBUTION_TAG` is present and valid. Do not send a transaction
  if it is missing.
- [ ] Reverify the existing mainnet mapping in `packages/gateway/src/config.ts`
  against the official Celo and facilitator docs. If a value is outdated,
  update it only there; do not duplicate network constants elsewhere.
- [ ] Keep `DESK_PRIVATE_KEY`, mainnet signing keys, and the facilitator API key
  only in `.env`.
- [ ] Confirm the desk wallet has the intended token balance and a separately
  verified gas balance. Do not fund it automatically.
- [ ] Configure the production LLM key/model if LLM routing is intended;
  otherwise confirm the deterministic fallback is acceptable.

## Verification before any transaction

- [ ] Call the facilitator's `/supported` endpoint and confirm the configured
  network, USDC address, six decimals, and EIP-3009 support.
- [ ] Confirm the RPC reports the configured chain ID and the explorer links
  resolve for that same chain.
- [ ] Confirm the Self Agent ID service is set to its mainnet network and the
  verifier still enforces the Self proof provider.
- [ ] Confirm the reference ERC-8004 Identity and Reputation Registry addresses
  against the current official Celo registry documentation.
- [ ] Confirm the PayTo address is registered for the service and matches the
  intended settlement destination.
- [ ] Run typecheck, lint, all unit tests, secret scanning, and a dry-run against
  the production configuration without broadcasting a transaction.
- [ ] Present the exact contract, function, arguments, and estimated gas to the
  user; do not broadcast until the user replies `send`.
- [ ] After any approved transaction, verify its receipt and attribution tag,
  then link the transaction on the configured mainnet explorer.
