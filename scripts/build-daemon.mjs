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

const baseEsbuildOptions = {
  entryPoints: [resolve(rootDir, "apps/daemon/src/main.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  external: ["node:*"],
  banner: {
    js: [
      'import { createRequire as __lumiCreateRequire } from "node:module";',
      "const require = __lumiCreateRequire(import.meta.url);",
    ].join("\n"),
  },
};

/**
 * 校验 esbuild 单文件打包产物中不存在孤立未调用的 `__esm` 惰性初始化器。
 * 防止上游包声明 `sideEffects` 白名单 + 动态 `import()` 触发 esbuild 遗漏 `init_*()` 调用，
 * 导致运行期出现 `<minified> is not a constructor`。
 */
function findUncalledEsmInitializers(bundleCode) {
  const initDecls = [...bundleCode.matchAll(/\bvar (init_\w+) = __esm\(/g)].map((m) => m[1]);
  const uncalled = initDecls.filter((name) => {
    const callPattern = new RegExp(`\\b${name}\\(`, "g");
    return !callPattern.test(bundleCode);
  });
  return { total: initDecls.length, uncalled };
}

await build({
  ...baseEsbuildOptions,
  outfile,
  minify: true,
  logLevel: "info",
});

const auditResult = await build({
  ...baseEsbuildOptions,
  write: false,
  minify: false,
  logLevel: "silent",
});
const auditCode = auditResult.outputFiles[0]?.text ?? "";
const { total: esmInitCount, uncalled: uncalledEsmInits } = findUncalledEsmInitializers(auditCode);
if (uncalledEsmInits.length > 0) {
  rmSync(outfile, { force: true });
  throw new Error(
    `[build-daemon] bundle audit failed: uncalled __esm initializers detected: ${uncalledEsmInits.join(", ")}`,
  );
}

console.log(
  `[build-daemon] bundled ${outfile} (verified 0 uncalled __esm initializers across ${esmInitCount} modules)`,
);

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
