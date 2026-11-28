# Mainnet readiness checklist

Do not switch to mainnet until every item is verified. A mainnet transaction
requires `NETWORK=mainnet` and explicit user approval after the contract,
function, arguments, and estimated gas have been presented.

## Configuration changes

- [ ] Set `NETWORK=mainnet` in the local, ignored `.env`.
- [ ] Set `PAY_TO_ADDRESS` to the intended registered service payee and verify
  the address independently.
- [ ] Confirm `ATTRIBUTION_TAG` is present and valid. Do not send a transaction
  if it is missing.
- [ ] Reverify the existing mainnet mapping in `packages/gateway/src/config.ts`
  against the official Celo and facilitator docs. If a value is outdated,
  update it only there; do not duplicate network constants elsewhere.
- [ ] Keep mainnet signing keys and the facilitator API key only in `.env`.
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
