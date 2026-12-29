/**
 * 前端社媒正文拼装与字数计数(与 packages/lumi-mcp/src/platforms.ts 完全同源):
 * - X 按 x_weighted(东亚宽字符计 2,URL 固定计 23)
 * - YouTube 按 UTF-8 字节数(TextEncoder)
 * - TikTok 按 UTF-16
 * - Instagram / Threads / Facebook / LinkedIn / Pinterest 按 Unicode 字符数(chars)
 */

export type CountUnit = "chars" | "utf16" | "utf8_bytes" | "x_weighted";

export interface PlatformTextLimit {
  title: number | null;
  body: number;
  countUnit: CountUnit;
}

export const PLATFORM_TEXT_LIMITS: Record<string, PlatformTextLimit> = {
  tiktok: { title: null, body: 2200, countUnit: "utf16" },
  instagram: { title: null, body: 2200, countUnit: "chars" },
  youtube: { title: 100, body: 5000, countUnit: "utf8_bytes" },
  facebook: { title: null, body: 63206, countUnit: "chars" },
  threads: { title: null, body: 500, countUnit: "chars" },
  x: { title: null, body: 280, countUnit: "x_weighted" },
  pinterest: { title: 100, body: 800, countUnit: "chars" },
  linkedin: { title: 400, body: 3000, countUnit: "chars" },
};

const DEFAULT_LIMIT: PlatformTextLimit = { title: null, body: 2200, countUnit: "utf16" };
const URL_RE = /https?:\/\/\S+/g;
const UTF8_ENCODER = new TextEncoder();

export function getPlatformTextLimit(platform: string): PlatformTextLimit {
  return PLATFORM_TEXT_LIMITS[platform.trim().toLowerCase()] ?? DEFAULT_LIMIT;
}

function isEastAsianWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

export function xWeightedLength(text: string): number {
  const normalized = text.replace(URL_RE, "x".repeat(23));
  let total = 0;
  for (const ch of normalized) {
    const cp = ch.codePointAt(0) ?? 0;
    total += isEastAsianWide(cp) ? 2 : 1;
  }
  return total;
}

export function countPlatformText(text: string, unit: CountUnit): number {
  switch (unit) {
    case "utf16":
      return text.length;
    case "utf8_bytes":
      return UTF8_ENCODER.encode(text).length;
    case "x_weighted":
      return xWeightedLength(text);
    case "chars":
      return Array.from(text).length;
  }
}

export function composePublishText(body: string, hashtags: string[], platform: string): string {
  const cleanBody = body.trim();
  if (platform.trim().toLowerCase() === "reddit" || hashtags.length === 0) return cleanBody;
  const tags = hashtags.map((t) => t.trim()).filter(Boolean);
  if (tags.length === 0) return cleanBody;
  return cleanBody ? `${cleanBody}\n${tags.join(" ")}` : tags.join(" ");
}
