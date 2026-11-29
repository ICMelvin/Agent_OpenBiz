import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const targetRoot = fileURLToPath(new URL("../../../targets/vault-demo", import.meta.url));
const maxSourceLength = 16_000;
const maxCapturedOutput = 8_192;

const scopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    targetId: z.string().min(1),
    allowedContractAddresses: z.record(z.string(), z.string()).refine((value) =>
      Object.values(value).every((entry) => entry.includes("ephemeral deployment")),
    ),
    sourceFiles: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
    allowedImports: z.array(z.string().min(1)),
    submittedTestPath: z.literal("pocs/SubmittedPoC.t.sol"),
    dockerImage: z.string().min(1),
    sandbox: z
      .object({
        network: z.literal("none"),
        nonRootUid: z.literal(65532),
        readOnlyRootFilesystem: z.literal(true),
        cpuLimit: z.literal(1),
        memoryLimit: z.literal("256m"),
        pidsLimit: z.literal(64),
        timeoutMs: z.number().int().positive().max(30_000),
        foundryFfi: z.literal(false),
        foundryFsPermissions: z.array(z.never()),
      })
      .strict(),
  })
  .strict();

export type PocRejectionReason =
  | "invalid_test_source"
  | "unsupported_import"
  | "network_access"
  | "ffi"
  | "filesystem_access"
  | "unbounded_loop"
  | "memory_bomb"
  | "target_not_in_scope";

export interface PocRunResult {
  status: "passed" | "failed" | "rejected" | "timed_out" | "unavailable";
  detail: string;
  rejectionReason?: PocRejectionReason;
  durationMs: number;
}

type SourceCheck =
  | { accepted: true }
  | { accepted: false; reason: PocRejectionReason; detail: string };

function stripComments(source: string): string {
  let result = "";
  let state: "code" | "line" | "block" | "single" | "double" = "code";

  for (let index = 0; index < source.length; index += 1) {
    const current = source[index] ?? "";
    const next = source[index + 1] ?? "";

    if (state === "line") {
      if (current === "\n") {
        state = "code";
        result += "\n";
      } else {
        result += " ";
      }
      continue;
    }

    if (state === "block") {
      if (current === "*" && next === "/") {
        result += "  ";
        index += 1;
        state = "code";
      } else {
        result += current === "\n" ? "\n" : " ";
      }
      continue;
    }

    if (state === "single" || state === "double") {
      result += current;
      if (current === "\\") {
        result += next;
        index += 1;
      } else if ((state === "single" && current === "'") || (state === "double" && current === '"')) {
        state = "code";
      }
      continue;
    }

    if (current === "/" && next === "/") {
      result += "  ";
      index += 1;
      state = "line";
    } else if (current === "/" && next === "*") {
      result += "  ";
      index += 1;
      state = "block";
    } else {
      result += current;
      if (current === "'") state = "single";
      if (current === '"') state = "double";
    }
  }

  return result;
}

function stripStrings(source: string): string {
  return source.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gs, (literal) =>
    literal.replace(/[^\n]/g, " "),
  );
}

