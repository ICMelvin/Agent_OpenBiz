# vault-demo

This local-only Foundry target deliberately contains two vulnerabilities:

- `withdraw` makes an external call before clearing the caller's balance,
  allowing a reentrant depositor to withdraw other depositors' funds.
- `emergencyWithdraw` has no owner check, allowing any caller to drain the vault.

The tests in `pocs/` demonstrate each seeded bug against a newly deployed local
instance. No public chain or network fork is used. The pinned `scope.json`
limits the desk runner to the target, source paths and hashes, compiler, and
container resource policy.

Build the version-pinned runner image with:

```sh
corepack pnpm --filter @bountygate/desk build:poc-sandbox
```

The build requires Foundry Forge v1.8.6 and solc 0.8.38. The desk accepts one
Foundry test source string in a report's `pocTest` field and executes it only in
the restricted Docker sandbox. Run the trusted demonstrations locally with
`forge test --offline --use "$HOME/.solc-select/artifacts/solc-0.8.38/solc-0.8.38"`.
