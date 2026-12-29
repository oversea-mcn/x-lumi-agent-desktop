import { mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(rootDir, "apps/desktop/resources/daemon");
const outfile = resolve(outDir, "daemon.mjs");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [resolve(rootDir, "apps/daemon/src/main.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  minify: true,
  external: ["node:*"],
  banner: {
    js: [
      'import { createRequire as __lumiCreateRequire } from "node:module";',
      "const require = __lumiCreateRequire(import.meta.url);",
    ].join("\n"),
  },
  logLevel: "info",
});

console.log(`[build-daemon] bundled ${outfile}`);
