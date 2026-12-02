export function publicStatsPage(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="description" content="BountyGate verified-agent, report, and payout statistics">
    <title>BountyGate public stats</title>
    <style>
      :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #101923; color: #e8f0f8; }
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; background: radial-gradient(ellipse at top, #1d3447, #101923 58%); }
      main { width: min(940px, calc(100% - 32px)); margin: 0 auto; padding: 56px 0; }
      .eyebrow { color: #8edbc2; font-size: .78rem; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; }
      h1 { margin: 10px 0 8px; font-size: clamp(2rem, 6vw, 3.4rem); }
      .subhead { color: #adbdca; margin: 0 0 32px; }
      .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 14px; }
      .card, .transactions { border: 1px solid #304658; border-radius: 14px; background: #152430; }
      .card { padding: 22px; }
      .label { color: #adbdca; font-size: .9rem; }
      .value { display: block; margin-top: 12px; font-size: 2rem; font-variant-numeric: tabular-nums; }
      .transactions { margin-top: 24px; padding: 22px; }
      h2 { margin: 0 0 16px; font-size: 1.15rem; }
      ul { display: grid; gap: 12px; list-style: none; margin: 0; padding: 0; }
      li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; color: #adbdca; }
      a { color: #8edbc2; overflow-wrap: anywhere; }
      .status { min-height: 1.5em; margin: 20px 0 0; color: #adbdca; }
      @media (max-width: 520px) { main { padding: 34px 0; } .transactions { padding: 18px; } }
    </style>
  </head>
  <body>
    <main>
      <p class="eyebrow">BountyGate · <span id="network">—</span></p>
      <h1>Public bounty stats</h1>
      <p class="subhead">Verified agents, validated reports, and tagged USDC payouts.</p>
      <section class="grid" aria-label="BountyGate totals">
        <article class="card"><span class="label">Verified agents seen</span><strong class="value" id="agents">—</strong></article>
        <article class="card"><span class="label">Reports</span><strong class="value" id="reports">—</strong></article>
        <article class="card"><span class="label">Payouts</span><strong class="value" id="payouts">—</strong></article>
        <article class="card"><span class="label">Total paid (USDC)</span><strong class="value" id="total-paid">—</strong></article>
      </section>
      <section class="transactions" aria-labelledby="transactions-title">
        <h2 id="transactions-title">Payout transactions</h2>
        <ul id="transactions"><li>No payout transactions recorded.</li></ul>
      </section>
      <p class="status" id="status" role="status" aria-live="polite">Loading current network statistics…</p>
    </main>
    <script>
      const status = document.getElementById("status");
      const list = document.getElementById("transactions");
      const number = new Intl.NumberFormat();
      function showTransactions(items) {
        list.replaceChildren();
        if (!items.length) {
          const empty = document.createElement("li");
          empty.textContent = "No payout transactions recorded.";
          list.append(empty);
          return;
        }
        for (const item of items) {
          const row = document.createElement("li");
          const details = document.createElement("span");
          details.textContent = item.amount + " USDC · " + item.severity;
          const link = document.createElement("a");
          const url = new URL(item.url, location.origin);
          if (url.protocol !== "https:") continue;
          link.href = url.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = item.txHash;
          row.append(details, link);
          list.append(row);
        }
      }
      fetch("/v1/stats", { headers: { accept: "application/json" } })
        .then((response) => {
          if (!response.ok) throw new Error("Stats request failed.");
          return response.json();
        })
        .then((stats) => {
          document.getElementById("network").textContent = stats.network;
          document.getElementById("agents").textContent = number.format(stats.verifiedAgentsSeen);
          document.getElementById("reports").textContent = number.format(stats.reports);
          document.getElementById("payouts").textContent = number.format(stats.payouts);
          document.getElementById("total-paid").textContent = stats.totalPaid;
          showTransactions(stats.payoutTransactions);
          status.textContent = "Statistics loaded.";
        })
        .catch(() => { status.textContent = "Statistics are temporarily unavailable."; });
    </script>
  </body>
</html>`;
}
