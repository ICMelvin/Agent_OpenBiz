import "../apps/desk/src/load-root-env.js";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getNetworkConfig } from "../packages/gateway/src/index.js";
import { updateEnvAssignments } from "../apps/desk/src/root-env-file.js";
import { generateDeskWalletCredentials } from "../apps/desk/src/wallet-keys.js";

const rootEnvPath = fileURLToPath(new URL("../.env", import.meta.url));

async function rotateDeskWallet(confirmOverwrite: boolean): Promise<string> {
  if (getNetworkConfig().name !== "sepolia") {
    throw new Error("NETWORK must remain sepolia while rotating the desk wallet.");
  }

  let contents: string;
  try {
    contents = await readFile(rootEnvPath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error("The repository-root .env file is required.");
    }
    throw error;
  }

  const { privateKey, address } = generateDeskWalletCredentials();
  const updated = updateEnvAssignments(
    contents,
    {
      DESK_PRIVATE_KEY: privateKey,
      PAY_TO_ADDRESS: address,
    },
    confirmOverwrite,
  );
  const temporaryPath = `${rootEnvPath}.rotate-${process.pid}.tmp`;
  let temporaryFileExists = false;
  try {
    await writeFile(temporaryPath, updated, { encoding: "utf8", flag: "wx", mode: 0o600 });
    temporaryFileExists = true;
    await rename(temporaryPath, rootEnvPath);
    temporaryFileExists = false;
  } finally {
    if (temporaryFileExists) await rm(temporaryPath, { force: true });
  }
  return address;
}

async function main(): Promise<void> {
  const argumentsList = process.argv.slice(2);
  if (argumentsList.some((argument) => argument !== "--confirm")) {
    throw new Error("Only the optional --confirm flag is supported.");
  }
  const address = await rotateDeskWallet(argumentsList.includes("--confirm"));
  console.log(address);
}

const scriptPath = process.argv[1];
if (scriptPath && fileURLToPath(import.meta.url) === resolve(scriptPath)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Desk wallet rotation failed.");
    process.exitCode = 1;
  });
}
