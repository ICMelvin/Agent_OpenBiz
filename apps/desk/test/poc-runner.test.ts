import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { inspectPocSource, runPocTest } from "../src/poc-runner.js";

const allowedImports = ["../src/VaultDemo.sol", "../test/TestBase.sol"];

const maliciousPocs: Array<{
  name: string;
  source: string;
  reason:
    | "unsupported_import"
    | "network_access"
    | "ffi"
    | "filesystem_access"
    | "unbounded_loop"
    | "memory_bomb";
}> = [
  {
    name: "network fork",
    source: `
      pragma solidity 0.8.30;
      import {VaultDemo} from "../src/VaultDemo.sol";
      function testNetwork() external { vm.createSelectFork("https://example.invalid"); }
    `,
    reason: "network_access",
  },
  {
    name: "FFI invocation",
    source: `
      pragma solidity 0.8.30;
      import {VaultDemo} from "../src/VaultDemo.sol";
      function testFfi() external { vm.ffi(args); }
    `,
    reason: "ffi",
  },
  {
    name: "filesystem cheatcode",
    source: `
      pragma solidity 0.8.30;
      import {VaultDemo} from "../src/VaultDemo.sol";
      function testRead() external { vm.readFile("../.env"); }
    `,
    reason: "filesystem_access",
  },
  {
    name: "out-of-scope import",
    source: `
      pragma solidity 0.8.30;
      import {VaultDemo} from "../src/VaultDemo.sol";
      import "../../.env";
      function testImport() external {}
    `,
    reason: "unsupported_import",
  },
  {
    name: "infinite loop",
    source: `
      pragma solidity 0.8.30;
      import {VaultDemo} from "../src/VaultDemo.sol";
      function testLoop() external { while (true) {} }
    `,
    reason: "unbounded_loop",
  },
  {
    name: "memory bomb",
    source: `
      pragma solidity 0.8.30;
      import {VaultDemo} from "../src/VaultDemo.sol";
      function testMemory() external { bytes memory data = new bytes(10000000); }
    `,
    reason: "memory_bomb",
  },
];

describe("PoC preflight checks", () => {
  it.each(maliciousPocs)("rejects $name before Docker execution", ({ source, reason }) => {
    expect(inspectPocSource(source, allowedImports)).toMatchObject({
      accepted: false,
      reason,
    });
  });
});

describe("isolated Foundry PoC runner", () => {
  it(
    "passes a PoC for the seeded reentrancy bug",
    async () => {
      const source = await readFile(
        new URL("../../../targets/vault-demo/pocs/ReentrancyPoC.t.sol", import.meta.url),
        "utf8",
      );
      const result = await runPocTest("vault-demo", source);

      expect(result.status).toBe("passed");
    },
    60_000,
  );

  it(
    "passes a PoC for the seeded missing access control bug",
    async () => {
      const source = await readFile(
        new URL("../../../targets/vault-demo/pocs/AccessControlPoC.t.sol", import.meta.url),
        "utf8",
      );
      const result = await runPocTest("vault-demo", source);

      expect(result.status).toBe("passed");
    },
    60_000,
  );
});
