import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, type Stats, statSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { assertPathWithinRoots } from "@lumi-desktop/sandbox";
import type { LocalMediaItem } from "@lumi-desktop/shared";

const require = createRequire(import.meta.url);

const execFileAsync = promisify(execFile);

const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"]);
const SUBTITLE_EXTS = new Set([".srt", ".vtt", ".ass"]);
const DOCUMENT_EXTS = new Set([
  ".pdf",
  ".html",
  ".htm",
  ".md",
  ".markdown",
  ".txt",
  ".json",
  ".csv",
]);

export function classifyMediaExt(filePath: string): LocalMediaItem["kind"] | null {
  const ext = extname(filePath).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return "video";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (SUBTITLE_EXTS.has(ext)) return "subtitle";
  if (DOCUMENT_EXTS.has(ext)) return "document";
  return null;
}

/** 扫描工作区本地素材目录（跳过隐藏目录、node_modules，限制数量防大盘卡死）。 */
export function scanLocalMediaDir(rootDir: string, maxItems = 200): LocalMediaItem[] {
  const absRoot = resolve(rootDir);
  const results: LocalMediaItem[] = [];

  function walk(dir: string, depth: number) {
    if (depth > 4 || results.length >= maxItems) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (results.length >= maxItems) break;
      if (name.startsWith(".") || name === "node_modules" || name === "dist") continue;
      const fullPath = join(dir, name);
      let st: Stats;
      try {
        st = statSync(fullPath);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (st.isFile()) {
        const kind = classifyMediaExt(fullPath);
        if (!kind) continue;
        results.push({
          path: fullPath,
          relativePath: relative(absRoot, fullPath),
          name,
          kind,
          sizeBytes: st.size,
          modifiedAt: st.mtimeMs,
        });
      }
    }
  }

  walk(absRoot, 0);
  return results.sort((a, b) => b.modifiedAt - a.modifiedAt);
}

export interface MediaProbeResult {
  path: string;
  durationSec?: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  formatName?: string;
}

export type HardwareEncoderKind =
  | "h264_videotoolbox"
  | "h264_nvenc"
  | "h264_amf"
  | "h264_qsv"
  | "libx264";

export interface LocalMediaCapabilities {
  ffmpegPath: string | null;
  ffprobePath: string | null;
  bundled: boolean;
  hardwareEncoder: HardwareEncoderKind;
}