export function inspectPocSource(source: string, allowedImports: string[]): SourceCheck {
  if (source.length === 0 || source.length > maxSourceLength) {
    return {
      accepted: false,
      reason: "invalid_test_source",
      detail: `PoC test source must contain 1-${maxSourceLength} characters.`,
    };
  }

  const withoutComments = stripComments(source);
  const code = stripStrings(withoutComments);
  const importStatements = [...withoutComments.matchAll(/\bimport\b[\s\S]*?;/g)];
  const importKeywords = code.match(/\bimport\b/g) ?? [];
  if (importStatements.length !== importKeywords.length) {
    return {
      accepted: false,
      reason: "unsupported_import",
      detail: "Every import must use a supported, explicit relative path.",
    };
  }

  const importedPaths: string[] = [];
  for (const statement of importStatements) {
    const paths = [...statement[0].matchAll(/["']([^"']+)["']/g)];
    if (paths.length !== 1 || !paths[0]?.[1]) {
      return {
        accepted: false,
        reason: "unsupported_import",
        detail: "Every import must name exactly one scoped Solidity file.",
      };
    }
    importedPaths.push(paths[0][1]);
  }

  if (
    !importedPaths.includes("../src/VaultDemo.sol") ||
    importedPaths.some((path) => !allowedImports.includes(path))
  ) {
    return {
      accepted: false,
      reason: "unsupported_import",
      detail: "PoC imports must be limited to the pinned VaultDemo source and test base.",
    };
  }

  if (!/\bpragma\s+solidity\b/.test(code) || !/\bfunction\s+test[A-Za-z0-9_]*\s*\(/.test(code)) {
    return {
      accepted: false,
      reason: "invalid_test_source",
      detail: "The submitted file must be a Solidity Foundry test importing VaultDemo.",
    };
  }

  if (/\b(?:https?|wss?):\/\//i.test(source) || /\b(?:createFork|createSelectFork|rpc|transact|startBroadcast)\b/i.test(code)) {
    return {
      accepted: false,
      reason: "network_access",
      detail: "Network access and fork-related cheatcodes are forbidden.",
    };
  }

  if (/\b(?:ffi|tryFfi)\b/i.test(code)) {
    return {
      accepted: false,
      reason: "ffi",
      detail: "Foundry FFI calls are forbidden.",
    };
  }

  if (/\b(?:readFile|writeFile|readLine|writeLine|readDir|removeFile|copyFile|closeFile|envString|envAddress|envUint|envOr|projectRoot)\b/i.test(code)) {
    return {
      accepted: false,
      reason: "filesystem_access",
      detail: "Filesystem and environment-reading cheatcodes are forbidden.",
    };
  }

  if (/\b(?:for|while|do)\b/i.test(code)) {
    return {
      accepted: false,
      reason: "unbounded_loop",
      detail: "Loops are not allowed in submitted PoCs.",
    };
  }

  if (
    /new\s+(?:bytes|string|u?int\d*)\s*(?:\[\])?\s*\(\s*(?:\d[\d_]{5,}|type\s*\(\s*uint\d*\s*\)\s*\.max|1\s*<<\s*\d+)\s*\)/i.test(
      code,
    )
  ) {
    return {
      accepted: false,
      reason: "memory_bomb",
      detail: "Oversized dynamic memory allocations are forbidden.",
    };
  }

  return { accepted: true };
}

async function loadPinnedScope() {
  const rawScope = await readFile(resolve(targetRoot, "scope.json"), "utf8");
  const scope = scopeSchema.parse(JSON.parse(rawScope));
  const sources = new Map<string, Buffer>();

  for (const [relativePath, expectedHash] of Object.entries(scope.sourceFiles)) {
    if (isAbsolute(relativePath)) throw new Error("Pinned PoC scope contains an absolute source path.");
    const absolutePath = resolve(targetRoot, relativePath);
    if (relative(targetRoot, absolutePath).startsWith(`..${sep}`)) {
      throw new Error("Pinned PoC scope contains a source path outside its target.");
    }
    const source = await readFile(absolutePath);
    const actualHash = createHash("sha256").update(source).digest("hex");
    if (actualHash !== expectedHash) {
      throw new Error(`Pinned PoC source hash mismatch for ${relativePath}.`);
    }
    sources.set(relativePath, source);
  }

  return { scope, sources };
}

interface DockerResult {
  exitCode: number;
  timedOut: boolean;
  outputLimitReached: boolean;
  spawnError?: string;
  durationMs: number;
}

function appendOutput(current: string, chunk: Buffer): { value: string; overflow: boolean } {
  const remaining = maxCapturedOutput - current.length;
  if (remaining <= 0) return { value: current, overflow: true };
  const addition = chunk.toString("utf8");
  if (addition.length > remaining) {
    return { value: current + addition.slice(0, remaining), overflow: true };
  }
  return { value: current + addition, overflow: false };
}

function killContainer(name: string): void {
  const killer = spawn("docker", ["kill", name], { stdio: "ignore" });
  killer.on("error", () => undefined);
}

function runDocker(image: string, stageRoot: string, timeoutMs: number): Promise<DockerResult> {
  const containerName = `bountygate-poc-${randomUUID()}`;
  const argumentsList = [
    "run",
    "--pull=never",
    "--rm",
    "--name",
    containerName,
    "--network=none",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,nodev,size=96m,uid=65532,gid=65532",
    "--tmpfs",
    "/dev/shm:ro,noexec,nosuid,nodev,size=1",
    "--cpus=1",
    "--memory=256m",
    "--memory-swap=256m",
    "--pids-limit=64",
    "--security-opt=no-new-privileges",
    "--cap-drop=ALL",
    "--user=65532:65532",
    "--env",
    "HOME=/tmp/home",
    "--env",
    "FOUNDRY_PROFILE=default",
    "--mount",
    `type=bind,source=${stageRoot},target=/scope,readonly`,
    image,
    "forge",
    "test",
    "--offline",
    "--no-cache",
    "--root",
    "/scope",
    "--match-path",
    "pocs/SubmittedPoC.t.sol",
    "--out",
    "/tmp/out",
    "--cache-path",
    "/tmp/cache",
  ];

  return new Promise((resolvePromise) => {
    const startedAt = Date.now();
    const child = spawn("docker", argumentsList, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let timedOut = false;
    let outputLimitReached = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killContainer(containerName);
      child.kill("SIGTERM");
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      const appended = appendOutput(output, chunk);
      output = appended.value;
      if (appended.overflow && !outputLimitReached) {
        outputLimitReached = true;
        killContainer(containerName);
        child.kill("SIGKILL");
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        exitCode: -1,
        timedOut: false,
        outputLimitReached: false,
        spawnError: error.code ?? "SPAWN_FAILED",
        durationMs: Date.now() - startedAt,
      });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        exitCode: code ?? -1,
        timedOut,
        outputLimitReached,
        durationMs: Date.now() - startedAt,
      });
    });
  });
}

