import { useState } from "react";

const KANA_OR_HANGUL_RE =
  /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/u;
const HAN_RE = /\p{Script=Han}/gu;
const LETTER_RE = /\p{L}/gu;

/** 还原 YouTube 等平台接口返回评论中常见的 HTML 实体与 `<br>` 换行标签。 */
export function decodeCommentHtmlEntities(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

/** 判断评论文本是否为需要翻译成中文的外语内容(排除纯中文、中文夹杂少量英文词、纯表情与链接)。 */
export function needsChineseTranslation(raw: string): boolean {
  const decoded = decodeCommentHtmlEntities(raw).trim();
  if (!decoded) return false;
  const cleaned = decoded
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@[\w.-]+/gu, " ")
    .trim();
  if (!cleaned) return false;

  const letters = cleaned.match(LETTER_RE);
  if (!letters || letters.length === 0) return false;

  if (KANA_OR_HANGUL_RE.test(cleaned)) return true;

  const hanCount = cleaned.match(HAN_RE)?.length ?? 0;
  const otherLetterCount = letters.length - hanCount;
  if (otherLetterCount === 0) return false;

  if (hanCount >= 2 && hanCount >= otherLetterCount * 0.4) return false;

  return true;
}

export interface TranslatedTextProps {
  original: string;
  translation?: string | null;
  /** 己方已发回复传 true:默认展示原文,点击「查看翻译」再切到中文。 */
  sent?: boolean;
  translating?: boolean;
  /** 尚无译文且有权限翻译时传入的按需翻译回调。 */
  onRequestTranslate?: () => void;
  className?: string;
  buttonClassName?: string;
}

export function TranslatedText({
  original,
  translation,
  sent = false,
  translating = false,
  onRequestTranslate,
  className = "",
  buttonClassName = "text-muted-foreground hover:text-foreground",
}: TranslatedTextProps) {
  const [showOriginal, setShowOriginal] = useState(sent);
  const decodedOriginal = decodeCommentHtmlEntities(original);
  const cleanedTranslation = translation?.trim() ?? "";
  const hasTranslation = Boolean(cleanedTranslation && cleanedTranslation !== decodedOriginal);
  // 已有译文且与原文相同时(如纯品牌词 "Blender" 原样返回),不再展示无效的「查看翻译」按钮
  const needsTranslate = !cleanedTranslation && needsChineseTranslation(original);
  const canRequest = needsTranslate && Boolean(onRequestTranslate);

  const displayText = hasTranslation && !showOriginal ? cleanedTranslation : decodedOriginal;

  const handleToggle = () => {
    if (hasTranslation) {
      setShowOriginal((v) => !v);
      return;
    }
    if (canRequest && !translating) {
      setShowOriginal(false);
      onRequestTranslate?.();
    }
  };

  return (
    <div className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${className}`}>
      {displayText}
      {(hasTranslation || canRequest || (needsTranslate && translating)) && (
        <button
          type="button"
          disabled={translating && !hasTranslation}
          onClick={handleToggle}
          className={`ml-2 cursor-pointer whitespace-nowrap text-xs underline-offset-2 transition-colors hover:underline disabled:cursor-default disabled:no-underline disabled:opacity-60 ${buttonClassName}`}
        >
          {translating && !hasTranslation
            ? "翻译中…"
            : hasTranslation && !showOriginal
              ? "查看原文"
              : "查看翻译"}
        </button>
      )}
    </div>
  );
}
