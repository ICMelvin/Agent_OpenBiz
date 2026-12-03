import "../apps/desk/src/load-root-env.js";
import { SqliteLedger } from "../apps/desk/src/database.js";
import { seedSepoliaDemoData } from "../apps/desk/src/demo-seed.js";
import { getNetworkConfig } from "../packages/gateway/src/index.js";

function main(): void {
  const network = getNetworkConfig().name;
  if (network !== "sepolia") {
    throw new Error("The Sepolia demo seeder is disabled when NETWORK=mainnet.");
  }

  const databasePath =
    process.env.DEMO_DB_PATH?.trim() ||
    process.env.DATABASE_PATH ||
    "./data/desk.sqlite";
  const ledger = new SqliteLedger(databasePath);
  try {
    seedSepoliaDemoData(ledger, network);
  } finally {
    ledger.close();
  }

  console.log(`Seeded recorded Sepolia demo data in ${databasePath}. No transactions were sent.`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Sepolia demo seeding failed.");
  process.exitCode = 1;
}
