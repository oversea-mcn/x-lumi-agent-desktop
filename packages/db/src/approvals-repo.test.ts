import { describe, expect, it } from "vitest";
import {
  createApproval,
  markInterruptedExecutionsFailed,
  OptimisticLockError,
  transitionApproval,
} from "./approvals-repo.ts";
import { openDatabase } from "./client.ts";
import { createSession, createWorkspace } from "./store.ts";

function seedWorkspaceAndSession() {
  const handle = openDatabase(":memory:");
  createWorkspace(handle.sqlite, {
    id: "ws_test1",
    name: "Brand A",
    rootDir: "/tmp/brand-a",
    defaultModel: { provider: "openrouter", modelId: "deepseek/deepseek-v3.2" },
  });
  createSession(handle.sqlite, {
    id: "ses_test1",
    workspaceId: "ws_test1",
    title: "视频发布",
  });
  return handle;
}

describe("db approvals repository", () => {
  it("enforces optimistic lock version checks", () => {
    const handle = seedWorkspaceAndSession();
    try {
      const card = createApproval(handle.sqlite, {
        id: "apr_1",
        workspaceId: "ws_test1",
        sessionId: "ses_test1",
        kind: "social_publish",
        idempotencyKey: "pub_idem_1",
        summary: "发布 TikTok 视频",
        frozenPayload: { platforms: ["tiktok"], title: "Hello" },
      });
      const signed = transitionApproval(handle.sqlite, {
        id: card.id,
        expectedVersion: 1,
        event: { type: "sign", by: "owner" },
      });
      expect(signed.status).toBe("approved");
      expect(signed.version).toBe(2);

      expect(() =>
        transitionApproval(handle.sqlite, {
          id: card.id,
          expectedVersion: 1,
          event: { type: "sign", by: "owner" },
        }),
      ).toThrow(OptimisticLockError);
    } finally {
      handle.close();
    }
  });

  it("marks interrupted executing approvals as failed on restart instead of auto-retrying", () => {
    const handle = seedWorkspaceAndSession();
    try {
      const card = createApproval(handle.sqlite, {
        id: "apr_2",
        workspaceId: "ws_test1",
        sessionId: "ses_test1",
        kind: "social_publish",
        idempotencyKey: "pub_idem_2",
        summary: "发布 YouTube Shorts",
        frozenPayload: { platforms: ["youtube"], title: "Short 1" },
      });
      const signed = transitionApproval(handle.sqlite, {
        id: card.id,
        expectedVersion: 1,
        event: { type: "sign", by: "owner" },
      });
      transitionApproval(handle.sqlite, {
        id: card.id,
        expectedVersion: signed.version,
        event: { type: "start" },
      });

      const recovered = markInterruptedExecutionsFailed(handle.sqlite);
      expect(recovered).toBe(1);
    } finally {
      handle.close();
    }
  });
});
