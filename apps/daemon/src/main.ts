import { homedir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { markInterruptedExecutionsFailed, openDatabase } from "@lumi-desktop/db";
import { createDaemonApp } from "./app.ts";

const port = Number.parseInt(process.env.LUMI_DAEMON_PORT ?? "18700", 10);
const host = process.env.LUMI_DAEMON_HOST ?? "127.0.0.1";
function resolveDefaultDataDir(): string {
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "LumiDesktop");
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    return join(localAppData, "LumiDesktop");
  }
  return join(homedir(), ".local", "share", "lumi-desktop");
}

const defaultDataDir = resolveDefaultDataDir();
const dbPath = process.env.LUMI_DB_PATH ?? join(defaultDataDir, "lumi.db");

const dbHandle = openDatabase(dbPath);
const recovered = markInterruptedExecutionsFailed(dbHandle.sqlite);
const { app, taskScheduler } = createDaemonApp({
  sqlite: dbHandle.sqlite,
  daemonSelfUrl: `http://127.0.0.1:${port}`,
});
taskScheduler.start(15_000);

const server = serve({
  fetch: app.fetch,
  hostname: host,
  port,
});

console.log(
  `[lumi-daemon] listening on http://${host}:${port} (db=${dbPath}, recoveredApprovals=${recovered})`,
);

function shutdown() {
  taskScheduler.stop();
  server.close(() => {
    dbHandle.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
