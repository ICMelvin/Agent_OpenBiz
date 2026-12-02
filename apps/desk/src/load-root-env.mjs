import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";

const rootEnvPath = fileURLToPath(new URL("../../../.env", import.meta.url));

if (process.env.NODE_ENV !== "test" && existsSync(rootEnvPath)) {
  const result = config({ path: rootEnvPath });
  if (result.error) throw result.error;
}
