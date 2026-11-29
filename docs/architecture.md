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
Only the target's hashed source files and the submitted test are mounted
read-only; temporary writes are confined to `/tmp`. The runner applies
non-root, CPU, memory, process-count, output, and wall-clock limits and records
the PoC result in the report and event ledger.

Outgoing wallet transactions must pass through `TaggedWallet.sendTagged()`.
The hosted Celo x402 facilitator currently settles its own transactions without
Schema 2 attribution tags, so those payment transactions remain untagged.

## Not implemented yet

M3/M4 still need the isolated Foundry PoC runner, severity stage, and payout
flow. No mainnet transaction is sent by M1/M2.
