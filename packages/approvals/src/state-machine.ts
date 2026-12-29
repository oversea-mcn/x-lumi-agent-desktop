/**
 * 不可逆外发签核卡状态机（沿用 x-lumi-agent 铁律）：
 *
 *   pending ──sign──▶ approved ──start──▶ executing ──succeed──▶ succeeded ──cancel_schedule──▶ withdrawn
 *      │                                     │
 *      ├──reject──▶ rejected                 └──fail──▶ failed ──retry(人点)──▶ approved
 *      └──withdraw──▶ withdrawn
 *
 * 无自动重试边：失败或电脑合盖休眠恢复后，只有人工显式点 retry 才回到 approved。
 */
export type ApprovalStatus =
  | "pending"
  | "approved"
  | "executing"
  | "succeeded"
  | "failed"
  | "rejected"
  | "withdrawn";

export type ApprovalEvent =
  | { type: "sign"; by: string }
  | { type: "reject"; by: string }
  | { type: "withdraw"; by?: string }
  | { type: "cancel_schedule"; by: string }
  | { type: "schedule_fail" }
  | { type: "start" }
  | { type: "succeed" }
  | { type: "fail" }
  | { type: "retry"; by: string };

const EDGES: Record<ApprovalEvent["type"], { from: ApprovalStatus; to: ApprovalStatus }> = {
  sign: { from: "pending", to: "approved" },
  reject: { from: "pending", to: "rejected" },
  withdraw: { from: "pending", to: "withdrawn" },
  cancel_schedule: { from: "succeeded", to: "withdrawn" },
  schedule_fail: { from: "succeeded", to: "failed" },
  start: { from: "approved", to: "executing" },
  succeed: { from: "executing", to: "succeeded" },
  fail: { from: "executing", to: "failed" },
  retry: { from: "failed", to: "approved" },
};

export class IllegalTransition extends Error {
  constructor(
    readonly from: ApprovalStatus,
    readonly event: ApprovalEvent["type"],
  ) {
    super(`签核卡不能从 ${from} 执行 ${event}`);
  }
}

export function transition(from: ApprovalStatus, event: ApprovalEvent): ApprovalStatus {
  const edge = EDGES[event.type];
  if (edge.from !== from) throw new IllegalTransition(from, event.type);
  return edge.to;
}

export const EXECUTABLE: ReadonlySet<ApprovalStatus> = new Set(["approved"]);