export async function runPocTest(targetId: string, source: string): Promise<PocRunResult> {
  const startedAt = Date.now();
  let scope: Awaited<ReturnType<typeof loadPinnedScope>>["scope"];

  try {
    const pinned = await loadPinnedScope();
    scope = pinned.scope;
  } catch {
    return {
      status: "unavailable",
      detail: "Pinned PoC scope could not be loaded or verified.",
      durationMs: Date.now() - startedAt,
    };
  }

  if (targetId !== scope.targetId) {
    return {
      status: "rejected",
      detail: "Target is not included in the pinned PoC scope.",
      rejectionReason: "target_not_in_scope",
      durationMs: Date.now() - startedAt,
    };
  }

  const check = inspectPocSource(source, scope.allowedImports);
  if (!check.accepted) {
    return {
      status: "rejected",
      detail: check.detail,
      rejectionReason: check.reason,
      durationMs: Date.now() - startedAt,
    };
  }

  const tempBase = resolve(tmpdir());
  const stageRoot = await mkdtemp(resolve(tempBase, "bountygate-poc-"));
  if (!stageRoot.startsWith(`${tempBase}${sep}`)) {
    throw new Error("PoC staging directory was created outside the system temp directory.");
  }

  try {
    const pinned = await loadPinnedScope();
    for (const [relativePath, contents] of pinned.sources) {
      const destination = resolve(stageRoot, relativePath);
      await mkdir(dirname(destination), { recursive: true, mode: 0o755 });
      await writeFile(destination, contents, { mode: 0o444, flag: "wx" });
    }

    const testDestination = resolve(stageRoot, scope.submittedTestPath);
    await mkdir(dirname(testDestination), { recursive: true, mode: 0o755 });
    await writeFile(testDestination, source, { mode: 0o444, flag: "wx" });

    const result = await runDocker(scope.dockerImage, stageRoot, scope.sandbox.timeoutMs);
    if (result.timedOut) {
      return {
        status: "timed_out",
        detail: `PoC exceeded the ${scope.sandbox.timeoutMs} ms sandbox time limit.`,
        durationMs: result.durationMs,
      };
    }
    if (result.outputLimitReached) {
      return {
        status: "failed",
        detail: "PoC output exceeded the sandbox output limit.",
        durationMs: result.durationMs,
      };
    }
    if (result.spawnError) {
      return {
        status: "unavailable",
        detail: `Docker could not be started (${result.spawnError}).`,
        durationMs: result.durationMs,
      };
    }
    if (result.exitCode === 125) {
      return {
        status: "unavailable",
        detail: "Docker could not start the configured PoC sandbox container.",
        durationMs: result.durationMs,
      };
    }
    if (result.exitCode === 0) {
      return {
        status: "passed",
        detail: "Foundry PoC test passed in the isolated sandbox.",
        durationMs: result.durationMs,
      };
    }
    return {
      status: "failed",
      detail: `Foundry PoC test failed in the isolated sandbox (exit code ${result.exitCode}).`,
      durationMs: result.durationMs,
    };
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
  }
}
