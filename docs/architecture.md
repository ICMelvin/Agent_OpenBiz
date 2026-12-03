# Architecture

## M1/M2 implementation

`POST /v1/reports` is processed in this order:

1. Read the original request body and verify its Self Agent ID signature.
2. Reject invalid proofs; assign full limits to fresh proofs and reduced limits
   to stale proofs verified against Self's on-chain proof provider.
3. Reserve the human-nullifier quota. Unpaid challenges and failed settlements
   release the reservation.
4. Let the x402 v2 Hono middleware verify payment, run triage/manager work, and
   settle after a successful handler response.
5. Persist stage decisions and any settlement transaction hash in SQLite.

The configured service limit is 10 successful report submissions per human per
day for fresh proofs and 1 for stale proofs. The built-in SDK agent-count check
is set high enough not to block a second agent; the application quota is keyed
by the SDK-returned human nullifier.

`GET /v1/reports/:id` and `GET /v1/stats` are public and rate-limited. Every
route has a body-size limit. The manager uses an optional OpenAI Responses API
structured-output route; when no model credentials are configured or a model
call fails, it logs and uses deterministic routing to the PoC specialist.
If configured, the LLM receives only the validated vulnerability category, not
the report description or PoC.

The `poc_checker` route accepts one Foundry test source for the pinned
`vault-demo` target. It rejects out-of-scope imports and dangerous cheatcodes
before execution, then runs the test in the pinned, networkless Docker image.
Only the target's hashed source files and submitted test are mounted read-only;
temporary writes are confined to `/tmp`. The runner applies non-root, CPU,
memory, process-count, output, and wall-clock limits and records the PoC result
in the report and event ledger.

Payout eligibility requires both a passing submitted PoC and a trusted
measurement. A separate sandbox run executes the immutable, hash-pinned impact
harness only when the submitted source exactly matches a canonical seeded PoC.
The harness measures actual vault balance extraction and privileged-path
reachability, and writes its result to a nonce-named file in a separate output
mount that the submitted PoC cannot access. The runner parses only this file
and verifies the random per-run nonce and expected bug class. Other passing
PoCs remain informational and are not payout-eligible until trusted harness
coverage is added. Hunter-supplied category, impact, amounts, and severity are
informational claims only; they never drive scoring or payout.

The desk scores trusted measurements against the deterministic thresholds in
`apps/desk/src/severity-config.ts`. The payout stage uses only the
Self-verifier-returned agent address, reserves per-nullifier and global budgets
against the ledger, and transfers the configured USDC amount through
`TaggedWallet.sendTagged()`. Failed or blocked attempts are retained; a report
can only reserve a payout once. Successful records include the tx hash and
`verifyTx` tag result. Public report and stats responses expose payout data and
Sepolia explorer links.

CI initializes Docker and builds the digest-pinned sandbox image with the same
script used locally before tests run. The build verifies the pinned Forge and
solc versions and retries transient image pulls; sandbox-dependent tests fail
if Docker or the image is unavailable.

Outgoing wallet transactions must pass through `TaggedWallet.sendTagged()`.
The hosted Celo x402 facilitator currently settles its own transactions without
Schema 2 attribution tags, so those payment transactions remain untagged.

## M5 hunter and public stats

The hunter reads the target scope and verifies the SHA-256 pin for the seeded
PoC before creating a report. It signs each HTTP attempt with
`SelfAgent.signRequest()` and wraps that fetch in the documented x402 client.
Fresh signatures are generated for the payment retry. Client spend controls
restrict payment to the configured report fee, the configured Celo network,
and the configured USDC token. The hunter polls the report endpoint and prints
the payout transaction and stored tag-verification result.

The desk's `/` landing page and `/stats` statistics page use inline HTML, CSS,
and JavaScript with no external assets. Both responses use a per-response
nonce-based Content-Security-Policy. The landing page fetches `/v1/stats`,
which includes the active network and payout and report-fee explorer URLs. It
also shows recorded demo scenario outcomes. API values are rendered with DOM
text nodes rather than HTML parsing. Seeded Sepolia records are marked as demo
data and link to the Sepolia explorer even if the desk is configured for
another network. Verified-agent counts include successful Self verifications
even when quota rejects that request before a report is created.

`SqliteLedger` resolves a relative `DATABASE_PATH` from the process working
directory. The filtered desk command runs from `apps/desk`, while `pnpm demo`
and the demo seeder run from the repository root. Set `DEMO_DB_PATH` on the
demo or seed command to point them at the same database file as the desk.
`scripts/seed-sepolia-demo.ts` restores the already-recorded Sepolia fee,
payout, and three scenario outcomes without making network requests; it
refuses mainnet, is repeatable, and marks every inserted ledger row as demo
data. Demo payouts are excluded from live payout-budget calculations.

`scripts/demo.ts` runs in-process against the desk, with a one-report demo quota
and deterministic manager routing. Its mock verifier is explicit opt-in,
Sepolia-only, and maps SDK-signed requests to mock identities in memory; it
does not check passports or on-chain Self state. Mainnet mode uses the real
Self verifier. The mock mode hard-fails on mainnet. The demo's x402 fee and
payout use real configured Sepolia rails; do not run it unless the testnet
transaction is intended.

`packages/gateway` includes npm metadata, ESM exports, declaration output,
package documentation, and an MIT license. It has not been published.

## Network scope

M4 validation is Sepolia-only. No mainnet payout is part of the current
milestone. The separate `apps/desk/scripts/dev-payout-sepolia.ts` helper is
testnet-only and intentionally bypasses Self for a controlled hunter fixture;
it is not part of, or callable from, the production report payout route.
It loads the repository-root `.env` independently of the current working
directory, requires `NETWORK=sepolia`, `ATTRIBUTION_TAG`,
`DESK_PRIVATE_KEY`, and `HUNTER_TESTNET_ADDRESS`, and verifies the transaction
receipt and tag before reporting success. Production payouts use
`DESK_PRIVATE_KEY` on the selected network and still require Self verification.
