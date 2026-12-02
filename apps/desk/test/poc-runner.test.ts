import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { dockerUnavailableDetail, inspectPocSource, runPocTest } from "../src/poc-runner.js";
import { scoreSeverity } from "../src/severity.js";

const allowedImports = ["../src/VaultDemo.sol", "../test/TestBase.sol"];
const fakeMarkerPoc = `
  pragma solidity ^0.8.30;
  import {VaultDemo} from "../src/VaultDemo.sol";
  import {TestBase} from "../test/TestBase.sol";
  contract FakeMarkerPoC is TestBase {
    function testPrintsFakeImpactMarker() external {
      address(0x000000000000000000636F6e736F6c652e6c6f67).staticcall(
        abi.encodeWithSignature(
          "log(string)",
          "BOUNTYGATE_RESULT:{\\"bugClass\\":\\"access_control\\",\\"fundsExtractedBps\\":10000}"
        )
      );
      assertEq(1, 1);
    }
  }
`;

function expectSandboxPass(result: Awaited<ReturnType<typeof runPocTest>>): void {
  if (result.status !== "passed") {
    throw new Error(`PoC test/harness did not pass (${result.status}): ${result.detail}`);
  }
}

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

describe("PoC sandbox startup diagnostics", () => {
  it("distinguishes a missing image from an unavailable Docker daemon", () => {
    expect(dockerUnavailableDetail({
      exitCode: 125,
      output: "No such image: bountygate/foundry-sandbox:v1.8.6-solc0.8.38",
    })).toContain("PoC sandbox image is missing");
    expect(dockerUnavailableDetail({
      exitCode: 125,
      output: "Cannot connect to the Docker daemon",
    })).toContain("Docker daemon is not running");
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

      expectSandboxPass(result);
      const assessment = result.assessment;
      expect(assessment).toMatchObject({
        bugClass: "reentrancy",
        impact: {
          fundsExtractedBps: 10_000,
          privilegedFunctionReached: false,
        },
      });
      if (!assessment) throw new Error("Trusted reentrancy assessment is missing.");
      expect(scoreSeverity(assessment.bugClass, assessment.impact)).toBe("high");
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

      expectSandboxPass(result);
      const assessment = result.assessment;
      expect(assessment).toMatchObject({
        bugClass: "access_control",
        impact: {
          fundsExtractedBps: 10_000,
          privilegedFunctionReached: true,
        },
      });
      if (!assessment) throw new Error("Trusted access-control assessment is missing.");
      expect(scoreSeverity(assessment.bugClass, assessment.impact)).toBe("high");
    },
    60_000,
  );

  it(
    "ignores a fake printed severity marker from a passing hunter PoC",
    async () => {
      const result = await runPocTest("vault-demo", fakeMarkerPoc);

      expectSandboxPass(result);
      expect(result.assessment).toBeUndefined();
      expect(result.detail).toContain("not match a pinned payout-eligible exploit");
    },
    60_000,
  );
});
