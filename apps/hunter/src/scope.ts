import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const targetRoot = resolve(fileURLToPath(new URL("../../../targets/vault-demo/", import.meta.url)));
const targetScopeSchema = z.object({
  targetId: z.string().min(1),
  trustedPoCs: z
    .array(
      z.object({
        path: z.string().regex(/^pocs\/[A-Za-z0-9._-]+$/),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        bugClass: z.enum(["access_control", "reentrancy"]),
      }),
    )
    .min(1),
});

export interface SeededReport {
  report: {
    targetId: string;
    contractAddress: string;
    category: "access_control";
    title: string;
    description: string;
    proofOfConcept: string;
    pocTest: string;
  };
  bugClass: "access_control";
}

export async function buildSeededReport(): Promise<SeededReport> {
  const rawScope = await readFile(resolve(targetRoot, "scope.json"), "utf8");
  const scope = targetScopeSchema.parse(JSON.parse(rawScope));
  const trustedPoC = scope.trustedPoCs.find((entry) => entry.bugClass === "access_control");
  if (!trustedPoC) throw new Error("The scope has no trusted access-control PoC.");

  const sourcePath = resolve(targetRoot, trustedPoC.path);
  const relativeSourcePath = relative(targetRoot, sourcePath);
  if (isAbsolute(relativeSourcePath) || relativeSourcePath.startsWith("..")) {
    throw new Error("The trusted PoC path escaped the target scope.");
  }
  const pocTest = await readFile(sourcePath, "utf8");
  const actualHash = createHash("sha256").update(pocTest).digest("hex");
  if (actualHash !== trustedPoC.sha256) {
    throw new Error("The seeded PoC does not match the hash pinned in scope.json.");
  }

  return {
    bugClass: "access_control",
    report: {
      targetId: scope.targetId,
      contractAddress: "0x0000000000000000000000000000000000000001",
      category: "access_control",
      title: "Seeded unauthorized vault withdrawal",
      description:
        "The pinned demo PoC checks whether an unprivileged caller can reach a privileged vault function.",
      proofOfConcept: "Run the pinned seeded access-control Foundry test in the isolated sandbox.",
      pocTest,
    },
  };
}
