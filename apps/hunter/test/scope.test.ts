import { describe, expect, it } from "vitest";
import { buildSeededReport } from "../src/scope.js";

describe("pinned hunter scope", () => {
  it("loads the seeded access-control PoC only when its hash matches scope", async () => {
    const seeded = await buildSeededReport();

    expect(seeded.report.targetId).toBe("vault-demo");
    expect(seeded.report.category).toBe("access_control");
    expect(seeded.report.pocTest).toContain("testUnprivilegedCallerCanWithdrawVaultFunds");
    expect(seeded.bugClass).toBe("access_control");
  });
});
