import { describe, expect, it } from "vitest";
import { countPlatformText, getPlatformSpec } from "./platforms.ts";
import { reviewContent } from "./review.ts";
import { listBuiltinSkills, loadBuiltinSkill } from "./skills.ts";

describe("tools-lumi", () => {
  it("resolves platform specs and weighted character limits", () => {
    const xSpec = getPlatformSpec("twitter");
    expect(xSpec?.id).toBe("x");
    expect(xSpec?.bodyLimit).toBe(280);
    const len = countPlatformText("新品首发 https://example.com/a/b/c", "x_weighted");
    expect(len).toBe(4 * 2 + 1 + 23);
  });

  it("runs deterministic compliance review and flags PII / over-limit text", () => {
    const res = reviewContent({
      platform: "x",
      body: "联系我 test@example.com ".repeat(20),
    });
    expect(res.status).toBe("ok");
    expect(res.findings.length).toBeGreaterThan(0);
  });

  it("loads bundled Lumi social operations skills", () => {
    const skills = listBuiltinSkills();
    expect(skills.length).toBeGreaterThanOrEqual(15);
    const pub = loadBuiltinSkill("publishing");
    expect(pub?.meta.name).toBe("publishing");
    expect(pub?.content).toContain("签核");
  });
});
