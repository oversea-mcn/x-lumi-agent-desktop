import { describe, expect, it } from "vitest";
import { computeNextRunTimestamps, parseNaturalScheduleText } from "./local-schedule.ts";

describe("local task schedule engine", () => {
  it("parses Chinese natural language schedules into cron/interval", () => {
    expect(parseNaturalScheduleText("每周一三五 09:00 检查评论")).toEqual({
      kind: "cron",
      expr: "0 9 * * 1,3,5",
      timezone: "Asia/Shanghai",
      label: "每周一、三、五 09:00",
    });

    expect(parseNaturalScheduleText("工作日 09:30 检查广告花费")).toEqual({
      kind: "cron",
      expr: "30 9 * * 1-5",
      timezone: "Asia/Shanghai",
      label: "工作日 09:30",
    });

    expect(parseNaturalScheduleText("每 2 小时巡检新评论")).toEqual({
      kind: "interval",
      everySec: 7200,
      label: "每 2 小时",
    });

    expect(parseNaturalScheduleText("每天晚上 8 点半生成复盘")).toEqual({
      kind: "cron",
      expr: "30 20 * * *",
      timezone: "Asia/Shanghai",
      label: "每天 20:30",
    });
  });

  it("computes timezone-aware cron next runs accurately", () => {
    // 2026-12-29 08:00:00 Asia/Shanghai == 2026-12-29T00:00:00.000Z
    const baseMs = Date.parse("2026-12-29T00:00:00.000Z");
    const runs = computeNextRunTimestamps(
      { kind: "cron", expr: "0 9 * * *", timezone: "Asia/Shanghai" },
      baseMs,
      3,
    );
    expect(runs).toEqual([
      Date.parse("2026-12-29T01:00:00.000Z"),
      Date.parse("2026-12-30T01:00:00.000Z"),
      Date.parse("2026-12-31T01:00:00.000Z"),
    ]);
  });

  it("computes interval and once schedules", () => {
    const baseMs = 1_700_000_000_000;
    expect(computeNextRunTimestamps({ kind: "interval", everySec: 1800 }, baseMs, 2)).toEqual([
      baseMs + 1_800_000,
      baseMs + 3_600_000,
    ]);

    const futureIso = new Date(baseMs + 60_000).toISOString();
    expect(computeNextRunTimestamps({ kind: "once", runAt: futureIso }, baseMs, 3)).toEqual([
      baseMs + 60_000,
    ]);
  });
});
