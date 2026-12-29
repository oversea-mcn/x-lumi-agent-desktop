/**
 * 输入框 `/` 技能命令检测与替换纯函数:
 * 仅在消息开头(允许前导空格)出现 `/query` 且光标落在该片段内时触发技能联想,
 * 避免在正文中输入 URL、日期或比例(如 9/16)时误弹出。
 */
export interface SlashSkillMatch {
  start: number;
  end: number;
  query: string;
}

const LEADING_SLASH_QUERY_RE = /^(\s*)\/([^\s/@]*)$/;
const EXISTING_LEADING_CMD_RE = /^\s*\/[a-z0-9][a-z0-9_-]{0,63}(?:\s+|$)/i;

export function detectSlashSkill(text: string, cursor: number): SlashSkillMatch | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, safeCursor);
  const m = LEADING_SLASH_QUERY_RE.exec(before);
  if (!m) return null;
  // 若光标后紧跟非空白字符,把整段 token 合并进来,方便选中后完整替换;若整段含 `/` 或 `@` 则视为路径/混用不触发
  let end = safeCursor;
  while (end < text.length && !/\s/.test(text[end] ?? "")) {
    const ch = text[end] ?? "";
    if (ch === "/" || ch === "@") return null;
    end += 1;
  }
  const start = m[1]?.length ?? 0;
  return {
    start,
    end,
    query: m[2] ?? "",
  };
}

export function applySlashSkillToken(
  text: string,
  match: SlashSkillMatch | null,
  slug: string,
): string {
  const token = `/${slug} `;
  if (match) {
    const before = text.slice(0, match.start);
    const after = text.slice(match.end).replace(/^\s+/, "");
    return `${before}${token}${after}`;
  }
  // 通过工具栏按钮点击选中:若开头已有旧的 `/xxx ` 命令则替换,否则插在最前
  if (EXISTING_LEADING_CMD_RE.test(text)) {
    const rest = text.replace(EXISTING_LEADING_CMD_RE, "");
    return `${token}${rest}`;
  }
  const trimmed = text.replace(/^\s+/, "");
  return `${token}${trimmed}`;
}
