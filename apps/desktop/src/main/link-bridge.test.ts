import { describe, expect, it } from "vitest";
import { resolveExternalAuthUrl } from "./link-bridge.ts";

describe("resolveExternalAuthUrl", () => {
  it("wraps LumiPath social and ads open links via siteOrigin /api/auth/link-bridge", () => {
    const social =
      "https://app.lumipath.cn/api/link/social/open/GGOXRLROVM6u95jVTK8atNM9RtPRd-YzgDcCQFkl_dM";
    expect(resolveExternalAuthUrl(social, "https://staging.solomcn.com")).toBe(
      `https://staging.solomcn.com/api/auth/link-bridge?target=${encodeURIComponent(social)}`,
    );

    const ads =
      "https://app.lumipath.cn/api/link/ads/open/J22YebpaEJqo56qtdPurj4cZXzK_ZWvRgv_OO2EbgrI";
    expect(resolveExternalAuthUrl(ads, "https://www.solomcn.com")).toBe(
      `https://www.solomcn.com/api/auth/link-bridge?target=${encodeURIComponent(ads)}`,
    );
    expect(resolveExternalAuthUrl(ads, undefined)).toBe(
      `https://www.solomcn.com/api/auth/link-bridge?target=${encodeURIComponent(ads)}`,
    );
  });

  it("leaves non-LumiPath URLs untouched and rejects non-http protocols", () => {
    expect(resolveExternalAuthUrl("https://github.com/oversea-mcn/x-lumi-agent-desktop")).toBe(
      "https://github.com/oversea-mcn/x-lumi-agent-desktop",
    );
    expect(() => resolveExternalAuthUrl("javascript:alert(1)")).toThrow();
  });
});
