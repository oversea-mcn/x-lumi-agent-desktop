import type { LocalMediaItem } from "@lumi-desktop/shared";
import { Download, Film, Image as ImageIcon, Play, ZoomIn } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

function LazyVideoThumb({
  url,
  onError,
  className,
}: {
  url: string;
  onError: () => void;
  className: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  return (
    <div ref={ref} className="size-full">
      {visible ? (
        <video
          src={`${url}#t=0.1`}
          muted
          playsInline
          preload="metadata"
          onError={onError}
          className={className}
        >
          <track kind="captions" />
        </video>
      ) : (
        <div className="flex size-full items-center justify-center">
          <Film className="size-5 opacity-70" />
        </div>
      )}
    </div>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * 1:1 还原 x-lumi-agent/apps/web/src/components/chat/asset-card.tsx 的本地图片/视频卡片：
 * - 带加载失败占位回退，绝不出现浏览器原生裂图图标；
 * - url 变化（例如从 18700 切到 WSL 18710）自动失效旧失败态重新加载。
 */
export const LocalMediaCard = memo(function LocalMediaCard({
  item,
  url,
  onPreview,
  compact = false,
}: {
  item: LocalMediaItem;
  url: string;
  onPreview: (item: LocalMediaItem) => void;
  compact?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = Boolean(url && failedUrl === url);

  const isImage = item.kind === "image";

  if (compact) {
    return (
      <button
        type="button"
        onClick={() => onPreview(item)}
        aria-label={`预览 ${item.name}`}
        className="group flex max-w-[260px] cursor-pointer items-center gap-2.5 rounded-xl border border-border/80 bg-card p-1.5 pr-3 text-left shadow-2xs transition-colors hover:border-foreground/20"
      >
        <div className="relative size-11 shrink-0 overflow-hidden rounded-lg bg-muted/60">
          {isImage ? (
            failed || !url ? (
              <div className="flex size-full items-center justify-center text-muted-foreground">
                <ImageIcon className="size-4 opacity-60" />
              </div>
            ) : (
              <img
                src={url}
                alt={item.name}
                loading="lazy"
                decoding="async"
                onError={() => setFailedUrl(url)}
                className="size-full object-cover transition-transform duration-200 group-hover:scale-105"
              />
            )
          ) : (
            <div className="relative flex size-full items-center justify-center bg-foreground/90 text-background">
              <Film className="size-4 opacity-80" />
              <span className="pointer-events-none absolute right-0.5 bottom-0.5 grid size-4 place-items-center rounded-full bg-white/90 text-foreground shadow-xs">
                <Play className="size-2 translate-x-[0.5px] fill-current" />
              </span>
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-foreground" title={item.name}>
            {item.name}
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
            {item.sizeBytes > 0 ? formatFileSize(item.sizeBytes) : isImage ? "图片" : "视频"}
          </div>
        </div>
      </button>
    );
  }

  return (
    <div className="soft-card flex w-full items-center gap-2.5 overflow-hidden border border-border p-2 transition-colors hover:border-foreground/20 sm:w-[252px]">
      <button
        type="button"
        onClick={() => onPreview(item)}
        className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
        aria-label={`预览 ${item.name}`}
      >
        <div className="relative size-14 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-muted/60">
          {isImage ? (
            failed || !url ? (
              <div className="flex size-full items-center justify-center text-muted-foreground">
                <ImageIcon className="size-5 opacity-60" />
              </div>
            ) : (
              <>
                <img
                  src={url}
                  alt={item.name}
                  loading="lazy"
                  decoding="async"
                  onError={() => setFailedUrl(url)}
                  className="size-full object-cover transition-transform duration-200 group-hover:scale-105"
                />
                <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-foreground/25 opacity-0 transition-opacity group-hover:opacity-100">
                  <span className="grid size-6 place-items-center rounded-full bg-foreground/75 text-background shadow-xs">
                    <ZoomIn className="size-3.5" />
                  </span>
                </span>
              </>
            )
          ) : (
            <div className="relative flex size-full items-center justify-center bg-foreground/90 text-background">
              {!failed && url ? (
                <LazyVideoThumb
                  url={url}
                  onError={() => setFailedUrl(url)}
                  className="size-full object-cover opacity-90 transition-transform duration-200 group-hover:scale-105"
                />
              ) : (
                <Film className="size-5 opacity-70" />
              )}
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
                <span className="grid size-6 place-items-center rounded-full bg-white/90 text-foreground shadow-xs">
                  <Play className="size-3 translate-x-[0.5px] fill-current" />
                </span>
              </span>
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-foreground" title={item.name}>
            {item.name}
          </div>
          <div className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
            {isImage ? (
              <ImageIcon className="size-3 shrink-0 text-harbor" />
            ) : (
              <Film className="size-3 shrink-0 text-harbor" />
            )}
            <span className="truncate tabular-nums">{formatFileSize(item.sizeBytes)}</span>
            <span className="shrink-0">·</span>
            <span className="shrink-0 whitespace-nowrap text-foreground/70 group-hover:text-foreground">
              {isImage ? "点击预览" : "点击播放"}
            </span>
          </div>
        </div>
      </button>

      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          download={item.name}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          aria-label={`下载 ${item.name}`}
          title="下载文件"
        >
          <Download className="size-4" />
        </a>
      )}
    </div>
  );
});
