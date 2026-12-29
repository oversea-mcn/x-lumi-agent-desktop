/**
 * 社媒平台能力矩阵与字数计数规则(对齐 LumiPath Public API 与各平台硬上限)。
 */

export type PlatformId =
  | "tiktok"
  | "instagram"
  | "youtube"
  | "x"
  | "threads"
  | "facebook"
  | "linkedin"
  | "pinterest"
  | "reddit";

export interface PlatformSpec {
  id: PlatformId;
  displayName: string;
  titleLimit: number | null;
  bodyLimit: number;
  countUnit: "chars" | "utf16" | "utf8_bytes" | "x_weighted";
  hashtags: { min: number; max: number; allowed: boolean };
  capabilities: {
    video: boolean;
    image: boolean;
    carousel: boolean;
    pdfDocument: boolean;
    customVideoCover: boolean;
    textOnly: boolean;
  };
  notes: string;
}

const ALIASES: Record<string, PlatformId> = {
  tiktok: "tiktok",
  tt: "tiktok",
  instagram: "instagram",
  ig: "instagram",
  ins: "instagram",
  youtube: "youtube",
  yt: "youtube",
  x: "x",
  twitter: "x",
  threads: "threads",
  facebook: "facebook",
  fb: "facebook",
  linkedin: "linkedin",
  li: "linkedin",
  pinterest: "pinterest",
  pin: "pinterest",
  reddit: "reddit",
};

export const PLATFORM_SPECS: Record<PlatformId, PlatformSpec> = {
  tiktok: {
    id: "tiktok",
    displayName: "TikTok",
    titleLimit: null,
    bodyLimit: 2200,
    countUnit: "utf16",
    hashtags: { min: 3, max: 5, allowed: true },
    capabilities: {
      video: true,
      image: true,
      carousel: true,
      pdfDocument: false,
      customVideoCover: true,
      textOnly: false,
    },
    notes: "支持自定义视频封面(传自家 OSS/CDN 图片 URL);字数按 UTF-16 计,hashtags 计入总上限。",
  },
  instagram: {
    id: "instagram",
    displayName: "Instagram",
    titleLimit: null,
    bodyLimit: 2200,
    countUnit: "chars",
    hashtags: { min: 3, max: 5, allowed: true },
    capabilities: {
      video: true,
      image: true,
      carousel: true,
      pdfDocument: false,
      customVideoCover: true,
      textOnly: false,
    },
    notes: "视频规格硬限制:横向 ≤1920、码率 ≤25Mbps、≤300MB、3 秒-15 分钟、23-60fps。",
  },
  youtube: {
    id: "youtube",
    displayName: "YouTube",
    titleLimit: 100,
    bodyLimit: 5000,
    countUnit: "utf8_bytes",
    hashtags: { min: 2, max: 5, allowed: true },
    capabilities: {
      video: true,
      image: false,
      carousel: false,
      pdfDocument: false,
      customVideoCover: true,
      textOnly: false,
    },
    notes: "标题上限 100 字符,描述按 UTF-8 字节计上限 5000 bytes;支持自定义封面。",
  },
  x: {
    id: "x",
    displayName: "X (Twitter)",
    titleLimit: null,
    bodyLimit: 280,
    countUnit: "x_weighted",
    hashtags: { min: 0, max: 2, allowed: true },
    capabilities: {
      video: true,
      image: true,
      carousel: true,
      pdfDocument: false,
      customVideoCover: false,
      textOnly: true,
    },
    notes: "按加权字符计(中日韩宽字符计 2,URL 固定计 23);视频 ≤140 秒、≤512MB。",
  },
  threads: {
    id: "threads",
    displayName: "Threads",
    titleLimit: null,
    bodyLimit: 500,
    countUnit: "chars",
    hashtags: { min: 0, max: 3, allowed: true },
    capabilities: {
      video: true,
      image: true,
      carousel: true,
      pdfDocument: false,
      customVideoCover: false,
      textOnly: true,
    },
    notes: "Meta 社区准则与 IG 统一,话题标签建议 1 个。",
  },
  facebook: {
    id: "facebook",
    displayName: "Facebook",
    titleLimit: null,
    bodyLimit: 63206,
    countUnit: "chars",
    hashtags: { min: 0, max: 2, allowed: true },
    capabilities: {
      video: true,
      image: true,
      carousel: true,
      pdfDocument: false,
      customVideoCover: true,
      textOnly: true,
    },
    notes: "LumiPath /v1/posts 只返回视频帖;单帖 shares 恒为空但含 reach。",
  },
  linkedin: {
    id: "linkedin",
    displayName: "LinkedIn",
    titleLimit: null,
    bodyLimit: 3000,
    countUnit: "chars",
    hashtags: { min: 3, max: 5, allowed: true },
    capabilities: {
      video: true,
      image: true,
      carousel: true,
      pdfDocument: true,
      customVideoCover: false,
      textOnly: true,
    },
    notes: "支持 PDF 文档轮播帖。",
  },
  pinterest: {
    id: "pinterest",
    displayName: "Pinterest",
    titleLimit: 100,
    bodyLimit: 800,
    countUnit: "chars",
    hashtags: { min: 0, max: 5, allowed: true },
    capabilities: {
      video: true,
      image: true,
      carousel: false,
      pdfDocument: false,
      customVideoCover: false,
      textOnly: false,
    },
    notes:
      "发布时 title 和 description 必须分传,不要合进同一个 text;当前开放接口不支持自定义视频封面。",
  },
  reddit: {
    id: "reddit",
    displayName: "Reddit",
    titleLimit: 300,
    bodyLimit: 40000,
    countUnit: "chars",
    hashtags: { min: 0, max: 0, allowed: false },
    capabilities: {
      video: true,
      image: true,
      carousel: true,
      pdfDocument: false,
      customVideoCover: false,
      textOnly: true,
    },
    notes: "不使用 hashtag,必须有标题(≤300 字符)。",
  },
};

export function normalizePlatform(raw: string): PlatformId | null {
  const key = raw.trim().toLowerCase();
  return ALIASES[key] ?? null;
}

export function getPlatformSpec(raw: string): PlatformSpec | null {
  const id = normalizePlatform(raw);
  return id ? PLATFORM_SPECS[id] : null;
}

export function listPlatformSpecs(): PlatformSpec[] {
  return Object.values(PLATFORM_SPECS);
}

const URL_RE = /https?:\/\/\S+/g;

/** 判断字符是否为东亚宽字符(X 加权计数计 2)。 */
export function isEastAsianWide(codePoint: number): boolean {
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

export function countPlatformText(text: string, unit: PlatformSpec["countUnit"]): number {
  switch (unit) {
    case "utf16":
      return text.length;
    case "utf8_bytes":
      return Buffer.byteLength(text, "utf8");
    case "x_weighted":
      return xWeightedLength(text);
    case "chars":
      return Array.from(text).length;
  }
}

export function composePublishText(body: string, hashtags: string[], platform: PlatformId): string {
  const cleanBody = body.trim();
  if (platform === "reddit" || hashtags.length === 0) return cleanBody;
  const tags = hashtags.map((t) => t.trim()).filter(Boolean);
  if (tags.length === 0) return cleanBody;
  return cleanBody ? `${cleanBody}\n${tags.join(" ")}` : tags.join(" ");
}