function isBundledBinArchCompatible(binDir: string): boolean {
  const archFile = join(binDir, "arch.txt");
  if (!existsSync(archFile)) return true;
  try {
    const builtTarget = readFileSync(archFile, "utf8").trim();
    if (!builtTarget) return true;
    const current = `${process.platform}-${process.arch}`;
    if (builtTarget === current) return true;
    // Apple Silicon 可通过 Rosetta 运行 darwin-x64，但 Intel Mac 不可运行 darwin-arm64
    if (process.platform === "darwin" && process.arch === "arm64" && builtTarget === "darwin-x64") {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

/** 获取随应用内置的 FFmpeg / FFprobe 路径（用户无需手动安装任何音视频工具）。 */
export function getBundledMediaBinaries(): {
  ffmpegPath: string | null;
  ffprobePath: string | null;
} {
  let ffmpegPath: string | null = null;
  let ffprobePath: string | null = null;

  // 1. 优先读取打包版 extraResources 注入的 LUMI_BIN_DIR
  const envBinDir = process.env.LUMI_BIN_DIR?.trim();
  if (envBinDir && existsSync(envBinDir) && isBundledBinArchCompatible(envBinDir)) {
    const ext = process.platform === "win32" ? ".exe" : "";
    const candFfmpeg = join(envBinDir, `ffmpeg${ext}`);
    const candFfprobe = join(envBinDir, `ffprobe${ext}`);
    if (existsSync(candFfmpeg)) ffmpegPath = candFfmpeg;
    if (existsSync(candFfprobe)) ffprobePath = candFfprobe;
  }

  // 2. 开发模式回退到 node_modules 静态包
  if (!ffmpegPath) {
    try {
      const raw = require("ffmpeg-static") as unknown;
      if (typeof raw === "string" && existsSync(raw)) ffmpegPath = raw;
    } catch {
      // 忽略未安装静态包场景
    }
  }
  if (!ffprobePath) {
    try {
      const raw = require("ffprobe-static") as { path?: unknown } | undefined;
      if (typeof raw?.path === "string" && existsSync(raw.path)) ffprobePath = raw.path;
    } catch {
      // 忽略未安装静态包场景
    }
  }
  return { ffmpegPath, ffprobePath };
}

async function whichSystemBin(name: string): Promise<string | null> {
  const isWin = process.platform === "win32";
  if (!isWin) {
    for (const dir of ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]) {
      const cand = join(dir, name);
      if (existsSync(cand)) return cand;
    }
  }
  try {
    const { stdout } = await execFileAsync(isWin ? "where" : "which", [name], {
      timeout: 3000,
      windowsHide: true,
      env: isWin
        ? process.env
        : {
            ...process.env,
            PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
          },
    });
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return null;
    if (isWin) {
      return lines.find((l) => /\.(exe|cmd|bat)$/i.test(l)) ?? lines[0] ?? null;
    }
    return lines[0] ?? null;
  } catch {
    return null;
  }
}

async function resolveMediaBinary(kind: "ffmpeg" | "ffprobe"): Promise<{
  path: string | null;
  bundled: boolean;
}> {
  const bundled = getBundledMediaBinaries();
  const bundledPath = kind === "ffmpeg" ? bundled.ffmpegPath : bundled.ffprobePath;
  if (bundledPath) {
    return { path: bundledPath, bundled: true };
  }
  const sysPath = await whichSystemBin(kind);
  return { path: sysPath, bundled: false };
}

/** 探测本机 FFmpeg 可用的硬件编码器（macOS VideoToolbox / Windows NVENC, AMF, QSV）。 */
export function selectBestHardwareEncoder(
  encodersStdout: string,
  platform: NodeJS.Platform = process.platform,
): HardwareEncoderKind {
  if (platform === "darwin" && encodersStdout.includes("h264_videotoolbox")) {
    return "h264_videotoolbox";
  }
  if (platform === "win32") {
    if (encodersStdout.includes("h264_nvenc")) return "h264_nvenc";
    if (encodersStdout.includes("h264_amf")) return "h264_amf";
    if (encodersStdout.includes("h264_qsv")) return "h264_qsv";
  }
  return "libx264";
}

async function detectHardwareEncoder(ffmpegPath: string | null): Promise<HardwareEncoderKind> {
  if (!ffmpegPath) return "libx264";
  try {
    const { stdout } = await execFileAsync(ffmpegPath, ["-hide_banner", "-encoders"], {
      timeout: 4000,
      windowsHide: true,
    });
    return selectBestHardwareEncoder(stdout, process.platform);
  } catch {
    return "libx264";
  }
}

export async function detectLocalMediaCapabilities(): Promise<LocalMediaCapabilities> {
  const [ffmpeg, ffprobe] = await Promise.all([
    resolveMediaBinary("ffmpeg"),
    resolveMediaBinary("ffprobe"),
  ]);
  const hardwareEncoder = await detectHardwareEncoder(ffmpeg.path);
  return {
    ffmpegPath: ffmpeg.path,
    ffprobePath: ffprobe.path,
    bundled: ffmpeg.bundled || ffprobe.bundled,
    hardwareEncoder,
  };
}

/** 解析音视频元数据（内置 ffprobe，零外部安装依赖，严格校验路径在工作区授权目录内）。 */
export async function probeMediaFile(
  filePath: string,
  allowedRoots: readonly string[],
): Promise<MediaProbeResult> {
  const safePath = assertPathWithinRoots(filePath, allowedRoots);
  const resolved = await resolveMediaBinary("ffprobe");
  if (!resolved.path) {
    throw new Error("未找到内置音视频解析组件，请重新安装应用依赖");
  }
  const { stdout } = await execFileAsync(
    resolved.path,
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,format_name:stream=codec_type,codec_name,width,height",
      "-of",
      "json",
      safePath,
    ],
    { timeout: 15_000, windowsHide: true },
  );
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
    }>;
  };
  const videoStream = parsed.streams?.find((s) => s.codec_type === "video");
  const audioStream = parsed.streams?.find((s) => s.codec_type === "audio");
  const durationNum = parsed.format?.duration ? Number(parsed.format.duration) : undefined;
  return {
    path: safePath,
    durationSec: Number.isFinite(durationNum) ? durationNum : undefined,
    width: videoStream?.width,
    height: videoStream?.height,
    videoCodec: videoStream?.codec_name,
    audioCodec: audioStream?.codec_name,
    formatName: parsed.format?.format_name,
  };
}

/** 抽取视频关键帧到工作区临时目录，供多模态模型理解视频内容（内置 ffmpeg，零安装）。 */
export async function extractVideoKeyframes(input: {
  videoPath: string;
  outputDir: string;
  allowedRoots: readonly string[];
  maxFrames?: number;
}): Promise<string[]> {
  const safeVideo = assertPathWithinRoots(input.videoPath, input.allowedRoots);
  const safeOutDir = assertPathWithinRoots(input.outputDir, input.allowedRoots);
  const maxFrames = Math.min(Math.max(input.maxFrames ?? 4, 1), 12);
  const pattern = join(safeOutDir, "frame_%02d.jpg");
  const resolved = await resolveMediaBinary("ffmpeg");
  if (!resolved.path) {
    throw new Error("未找到内置视频处理组件，请重新安装应用依赖");
  }

  await execFileAsync(
    resolved.path,
    [
      "-y",
      "-i",
      safeVideo,
      "-vf",
      "fps=1/5,scale='min(720,iw)':-2",
      "-frames:v",
      String(maxFrames),
      pattern,
    ],
    { timeout: 60_000, windowsHide: true },
  );

  return readdirSync(safeOutDir)
    .filter((f) => f.startsWith("frame_") && f.endsWith(".jpg"))
    .sort()
    .map((f) => join(safeOutDir, f));
}
