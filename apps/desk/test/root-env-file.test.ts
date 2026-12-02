import { describe, expect, it } from "vitest";
import { updateEnvAssignments } from "../src/root-env-file.js";

describe("root environment assignment updates", () => {
  it("adds or fills only the requested assignments", () => {
    expect(
      updateEnvAssignments(
        "NETWORK=sepolia\nDESK_PRIVATE_KEY=\n",
        { DESK_PRIVATE_KEY: "new-key", PAY_TO_ADDRESS: "0x0000000000000000000000000000000000000001" },
        false,
      ),
    ).toBe(
      "NETWORK=sepolia\nDESK_PRIVATE_KEY=new-key\nPAY_TO_ADDRESS=0x0000000000000000000000000000000000000001\n",
    );
  });

  it("requires explicit confirmation before replacing populated values", () => {
    expect(() =>
      updateEnvAssignments("DESK_PRIVATE_KEY=existing\n", { DESK_PRIVATE_KEY: "new" }, false),
    ).toThrow("DESK_PRIVATE_KEY already has a value; pass --confirm to overwrite it.");
    expect(
      updateEnvAssignments(
        "DESK_PRIVATE_KEY=existing\n",
        { DESK_PRIVATE_KEY: "new" },
        true,
      ),
    ).toBe("DESK_PRIVATE_KEY=new\n");
  });

  it("rejects duplicate variable definitions and multiline values", () => {
    expect(() =>
      updateEnvAssignments(
        "PAY_TO_ADDRESS=\nPAY_TO_ADDRESS=\n",
        { PAY_TO_ADDRESS: "0x0000000000000000000000000000000000000001" },
        false,
      ),
    ).toThrow("PAY_TO_ADDRESS is defined more than once in the root environment file.");
    expect(() =>
      updateEnvAssignments("DESK_PRIVATE_KEY=\n", { DESK_PRIVATE_KEY: "one\ntwo" }, false),
    ).toThrow("DESK_PRIVATE_KEY contains invalid line characters.");
  });
});
