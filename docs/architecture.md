# Architecture

Planned flow: a hunter submits a signed report to the gateway. The gateway
checks Self Agent ID verification and human-keyed limits before requesting
x402 payment. Accepted work is processed by the desk pipeline and recorded in
the ledger. Outgoing transactions will use one attribution-tagged wallet
client.

The implementation has not started; this describes the planned architecture
from `plan.md`, not deployed or working behavior.
