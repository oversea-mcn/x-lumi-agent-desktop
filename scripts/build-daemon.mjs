import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(rootDir, "apps/desktop/resources/daemon");
const outfile = resolve(outDir, "daemon.mjs");
const binOutDir = resolve(rootDir, "apps/desktop/resources/bin");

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

// 复制当前构建平台的内置 ffmpeg / ffprobe 二进制到 resources/bin，供打包版零依赖使用
rmSync(binOutDir, { recursive: true, force: true });
mkdirSync(binOutDir, { recursive: true });

const mediaRequire = createRequire(resolve(rootDir, "packages/tools-media/package.json"));
const copyMediaBin = (srcPath, baseName) => {
  if (!srcPath || !existsSync(srcPath)) return;
  const ext = extname(srcPath) || (process.platform === "win32" ? ".exe" : "");
  const dest = resolve(binOutDir, `${baseName}${ext}`);
  copyFileSync(srcPath, dest);
  if (process.platform !== "win32") {
    chmodSync(dest, 0o755);
  }
  console.log(`[build-daemon] copied ${baseName} -> ${dest}`);
};

try {
  const ffmpegPath = mediaRequire("ffmpeg-static");
  copyMediaBin(typeof ffmpegPath === "string" ? ffmpegPath : null, "ffmpeg");
} catch {
  console.warn("[build-daemon] ffmpeg-static not resolved, skipping bundled ffmpeg");
}

try {
  const ffprobeMod = mediaRequire("ffprobe-static");
  copyMediaBin(typeof ffprobeMod?.path === "string" ? ffprobeMod.path : null, "ffprobe");
} catch {
  console.warn("[build-daemon] ffprobe-static not resolved, skipping bundled ffprobe");
}

writeFileSync(resolve(binOutDir, "arch.txt"), `${process.platform}-${process.arch}\n`, "utf8");
