import { describe, expect, it } from "vitest";
import { EXECUTABLE, IllegalTransition, transition } from "./state-machine.ts";

describe("approvals state machine", () => {
  it("walks happy path pending -> approved -> executing -> succeeded", () => {
    const s1 = transition("pending", { type: "sign", by: "owner" });
    expect(s1).toBe("approved");
    expect(EXECUTABLE.has(s1)).toBe(true);
    const s2 = transition(s1, { type: "start" });
    expect(s2).toBe("executing");
    const s3 = transition(s2, { type: "succeed" });
    expect(s3).toBe("succeeded");
  });

  it("blocks executing directly from pending or failed without human action", () => {
    expect(() => transition("pending", { type: "start" })).toThrow(IllegalTransition);
    expect(() => transition("failed", { type: "start" })).toThrow(IllegalTransition);
  });

  it("allows human retry from failed -> approved", () => {
    const failed = transition("executing", { type: "fail" });
    expect(failed).toBe("failed");
    expect(transition(failed, { type: "retry", by: "owner" })).toBe("approved");
  });
});
