import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface BuiltinSkillMeta {
  name: string;
  description: string;
  path: string;
}

const SKILLS_CACHE_TTL_MS = 60_000;
const skillsListCache = new Map<
  string,
  { at: number; mtimeMs: number; items: BuiltinSkillMeta[] }
>();

function resolveDefaultSkillsRoot(): string {
  const fromEnv = process.env.LUMI_SKILLS_DIR?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(currentDir, "../../../resources/skills"),
    resolve(currentDir, "../skills"),
    resolve(currentDir, "skills"),
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  return candidates[0] ?? resolve(currentDir, "../../../resources/skills");
}

function parseFrontmatter(raw: string): { name?: string; description?: string; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { body: normalized };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) {
    return { body: normalized };
  }
  const header = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trim();
  let name: string | undefined;
  let description: string | undefined;

  for (const line of header.split("\n")) {
    const match = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    const key = match[1];
    const val = (match[2] ?? "").replace(/^["']|["']$/g, "").trim();
    if (key === "name" && val) name = val;
    if (key === "description" && val) description = val;
  }

  return { name, description, body };
}

/** 扫描内置社媒运营技能目录（跳过 _shared 公共引用），带 60s + mtime 内存缓存避免每轮重复读盘。 */
export function listBuiltinSkills(skillsRoot = resolveDefaultSkillsRoot()): BuiltinSkillMeta[] {
  if (!existsSync(skillsRoot)) return [];
  let mtimeMs = 0;
  try {
    mtimeMs = statSync(skillsRoot).mtimeMs;
  } catch {
    return [];
  }
  const now = Date.now();
  const cached = skillsListCache.get(skillsRoot);
  if (cached && cached.mtimeMs === mtimeMs && now - cached.at < SKILLS_CACHE_TTL_MS) {
    return cached.items;
  }

  const entries = readdirSync(skillsRoot, { withFileTypes: true });
  const results: BuiltinSkillMeta[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
    const skillFile = join(skillsRoot, entry.name, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    try {
      const raw = readFileSync(skillFile, "utf8");
      const fm = parseFrontmatter(raw);
      results.push({
        name: fm.name ?? entry.name,
        description: fm.description ?? `Lumi 运营技能：${entry.name}`,
        path: skillFile,
      });
    } catch {
      // 跳过无法读取的技能文件
    }
  }

  const sorted = results.sort((a, b) => a.name.localeCompare(b.name));
  skillsListCache.set(skillsRoot, { at: now, mtimeMs, items: sorted });
  return sorted;
}

/** 按技能名加载完整的 SKILL.md 专家操作规范。 */
export function loadBuiltinSkill(
  skillName: string,
  skillsRoot = resolveDefaultSkillsRoot(),
): { meta: BuiltinSkillMeta; content: string } | null {
  const clean = skillName.trim().replace(/^\//, "");
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(clean)) return null;
  const all = listBuiltinSkills(skillsRoot);
  const matched = all.find((s) => s.name === clean || s.path.endsWith(`/${clean}/SKILL.md`));
  if (!matched) return null;
  const raw = readFileSync(matched.path, "utf8");
  const fm = parseFrontmatter(raw);
  return { meta: matched, content: fm.body };
}
