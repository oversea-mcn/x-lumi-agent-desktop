import { useState } from "react";

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export interface AccountAvatarProps {
  src?: string | null;
  alt: string;
  fallbackText: string;
  imgClassName: string;
  fallbackClassName: string;
}

/**
 * 社媒账号头像：统一加 referrerPolicy="no-referrer" 防外链拦截，
 * 遇到过期签名 URL（如 TikTok / IG / FB CDN 403）或网络失败时平滑回退到首字母占位，避免裂图。
 */
export function AccountAvatar({
  src,
  alt,
  fallbackText,
  imgClassName,
  fallbackClassName,
}: AccountAvatarProps) {
  const safe = safeHttpUrl(src);
  const [failedUrl, setFailedUrl] = useState("");
  const broken = Boolean(safe) && failedUrl === safe;

  if (safe && !broken) {
    return (
      <img
        src={safe}
        alt={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(safe)}
        className={imgClassName}
      />
    );
  }

  return <span className={fallbackClassName}>{fallbackText}</span>;
}
