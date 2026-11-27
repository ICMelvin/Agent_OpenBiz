# BountyGate — plan.md (working name)

**Target:** Celo × Loops House "Agents Open for Business" → **Self Agent ID: Verified Agent Payments** ($700 / $300).
**Deadline:** Mon 7 Dec 2026, 09:00 GMT. **Internal freeze: Sun 6 Dec, 18:00 GMT.**

## 0. Scoring (build to this)
| Criterion | Weight | What earns it |
|---|---|---|
| Integration quality | 30% | Self gate decides served / paid / limited, correctly, on mainnet, with tests |
| Innovation + value | 30% | Reusable gateway package + bounty desk with manager→specialist agents |
| Named user + real job | 25% | A real, named person/project gets a real job done |
| Real use | 15% | Real verified agents, real tagged mainnet tx, visible on a public stats page |

Stretch (only after §6 is fully green): also enter **Agent Vault** (a project can win in up to two tracks).

## 1. Hard rules — any miss = not scored
- [ ] Celo **mainnet** only for counted activity.
- [ ] Agent registered on **ERC-8004** from the project wallet.
- [ ] Agent registered on **Self Agent ID** (verified; fresh proof).
- [ ] **Public GitHub repo** at registration; must still resolve at judging. No deleting or force-pushing history. **Git is human-only: the coding agent never commits or pushes. You do it.**
- [ ] **Attribution tag on every tx we send** via ONE wallet-client chokepoint. x402 settlements are credited via the **registered PayTo address**.
- [ ] **All code written from 20 Nov.** Fresh repo, first commit after 20 Nov, nothing copied from older projects. Third-party libs only via npm.
- [ ] Sponsored gas does not count as a contribution. Fund the wallet ourselves.
- [ ] Follow @Celo and @CeloDevs on X.
- [ ] Re-read the **Self Agent ID track page** and add any extra requirement here: ______ (paste text, a missed track requirement means not scored).

## 2. Product (one paragraph)
A paid bug-bounty desk for smart contracts that only serves agents with a real human behind them. A hunter agent signs its request with its Self Agent ID, pays a small x402 submission fee, and a **manager agent** routes the report through **specialist agents**: triage → PoC checker → severity → payout. The Self Agent ID decides who is **served** (403 if unverified, before any payment or work), who is **paid** (payout only to the verified agent's bound address, limits keyed to the human's nullifier), and who is **limited** (daily cap shared across all agents of one human; stale proof = reduced limits).

## 3. Architecture
```
hunter agent ──signed req──▶ [gateway]
                              1 Self verify (hasHumanProof && isProofFresh) → 403 if not
                              2 nullifier limits → 429
                              3 x402 challenge/verify (Celo facilitator)
                              ▼
                        [desk] manager agent
                              ├─ triage (dedupe, sanity)
                              ├─ PoC checker (sandboxed forge test)
                              ├─ severity scorer
                              └─ payout (tagged tx, USDT)
                              ▼
                        ledger (SQLite) ─▶ public /stats + tx links
```
**Stack:** TypeScript, Node 20+, pnpm monorepo, Hono, viem, better-sqlite3, zod, vitest, Foundry, Docker.
```
packages/gateway   npm package: Self gate + nullifier limits + x402 seller + tagged wallet client
apps/desk          bounty desk server + agents
apps/hunter        demo hunter agent (own wallet, ERC-8004, Self ID)
targets/           deliberately vulnerable demo contracts + pinned scope config
docs/              architecture, demo script, honesty notes
```

## 4. Specs (strict)

### 4.1 Gateway
- Verify with `SelfAgentVerifier` from `@selfxyz/agent-sdk`, over the **raw request body**. Use the header names the SDK specifies. Confirm the exact API in docs, do not guess.
- Policy table:
  - verified + fresh → full limits
  - verified + stale proof → reduced limits
  - unverified / bad signature → **403, no payment taken, no work done**
- Limits keyed to the **human nullifier**, not the agent key (second agent by same human shares the cap → 429). Confirm how the verifier exposes the nullifier.
- x402 seller via Celo facilitator (`https://api.x402.celo.org`, docs at x402.celo.org). Register PayTo address on the entry. Order: Self check → 402 challenge → verify payment → do work → settle.
- One `sendTagged()` wallet client using the entry's attribution tag (`@celo/attribution-tags`). No other signer anywhere. Add a `verifyTx` check that the tag is in calldata, store result on the receipt.
- Ship as an npm package with README, example, tests.

