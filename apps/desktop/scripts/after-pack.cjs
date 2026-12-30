const { existsSync, readFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");

const ARCH_NAME_BY_ENUM = {
  0: "ia32",
  1: "x64",
  2: "armv7l",
  3: "arm64",
  4: "universal",
};

/**
 * electron-builder afterPack 钩子：
 * 交叉打包（例如在 Apple Silicon CI 上打包 Intel macOS x64）时，移除与目标架构不匹配的内置
 * ffmpeg/ffprobe 二进制，避免增大安装包体积并防止 Apple 公证因 Mach-O 架构不匹配而失败。
 */
exports.default = async function afterPack(context) {
  const platform = context.electronPlatformName;
  const targetArch = ARCH_NAME_BY_ENUM[context.arch] ?? String(context.arch);
  const resourcesDir =
    platform === "darwin"
      ? join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          "Contents",
          "Resources",
        )
      : join(context.appOutDir, "resources");

  const binDir = join(resourcesDir, "bin");
  const archFile = join(binDir, "arch.txt");
  if (!existsSync(archFile)) return;

  const builtTarget = readFileSync(archFile, "utf8").trim();
  const expectedTarget = `${platform}-${targetArch}`;
  if (builtTarget && builtTarget !== expectedTarget) {
    console.log(
      `[after-pack] removing mismatched bundled media binaries (${builtTarget} != ${expectedTarget}) in ${binDir}`,
    );
    rmSync(binDir, { recursive: true, force: true });
  }
};
