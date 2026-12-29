import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyMediaExt,
  getBundledMediaBinaries,
  scanLocalMediaDir,
  selectBestHardwareEncoder,
} from "./media.ts";

describe("tools-media", () => {
  const temps: string[] = [];

  afterEach(() => {
    for (const d of temps.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("classifies video/image/audio/subtitle extensions", () => {
    expect(classifyMediaExt("clip.MOV")).toBe("video");
    expect(classifyMediaExt("cover.webp")).toBe("image");
    expect(classifyMediaExt("voice.m4a")).toBe("audio");
    expect(classifyMediaExt("en.srt")).toBe("subtitle");
    expect(classifyMediaExt("notes.txt")).toBeNull();
  });

  it("selects best hardware encoder for Windows and macOS", () => {
    expect(selectBestHardwareEncoder(" V..... h264_videotoolbox ", "darwin")).toBe(
      "h264_videotoolbox",
    );
    expect(selectBestHardwareEncoder(" V..... h264_nvenc \n V..... h264_qsv ", "win32")).toBe(
      "h264_nvenc",
    );
    expect(selectBestHardwareEncoder(" V..... h264_amf ", "win32")).toBe("h264_amf");
    expect(selectBestHardwareEncoder(" V..... h264_qsv ", "win32")).toBe("h264_qsv");
    expect(selectBestHardwareEncoder(" V..... libx264 ", "win32")).toBe("libx264");
  });

  it("exposes bundled ffmpeg/ffprobe binary paths when installed", () => {
    const bundled = getBundledMediaBinaries();
    expect(typeof bundled.ffmpegPath === "string" || bundled.ffmpegPath === null).toBe(true);
    expect(typeof bundled.ffprobePath === "string" || bundled.ffprobePath === null).toBe(true);
  });

  it("scans workspace media files while skipping hidden files", () => {
    const dir = mkdtempSync(join(tmpdir(), "lumi-media-"));
    temps.push(dir);
    writeFileSync(join(dir, "demo.mp4"), "fake-mp4");
    writeFileSync(join(dir, "thumb.png"), "fake-png");
    writeFileSync(join(dir, ".hidden.mp4"), "skip");
    writeFileSync(join(dir, "README.md"), "skip");

    const items = scanLocalMediaDir(dir);
    expect(items.map((i) => i.name).sort()).toEqual(["demo.mp4", "thumb.png"]);
  });
});
