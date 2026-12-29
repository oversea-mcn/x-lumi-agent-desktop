export interface AtMentionMatch {
  start: number;
  end: number;
  query: string;
}

/**
 * 检测光标前是否处于 `@引用` 触发态(如开头 `@`、空格/中文后 `@tik`):
 * 忽略邮箱中的 `@`(如 `foo@bar.com`,前面紧跟 ASCII 字母/数字/下划线/点时不触发)。
 */
export function detectAtMention(value: string, cursor: number): AtMentionMatch | null {
  if (cursor <= 0 || cursor > value.length) return null;
  const before = value.slice(0, cursor);
  const atIdx = before.lastIndexOf("@");
  if (atIdx < 0) return null;
  const query = before.slice(atIdx + 1);
  if (/[\s\r\n]/.test(query)) return null;
  if (atIdx > 0) {
    const prev = before[atIdx - 1] ?? "";
    if (/[A-Za-z0-9._+-]/.test(prev)) return null;
  }
  return { start: atIdx, end: cursor, query };
}

/** 选中引用项后移除触发用的 `@query` 片段,保留前后文案整洁。 */
export function removeAtMentionToken(value: string, range: AtMentionMatch): string {
  const head = value.slice(0, range.start);
  const tail = value.slice(range.end);
  if (head.endsWith(" ") && tail.startsWith(" ")) {
    return head + tail.slice(1);
  }
  return head + tail;
}
