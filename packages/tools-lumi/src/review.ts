import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  composePublishText,
  countPlatformText,
  getPlatformSpec,
  isEastAsianWide,
} from "./platforms.ts";

/**
 * 发布前确定性合规审核(迁自 lumi-mvp agent_skills/skills/review/scripts/scan_content.py)。
 *
 * 检测 only:命中是候选,是否真违规结合语境由人/模型判断。
 * 只输出真实可测的维度(compliance / sourced),测不了的如实列进 unmeasured,绝不编假分。
 */

export type FindingSeverity = "high" | "med" | "low";

export interface ReviewFinding {
  severity: FindingSeverity;
  category: string;
  detail: string;
  source: "caption" | "audio" | "on-screen" | "post" | "hashtags";
}

export interface ReviewInput {
  platform: string;
  market?: string;
  language?: string;
  title?: string;
  body: string;
  hashtags?: string[];
  ai_generated_media?: boolean;
  is_ad?: boolean;
  transcript?: string;
  onscreen_text?: string;
  unsourced_numbers?: boolean;
}

export interface ReviewResult {
  status: "ok";
  hard_block: boolean;
  checks: {
    compliance: number;
    sourced: number;
  };
  unmeasured: ["consistency", "localized"];
  findings: ReviewFinding[];
  notes: string;
}

interface SensitiveData {
  terms: Record<string, { severity?: FindingSeverity; en?: string[]; zh?: string[] }>;
  regex_patterns?: { severity: FindingSeverity; category: string; name: string; pattern: string }[];
  pii_patterns?: { name: string; pattern: string }[];
  ai_disclosure_markers: { en: string[]; zh: string[] };
  ad_disclosure_markers: { en: string[]; zh: string[] };
  banned_hashtags: Record<string, string[]>;
}

interface PlatformRule {
  restricted_terms?: Record<string, string[]>;
  banned_hashtags?: string[];
}

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), "data");

let cachedSensitive: SensitiveData | null = null;
let cachedPlatformRules: Record<string, PlatformRule> | null = null;

function loadWordlist(relpath: string): string[] {
  const full = resolve(DATA_DIR, relpath);
  try {
    return readFileSync(full, "utf8")
      .split(/\r?\n/)
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0 && !ln.startsWith("#"));
  } catch {
    return [];
  }
}

function loadSensitiveData(): SensitiveData {
  if (cachedSensitive) return cachedSensitive;
  const raw = JSON.parse(
    readFileSync(join(DATA_DIR, "sensitive_terms.json"), "utf8"),
  ) as SensitiveData;
  for (const spec of Object.values(raw.terms)) {
    for (const lang of ["en", "zh"] as const) {
      const list = spec[lang];
      if (!Array.isArray(list)) continue;
      const expanded: string[] = [];
      for (const term of list) {
        if (term.startsWith("[LOAD_EXTERNAL:")) {
          const rel = term.slice("[LOAD_EXTERNAL:".length).replace(/\]$/, "").trim();
          expanded.push(...loadWordlist(rel));
        } else if (!term.startsWith("[")) {
          expanded.push(term);
        }
      }
      const seen = new Set<string>();
      const dedup: string[] = [];
      for (const t of expanded) {
        const k = t.toLowerCase();
        if (!seen.has(k)) {
          seen.add(k);
          dedup.push(t);
        }
      }
      spec[lang] = dedup;
    }
  }
  cachedSensitive = raw;
  return raw;
}

function loadPlatformRules(): Record<string, PlatformRule> {
  if (cachedPlatformRules) return cachedPlatformRules;
  try {
    const raw = JSON.parse(readFileSync(join(DATA_DIR, "platform_rules.json"), "utf8")) as {
      platforms?: Record<string, PlatformRule>;
    };
    cachedPlatformRules = raw.platforms ?? {};
  } catch {
    cachedPlatformRules = {};
  }
  return cachedPlatformRules;
}

function hasCjk(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isEastAsianWide(cp)) return true;
  }
  return false;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchTerm(lowText: string, term: string): boolean {
  const lowTerm = term.toLowerCase();
  if (hasCjk(term)) return lowText.includes(lowTerm);
  return new RegExp(`(?<!\\w)${escapeRegExp(lowTerm)}(?!\\w)`).test(lowText);
}

/** 将 Python 正则里的内联 (?i) 转为 JS RegExp flags。 */
function compilePattern(pattern: string): RegExp {
  let flags = "";
  let src = pattern;
  if (src.startsWith("(?i)")) {
    flags += "i";
    src = src.slice(4);
  }
  return new RegExp(src, flags);
}

function scanTextSource(
  text: string,
  source: "caption" | "audio" | "on-screen",
  data: SensitiveData,
  prule: PlatformRule | undefined,
): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const low = text.toLowerCase();

  for (const [cat, spec] of Object.entries(data.terms)) {
    const sev: FindingSeverity = spec.severity ?? "med";
    for (const lang of ["en", "zh"] as const) {
      for (const term of spec[lang] ?? []) {
        if (term.startsWith("[")) continue;
        if (matchTerm(low, term)) {
          findings.push({ severity: sev, category: cat, detail: term, source });
        }
      }
    }
  }

  for (const [cat, terms] of Object.entries(prule?.restricted_terms ?? {})) {
    for (const term of terms) {
      if (matchTerm(low, term)) {
        findings.push({
          severity: "med",
          category: `${cat} (platform rule)`,
          detail: term,
          source,
        });
      }
    }
  }

  for (const p of data.regex_patterns ?? []) {
    if (compilePattern(p.pattern).test(text)) {
      findings.push({ severity: p.severity, category: p.category, detail: p.name, source });
    }
  }

  for (const p of data.pii_patterns ?? []) {
    const m = compilePattern(p.pattern).exec(text);
    if (m) {
      findings.push({
        severity: "med",
        category: "pii",
        detail: `${p.name}: ${m[0].slice(0, 24)}`,
        source,
      });
    }
  }

  return findings;
}

