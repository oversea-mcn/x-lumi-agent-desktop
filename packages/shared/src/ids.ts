import { randomBytes } from "node:crypto";

export type IdPrefix =
  | "ws"
  | "ses"
  | "run"
  | "apr"
  | "ast"
  | "prv"
  | "tsk"
  | "trun"
  | "kno"
  | "lntf";

export function makeId(prefix: IdPrefix): string {
  return `${prefix}_${randomBytes(9).toString("hex")}`;
}

export const SAFE_ID_RE = /^[a-z]{2,4}_[a-f0-9]{8,32}$/;

export function isValidId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}
