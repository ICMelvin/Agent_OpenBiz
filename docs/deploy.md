# Ubuntu VPS deployment

This runbook deploys the desk behind Caddy on a fresh Ubuntu 24.04 or 22.04
VPS. It leaves the host firewall open only for SSH, HTTP, and HTTPS. The desk
listens on loopback; Caddy is its only network-facing proxy. The desk account
must access Docker to run the PoC sandbox.

## 1. Prepare the host

Point the domain's DNS A record (and AAAA record, if IPv6 is enabled) to the
VPS first. Connect over SSH using the account created by the VPS provider.

Install updates, the firewall, and host build prerequisites:

```sh
sudo apt-get update
sudo apt-get upgrade -y
sudo apt-get install -y ca-certificates curl gnupg git ufw python3-full pipx
```

Create a dedicated, non-login service account and persistent data directory:

```sh
sudo adduser --system --group --home /opt/bountygate --shell /usr/sbin/nologin bountygate
sudo install -d -o bountygate -g bountygate -m 0750 /opt/bountygate
sudo install -d -o bountygate -g bountygate -m 0750 /var/lib/bountygate
```

Install Docker Engine from Docker's official Ubuntu repository:

```sh
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "\${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker bountygate
```

Install Node.js 20 and the repository's pinned Corepack/pnpm version:

```sh
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo corepack enable
sudo corepack prepare pnpm@9.15.9 --activate
node --version
corepack pnpm --version
```

Install the exact Foundry and Solidity toolchain required by the sandbox image
build script. The installer commands run as the service account so the build
script can find its binaries and compiler in that account's home directory:

```sh
sudo -u bountygate -H bash -lc 'curl -L https://foundry.paradigm.xyz | bash'
sudo -u bountygate -H bash -lc '~/.foundry/bin/foundryup --install 1.8.6'
sudo -u bountygate -H pipx install solc-select==1.0.4
sudo -u bountygate -H bash -lc '~/.local/bin/solc-select install 0.8.38 && ~/.local/bin/solc-select use 0.8.38'
```

## 2. Install and build the application

Clone the repository into the service account's working directory, install
locked dependencies, and build the pinned PoC sandbox image:

```sh
sudo -u bountygate git clone https://github.com/ICMelvin/Agent_OpenBiz.git /opt/bountygate/app
sudo -u bountygate -H bash -lc 'cd /opt/bountygate/app && corepack pnpm install --frozen-lockfile'
sudo -u bountygate -H bash -lc 'cd /opt/bountygate/app && corepack pnpm --filter @bountygate/desk build:poc-sandbox'
```

The image build verifies Forge v1.8.6 and solc 0.8.38 before creating
`bountygate/foundry-sandbox:v1.8.6-solc0.8.38`. The test runner launches
containers without network access or published ports.

Create a root-managed environment file containing the values you have
independently approved. Use only a hot wallet with a small balance, and set
each cap to a deliberate non-default value. The sample contains variable names
and non-secret deployment defaults only:

```sh
sudo install -d -o root -g bountygate -m 0750 /etc/bountygate
sudo install -o root -g bountygate -m 0640 /opt/bountygate/app/deploy/env.example /etc/bountygate/desk.env
sudoedit /etc/bountygate/desk.env
```

Keep all private values out of shell arguments and command output. Set
`DATABASE_PATH=/var/lib/bountygate/desk.sqlite`, `NETWORK=mainnet`, and a
valid `PORT` (default `3000`). Configure `DESK_PRIVATE_KEY`, `PAY_TO_ADDRESS`,
`ATTRIBUTION_TAG`, `X402_API_KEY`, and the four explicit, non-default safety
caps: `MAINNET_MAX_PAYOUT_USDC`, `MAINNET_TOTAL_BUDGET_USDC`,
`PAYOUT_NULLIFIER_LIFETIME_CAP_USDC`, and `PAYOUT_GLOBAL_BUDGET_CAP_USDC`.
Ensure the configured severity payouts do not exceed the hard maximum.
`DEMO_MOCK_SELF` must not be `1`. The desk refuses to start on mainnet if any
cap is unset/default, the mock verifier is enabled, or the database contains
any report, payout, or ledger event marked as demo data.

## 3. Install systemd service

Install the unit and start the desk:

```sh
sudo install -o root -g root -m 0644 /opt/bountygate/app/deploy/desk.service /etc/systemd/system/bountygate-desk.service
sudo systemctl daemon-reload
sudo systemctl enable --now bountygate-desk
sudo systemctl status bountygate-desk --no-pager
curl --fail http://127.0.0.1:3000/healthz
```

`/healthz` returns only the active network name. The unit binds the Node
server to `127.0.0.1`, not a public interface. Do not publish the desk port
through Docker or another firewall rule.

## 4. Configure Caddy and HTTPS

Install Caddy from its official Ubuntu package repository:

```sh
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg
sudo chmod o+r /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update
sudo apt-get install -y caddy
```

Replace `bountygate.example.com` in the checked-in Caddyfile with the DNS name
pointing to this VPS, then install and reload it:

```sh
sudoedit /opt/bountygate/app/deploy/Caddyfile
sudo install -o root -g root -m 0644 /opt/bountygate/app/deploy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo systemctl status caddy --no-pager
```

Caddy obtains and renews HTTPS certificates automatically. It overwrites
`X-Forwarded-For` with the connecting client's address. The desk trusts that
header only when the TCP peer is loopback; direct clients cannot choose their
rate-limit identity. Request bodies remain limited to 32 KiB and requests are
rate-limited per client IP. No wildcard CORS policy is configured. The app and
proxy apply security headers; Caddy adds HSTS after HTTPS is enabled.

## 5. Firewall

Allow SSH and web traffic, then enable UFW:

```sh
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

Keep an existing SSH session open while enabling the firewall. Docker can
bypass UFW rules for published container ports; do not publish any sandbox
ports, and separately verify provider-level firewall rules. The desk itself
is loopback-only.

## 6. Back up the SQLite database

The backup utility uses SQLite's online backup API, so it includes a
consistent snapshot even while WAL mode is active. Run it as the service user;
the destination defaults to the persistent database directory:

```sh
sudo -u bountygate -H bash -lc 'cd /opt/bountygate/app && DATABASE_PATH=/var/lib/bountygate/desk.sqlite node apps/desk/scripts/backup-database.mjs /var/lib/bountygate/backups'
```

Copy backups off-host and restrict access. Test a restore procedure before
relying on backups. Do not store backups alongside the only copy of the
database as the sole recovery measure.

## Security notes

- Membership in the `docker` group is effectively root-equivalent. The desk
  service account needs this access for the sandbox, so use a throwaway VPS
  that holds only the hot wallet with a small balance.
- Never reuse that hot wallet on another host or for other funds. Rotate the
  desk key after retiring the VPS, and transfer out any remaining funds.
- Keep SSH access restricted, enable unattended security updates, and keep
  recovery backups off-host.
- Never set `NETWORK=mainnet` in a developer's local `.env` just for a deploy;
  the value belongs only in the VPS systemd environment file.
