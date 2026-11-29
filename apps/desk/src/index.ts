import "./load-root-env.js";
import { serve } from "@hono/node-server";
import { createDeskApp } from "./app.js";

const portValue = process.env.PORT ?? "3000";
const port = Number(portValue);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}

const { app } = createDeskApp();
serve({ fetch: app.fetch, port });
