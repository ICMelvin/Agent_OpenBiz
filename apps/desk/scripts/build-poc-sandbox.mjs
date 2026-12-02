import "../src/load-root-env.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const targetDirectory = resolve(scriptDirectory, "../../../targets/vault-demo");
const image = "bountygate/foundry-sandbox:v1.8.6-solc0.8.38";

function commandOutput(command, args) {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    throw new Error(`Required sandbox build tool is unavailable: ${command}.`);
  }
}

const forgePath = execFileSync("which", ["forge"], { encoding: "utf8" }).trim();
const forgeVersion = commandOutput("forge", ["--version"]);
if (!/^forge Version: 1\.8\.6$/m.test(forgeVersion)) {
  throw new Error("Sandbox image build requires Foundry Forge v1.8.6.");
}

const installedSolc = commandOutput("solc-select", ["versions"]);
const solcVersion = installedSolc.match(/^(\d+\.\d+\.\d+)\s+\(current\b/m)?.[1];
if (solcVersion !== "0.8.38") {
  throw new Error("Sandbox image build requires the locally installed solc 0.8.38.");
}

const solcPath = resolve(
  process.env.POC_SOLC_BINARY ??
    join(homedir(), ".solc-select", "artifacts", `solc-${solcVersion}`, `solc-${solcVersion}`),
);
const compilerVersion = commandOutput(solcPath, ["--version"]);
if (!compilerVersion.includes(`Version: ${solcVersion}+`)) {
  throw new Error("POC_SOLC_BINARY does not point to the pinned Solidity compiler.");
}

function sharedLibraries(binaryPath) {
  const libraries = new Map();
  const pending = [binaryPath];
  const checked = new Set();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || checked.has(current)) continue;
    checked.add(current);
    const linkerOutput = commandOutput("ldd", [current]);
    for (const line of linkerOutput.split(/\r?\n/)) {
      if (line.includes("linux-vdso")) continue;
      const match = line.match(/(?:=>\s*)?(\/\S+)/);
      if (!match?.[1]) continue;
      const libraryPath = resolve(match[1]);
      if (libraryPath === current) continue;
      const libraryName = basename(libraryPath);
      const previous = libraries.get(libraryName);
      if (previous && previous !== libraryPath) {
        throw new Error(`Foundry runtime has conflicting libraries named ${libraryName}.`);
      }
      if (!previous) {
        libraries.set(libraryName, libraryPath);
        pending.push(libraryPath);
      }
    }
    if (linkerOutput.includes("not found")) {
      throw new Error("The Foundry runtime has a missing native library.");
    }
  }
  return libraries;
}

const contextDirectory = await mkdtemp(join(homedir(), "bountygate-poc-image-"));
try {
  const runtimeDirectory = join(contextDirectory, "runtime");
  await mkdir(runtimeDirectory);
  const libraries = sharedLibraries(forgePath);
  const dynamicLoader = [...libraries].find(([name]) => name.startsWith("ld-linux-"));
  if (!dynamicLoader) throw new Error("The Foundry runtime dynamic loader was not found.");
  for (const [name, path] of libraries) {
    await copyFile(path, join(runtimeDirectory, name));
  }
  await Promise.all([
    copyFile(forgePath, join(contextDirectory, "forge.bin")),
    copyFile(solcPath, join(contextDirectory, "solc")),
    writeFile(
      join(contextDirectory, "forge-wrapper"),
      `#!/bin/sh\nexec /usr/local/lib/host-runtime/${dynamicLoader[0]} --library-path /usr/local/lib/host-runtime /usr/local/bin/forge.bin "$@"\n`,
      { mode: 0o555 },
    ),
  ]);
  const result = spawnSync(
    "docker",
    ["build", "--pull=false", "--file", join(targetDirectory, "Dockerfile"), "--tag", image, contextDirectory],
    { stdio: "inherit" },
  );
  if (result.error) throw new Error("Docker could not build the PoC sandbox image.");
  if (result.status !== 0) throw new Error("Docker failed to build the PoC sandbox image.");
  console.log(`Built pinned PoC sandbox image ${image}.`);
} finally {
  await rm(contextDirectory, { recursive: true, force: true });
}
