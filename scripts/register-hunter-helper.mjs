import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { pathToFileURL } from "node:url";

const keyVariablePattern = /^HUNTER_AGENT(?:_2)?_PRIVATE_KEY$/;
const privateKeyPattern = /(?<![0-9a-f])(?:0x)?[0-9a-f]{64}(?![0-9a-f])/gi;

export function hasExistingValue(envContents, variableName) {
  const prefix = `${variableName}=`;
  return envContents.split(/\r?\n/).some((line) => {
    if (!line.startsWith(prefix)) return false;
    let value = line.slice(prefix.length).trim();
    if (
      value.length >= 2 &&
      (value[0] === '"' || value[0] === "'") &&
      value.at(-1) === value[0]
    ) {
      value = value.slice(1, -1).trim();
    }
    return value.length > 0;
  });
}

export function isOnchainVerified(session) {
  return Boolean(session && typeof session === "object" && session.stage === "onchain_verified");
}

export function parseExportOutput(output) {
  const [keyLine, ...metadataLines] = output.trimEnd().split(/\r?\n/);
  let key = keyLine?.trim() ?? "";
  if (
    key.length >= 2 &&
    (key[0] === '"' || key[0] === "'") &&
    key.at(-1) === key[0]
  ) {
    key = key.slice(1, -1).trim();
  }
  let metadata;
  try {
    metadata = JSON.parse(metadataLines.join("\n"));
  } catch {
    throw new Error("Export command returned unexpected output; .env was not changed.");
  }
  if (!/^(?:0x)?[0-9a-f]{64}$/i.test(key)) {
    throw new Error("Exported key has an unexpected format; .env was not changed.");
  }
  if (metadata.ok !== true || metadata.printed !== true || metadata.registered !== true) {
    throw new Error("Export command did not confirm a registered agent; .env was not changed.");
  }
  return key.startsWith("0x") ? key : `0x${key}`;
}

export function redactPrivateKeys(text) {
  return text.replace(privateKeyPattern, "[REDACTED]");
}

export function checkOverwrite(envPath, variableName, confirmOverwrite) {
  if (!keyVariablePattern.test(variableName)) {
    throw new Error("Invalid hunter key slot; .env was not changed.");
  }
  const existing = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  if (hasExistingValue(existing, variableName) && confirmOverwrite !== "1") {
    throw new Error(
      `${variableName} already has a value; use --confirm to overwrite it. .env was not changed.`,
    );
  }
}

export function saveExportedKey(
  envPath,
  variableName,
  confirmOverwrite,
  outputPath,
  diagnosticPath,
) {
  checkOverwrite(envPath, variableName, confirmOverwrite);
  const key = parseExportOutput(readFileSync(outputPath, "utf8"));
  const existing = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const lines = existing
    .split(/\r?\n/)
    .filter((line) => !line.startsWith(`${variableName}=`));
  lines.push(`${variableName}=${key}`);
  redactDiagnosticFile(diagnosticPath);
  writeFileSync(envPath, `${lines.filter(Boolean).join("\n")}\n`, { mode: 0o600 });
  chmodSync(envPath, 0o600);
}

export function redactDiagnosticFile(path) {
  if (existsSync(path)) {
    writeFileSync(path, redactPrivateKeys(readFileSync(path, "utf8")), { mode: 0o600 });
    chmodSync(path, 0o600);
  }
}

function runCli(args) {
  const [command, ...parameters] = args;
  if (command === "stage") {
    const [sessionPath] = parameters;
    const session = JSON.parse(readFileSync(sessionPath, "utf8"));
    return isOnchainVerified(session) ? "onchain_verified" : "not_onchain_verified";
  }
  if (command === "check") {
    checkOverwrite(parameters[0], parameters[1], parameters[2]);
    return "";
  }
  if (command === "save") {
    saveExportedKey(...parameters);
    return "";
  }
  if (command === "redact") {
    redactDiagnosticFile(parameters[0]);
    return "";
  }
  throw new Error("Unknown register-hunter helper command.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const output = runCli(process.argv.slice(2));
    if (output) process.stdout.write(`${output}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Register-hunter helper failed.");
    process.exitCode = 1;
  }
}