export function reviewContent(input: ReviewInput): ReviewResult {
  const data = loadSensitiveData();
  const rules = loadPlatformRules();
  const spec = getPlatformSpec(input.platform);
  const platformKey = spec?.id ?? input.platform.trim().toLowerCase();
  const prule = rules[platformKey === "x" ? "twitter" : platformKey] ?? rules[platformKey];

  const title = input.title ?? "";
  const body = input.body ?? "";
  const hashtags = input.hashtags ?? [];
  const caption = `${title}\n${body}`;
  const transcript = input.transcript ?? "";
  const onscreen = input.onscreen_text ?? "";

  const findings: ReviewFinding[] = [];
  for (const [src, txt] of [
    ["caption", caption],
    ["audio", transcript],
    ["on-screen", onscreen],
  ] as const) {
    if (txt.trim()) {
      findings.push(...scanTextSource(txt, src, data, prule));
    }
  }

  // 披露检查:caption / hashtags / audio / on-screen 任一处满足即可
  const allLow = `${caption}\n${hashtags.join(" ")}\n${transcript}\n${onscreen}`.toLowerCase();
  if (input.ai_generated_media) {
    const markers = [...data.ai_disclosure_markers.en, ...data.ai_disclosure_markers.zh];
    if (!markers.some((m) => allLow.includes(m.toLowerCase()))) {
      findings.push({
        severity: "med",
        category: "disclosure_missing",
        detail: "AI media but no AI-generated label in copy",
        source: "post",
      });
    }
  }
  if (input.is_ad) {
    const markers = [...data.ad_disclosure_markers.en, ...data.ad_disclosure_markers.zh];
    if (!markers.some((m) => allLow.includes(m.toLowerCase()))) {
      findings.push({
        severity: "med",
        category: "disclosure_missing",
        detail: "Ad/affiliate but no #ad / paid-partnership label",
        source: "post",
      });
    }
  }

  // Hashtag 检查
  const banned = new Set<string>([
    ...(data.banned_hashtags.all ?? []).map((t) => t.toLowerCase()),
    ...(data.banned_hashtags[platformKey] ?? []).map((t) => t.toLowerCase()),
    ...(prule?.banned_hashtags ?? []).map((t) => t.toLowerCase()),
  ]);
  for (const tag of hashtags) {
    if (banned.has(tag.toLowerCase())) {
      findings.push({
        severity: "med",
        category: "banned_hashtag",
        detail: tag,
        source: "hashtags",
      });
    }
    if (tag.includes(" ") || !tag.startsWith("#")) {
      findings.push({
        severity: "low",
        category: "hashtag_format",
        detail: tag,
        source: "hashtags",
      });
    }
    const inner = tag.startsWith("#") ? tag.slice(1) : tag;
    if (/[^\p{L}\p{N}_]/u.test(inner)) {
      findings.push({
        severity: "low",
        category: "hashtag_format",
        detail: `${tag} (illegal char)`,
        source: "hashtags",
      });
    }
  }
  if (spec) {
    if (hashtags.length > spec.hashtags.max) {
      findings.push({
        severity: "low",
        category: "hashtag_count",
        detail: `${hashtags.length} tags, max ${spec.hashtags.max}`,
        source: "hashtags",
      });
    }
    if (hashtags.length < spec.hashtags.min) {
      findings.push({
        severity: "low",
        category: "hashtag_count",
        detail: `${hashtags.length} tags, need >= ${spec.hashtags.min}`,
        source: "hashtags",
      });
    }
  }

  // 平台字数上限检查
  if (!spec) {
    findings.push({
      severity: "low",
      category: "unknown_platform",
      detail: input.platform,
      source: "caption",
    });
  } else {
    if (spec.titleLimit === null && title.trim()) {
      findings.push({
        severity: "low",
        category: "limit",
        detail: "title set but platform has no title field",
        source: "caption",
      });
    }
    if (spec.titleLimit !== null && Array.from(title).length > spec.titleLimit) {
      findings.push({
        severity: "med",
        category: "limit",
        detail: `title ${Array.from(title).length}/${spec.titleLimit} OVER`,
        source: "caption",
      });
    }
    const eff = composePublishText(body, hashtags, spec.id);
    const n = countPlatformText(eff, spec.countUnit);
    if (n > spec.bodyLimit) {
      findings.push({
        severity: "med",
        category: "limit",
        detail: `body ${n}/${spec.bodyLimit} OVER`,
        source: "caption",
      });
    }
  }

  const order: Record<FindingSeverity, number> = { high: 0, med: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);

  const sevs = new Set(findings.map((f) => f.severity));
  const compliance = sevs.has("high") ? 0 : sevs.has("med") ? 0.7 : 1;
  const unsourced = Boolean(input.unsourced_numbers);
  const sourced = unsourced ? 0 : 1;
  const hardBlock = sevs.has("high") || unsourced;
  const notes =
    findings
      .slice(0, 4)
      .map((f) => `${f.severity}:${f.category}:${f.detail}`)
      .join("；") || "通过";

  return {
    status: "ok",
    hard_block: hardBlock,
    checks: { compliance, sourced },
    unmeasured: ["consistency", "localized"],
    findings,
    notes,
  };
}
