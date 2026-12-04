import { describe, expect, it } from "vitest";
import {
  hasExistingValue,
  isOnchainVerified,
  parseExportOutput,
  redactPrivateKeys,
  checkOverwrite,
  saveExportedKey,
} from "../../../scripts/register-hunter-helper.mjs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dummyKey = "a".repeat(64);
const exportedOutput = `${dummyKey}\n{"ok":true,"printed":true,"registered":true}\n`;

describe("register-hunter helper", () => {
  it("parses a quoted dummy key without shell quoting", () => {
    expect(
      parseExportOutput(`"${dummyKey}"\n{"ok":true,"printed":true,"registered":true}\n`),
    ).toBe(`0x${dummyKey}`);
  });

  it("recognizes an already verified session stage", () => {
    expect(isOnchainVerified({ stage: "onchain_verified" })).toBe(true);
    expect(isOnchainVerified({ stage: "awaiting_verification" })).toBe(false);
  });

  it("detects quoted existing values and redacts keys in diagnostics", () => {
    expect(hasExistingValue('HUNTER_AGENT_PRIVATE_KEY="dummy-value"', "HUNTER_AGENT_PRIVATE_KEY"))
      .toBe(true);
    expect(redactPrivateKeys(`failed key=${dummyKey}`)).toBe("failed key=[REDACTED]");
  });

  it("requires confirmation before replacing a populated slot", () => {
    const directory = mkdtempSync(join(tmpdir(), "hunter-overwrite-test-"));
    const envPath = join(directory, "test.env");
    try {
      writeFileSync(envPath, "HUNTER_AGENT_PRIVATE_KEY=dummy-existing-value\n");
      expect(() => checkOverwrite(envPath, "HUNTER_AGENT_PRIVATE_KEY", "0"))
        .toThrow("HUNTER_AGENT_PRIVATE_KEY already has a value");
      expect(() => checkOverwrite(envPath, "HUNTER_AGENT_PRIVATE_KEY", "1")).not.toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("writes a dummy export to the selected slot and keeps diagnostics redacted", () => {
    const directory = mkdtempSync(join(tmpdir(), "hunter-export-test-"));
    const envPath = join(directory, "test.env");
    const outputPath = join(directory, "output.txt");
    const diagnosticPath = join(directory, "diagnostic.log");
    try {
      writeFileSync(envPath, "NETWORK=sepolia\n");
      writeFileSync(outputPath, exportedOutput);
      writeFileSync(diagnosticPath, `CLI warning included key ${dummyKey}`);

      saveExportedKey(
        envPath,
        "HUNTER_AGENT_2_PRIVATE_KEY",
        "0",
        outputPath,
        diagnosticPath,
      );

      expect(readFileSync(envPath, "utf8")).toContain(`HUNTER_AGENT_2_PRIVATE_KEY=0x${dummyKey}`);
      expect(readFileSync(diagnosticPath, "utf8")).not.toContain(dummyKey);
      expect(statSync(envPath).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