### 4.2 Desk pipeline
- `POST /v1/reports` (gated, x402 fee), `GET /v1/reports/:id`, `GET /v1/stats` (public: verified agents seen, reports, payouts, tx hashes).
- **Manager agent:** LLM routes report to stage specialists with strict JSON schema (zod). Deterministic fallback if the LLM fails. Every decision logged.
- **Triage:** reject empty or malformed, dedupe by normalized hash + similarity.
- **PoC checker:** accepts ONE Foundry test file against a **pinned** target in scope. See §5 sandbox rules.
- **Severity:** deterministic matrix from PoC outcome (e.g. funds extracted in fork/local test, access violation) → low / medium / high.
- **Payout:** USDT transfer from desk wallet via `sendTagged()`. Small configurable amounts, per-nullifier lifetime cap, global budget cap, only to the payout address bound to the verified agent. No payout without a passing PoC.

### 4.3 Targets and hunter
- `targets/vault-demo`: small Solidity vault with 2 seeded bugs (e.g. reentrancy, missing access control) + a pinned scope file.
- `apps/hunter`: separate process, own wallet + ERC-8004 + Self ID. Finds the bug, signs, pays x402, collects payout. Use `buy` for at least one paid service call (counts in our favour as real use).

## 5. Security rules (non-negotiable, we are a security project)
- PoC runs in **Docker, no network, read-only FS except tmp, CPU/mem/time limits, non-root**. Foundry `ffi` disabled and fs permissions denied. Reject tests that import outside the allowed scope or use forbidden cheatcodes.
- Never execute anything from a report outside the sandbox.
- Dedicated hot wallet with minimal funds. Keys only in `.env`, never committed. `.env.example` committed by you. The agent runs a secret scan after each milestone and you check it before every commit.
- Rate limits + body size limits on all routes. Validate everything with zod.

## 6. Named user + real use (40% of score; do not leave to the end)
- [ ] **By Wed 25 Nov:** a named real user committed (project maintainer, ideally Celo ecosystem) with a public post or message as evidence. Their scoped contract goes through the desk. Real job = at least one real report handled end to end.
- [ ] **By Fri 4 Dec:** ≥ 3 distinct verified agents (ours + other hackathon builders' agents) and a meaningful count of tagged mainnet tx, visible on `/v1/stats`.
- [ ] README states plainly what is real vs mocked. No inflated claims.

## 7. Schedule (GMT)
| Date | Deliverable | Exit test |
|---|---|---|
| **Tue 24 Nov** | Confirm passport scans in Self app. Enroll on Loops House, get tag. Public repo + first commit. Fund wallet. Register ERC-8004 + Self Agent ID. Get x402 facilitator access. Contact named user. Attend Self livestream 14:00. | Agent visible on 8004scan, Self-verified |
| **Wed 25–Thu 26** | Gateway: Self verify, nullifier limits, tagged client, x402 seller. Testnet first, then mainnet smoke tx. | Unverified → 403, verified → 200, 2nd agent same human → 429, tag found in calldata |
| **Fri 27–Sat 28** | Desk skeleton, ledger, manager agent, triage | Report accepted/rejected correctly, decisions logged |
| **Sun 29–Mon 30** | PoC sandbox + vulnerable target | Valid PoC passes, malicious PoC contained |
| **Tue 1–Wed 2** | Severity, payout, hunter agent, full mainnet E2E | Real tagged payout tx hash |
| **Thu 3** | **Feature freeze.** Publish npm package. README, architecture doc | Fresh clone runs from README |
| **Fri 4** | AskBots round 2: fix every issue raised. Record demo | All AskBots issues answered |
| **Sat 5–Sun 6** | Named-user job done, real use numbers, polish, submit by Sun 18:00 | Submission page complete |
| **Mon 7** | Buffer only. Deadline 09:00 | Nothing new |

AskBots round 1 is today (24 Nov): have the public repo and a README stub up so it has something to review.

## 8. Cut list (drop in this order if behind)
1. Agent Vault stretch track
2. LLM manager routing (keep deterministic router)
3. Similarity dedupe (keep hash dedupe)
4. Stats page styling
**Never cut:** Self gate, x402, tagging, ERC-8004, PoC sandbox, named user, real payout tx.

## 9. Demo (3 min)
1. Unverified agent → 403, nothing charged.
2. Verified hunter submits PoC, pays x402.
3. Manager routes through specialists, PoC passes in sandbox.
4. Severity + payout, show tagged tx on Celoscan.
5. Second agent from same human → 429.
6. Show `/v1/stats` and the named user's quote.

## 10. Submission checklist
- [ ] Repo public, README, architecture, honesty notes
- [ ] ERC-8004 + Self Agent ID registered, links in README
- [ ] Tag + PayTo address on entry
- [ ] Mainnet tx hashes listed
- [ ] npm package published
- [ ] Demo video
- [ ] Named user evidence
- [ ] Track-page requirements re-checked line by line
- [ ] Followed @Celo and @CeloDevs
