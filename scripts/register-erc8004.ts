import "../apps/desk/src/load-root-env.js";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { registerDeskOnErc8004 } from "../apps/desk/src/erc8004-registration.js";

const scriptPath = process.argv[1];
if (scriptPath && fileURLToPath(import.meta.url) === resolve(scriptPath)) {
  registerDeskOnErc8004(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "ERC-8004 registration failed.");
    process.exitCode = 1;
  });
}
