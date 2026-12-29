/**
 * 将后台任务的原始错误文本收敛为面向用户的产品语义文案，
 * 避免在界面直接暴露 Python Traceback、临时文件路径、命令退出码或底层异常堆栈。
 */

const TECHNICAL_NOISE_RE =
  /traceback|file\s+"|\/tmp\/|\/usr\/|\/home\/|\/var\/|exit(?:ed)?(?:\s+with)?(?:\s+code)?\s+\d+|\b[a-z]+error:|exception:|ffmpeg|ffprobe|errno|econnrefused|etimedout|enotfound|socket hang up|fetch failed|http\s+[45]\d\d|\b50[234]\b|stack\s*trace|\bat\s+\S+\s*\(/i;

const HAS_CJK_RE = /[\u4e00-\u9fff]/;
const LINE_BREAK_RE = /[\r\n]/;
const TIMEOUT_RE = /超时|timed?\s*out|timeout|deadline/i;
const LIMIT_RE = /oom|memoryerror|out of memory|内存不足|超过\s*\d+\s*mb|安全上限/i;

export function formatTaskErrorForUser(
  rawError: string | null | undefined,
  status: "failed" | "canceled",
  operation?: string,
): string {
  const trimmed = rawError?.trim() ?? "";

  if (status === "canceled") {
    if (
      trimmed &&
      !LINE_BREAK_RE.test(trimmed) &&
      trimmed.length <= 60 &&
      HAS_CJK_RE.test(trimmed) &&
      !TECHNICAL_NOISE_RE.test(trimmed)
    ) {
      return trimmed;
    }
    return "任务已取消";
  }

  if (!trimmed) {
    return operation === "generate_video"
      ? "这次视频生成未完成，可调整描述后重试。"
      : "这次处理未完成，可稍后重试。";
  }

  if (TIMEOUT_RE.test(trimmed)) {
    return "处理耗时超出上限，已自动中止。";
  }
  if (LIMIT_RE.test(trimmed)) {
    return "素材体积或处理开销超出上限，未完成合成。";
  }

  const looksTechnical =
    LINE_BREAK_RE.test(trimmed) ||
    trimmed.length > 80 ||
    !HAS_CJK_RE.test(trimmed) ||
    TECHNICAL_NOISE_RE.test(trimmed);

  if (!looksTechnical) {
    return trimmed;
  }

  if (operation === "generate_video") {
    return "这次视频生成未完成，可调整描述后重试。";
  }
  if (operation === "run_script") {
    return "这次处理未通过校验，已跳过该步骤。";
  }
  return "这次处理未完成，可稍后重试。";
}
