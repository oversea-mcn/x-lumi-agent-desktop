import type { QuotaResetInterval } from "./api";

/** 把 ISO 重置时间格式化为简洁中文日期（如「1月1日」）。 */
export function formatQuotaResetLabel(resetsAt: string | null): string | null {
  if (!resetsAt) return null;
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
}

/** 距下次重置还剩多少天（向上取整，至少 1 天）。 */
export function quotaDaysLeft(resetsAt: string | null, now: Date = new Date()): number | null {
  if (!resetsAt) return null;
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return null;
  const diff = d.getTime() - now.getTime();
  return Math.max(1, Math.ceil(diff / 86_400_000));
}

export function formatQuotaCycleLabel(limitReset: QuotaResetInterval): string {
  if (limitReset === "monthly") return "每月 1 日重置";
  if (limitReset === "weekly") return "每周一重置";
  if (limitReset === "daily") return "每日重置";
  return "";
}
