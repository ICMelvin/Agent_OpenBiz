import "./load-root-env.js";
import { serve } from "@hono/node-server";
import { getNetworkConfig } from "@bountygate/gateway";
import { createDeskApp } from "./app.js";

const portValue = process.env.PORT ?? "3000";
const port = Number(portValue);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}

const { app } = createDeskApp();
const network = getNetworkConfig().name;
serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, (info) => {
  console.log(`Desk listening on http://localhost:${info.port} (NETWORK=${network})`);
});
