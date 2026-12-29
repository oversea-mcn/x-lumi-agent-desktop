import facebookIcon from "@/assets/platforms/facebook.png";
import instagramIcon from "@/assets/platforms/instagram.png";
import linkedinIcon from "@/assets/platforms/linkedin.svg";
import metaIcon from "@/assets/platforms/meta.svg";
import pinterestIcon from "@/assets/platforms/pinterest.png";
import redditIcon from "@/assets/platforms/reddit.png";
import threadsIcon from "@/assets/platforms/threads.svg";
import tiktokIcon from "@/assets/platforms/tiktok.png";
import xIcon from "@/assets/platforms/x.svg";
import youtubeIcon from "@/assets/platforms/youtube.png";
import { cn } from "@/lib/utils";

interface IconEntry {
  src: string;
  label: string;
  invertInDark?: boolean;
}

const PLATFORM_ICONS: Record<string, IconEntry> = {
  meta: { src: metaIcon, label: "Meta" },
  instagram: { src: instagramIcon, label: "Instagram" },
  tiktok: { src: tiktokIcon, label: "TikTok" },
  youtube: { src: youtubeIcon, label: "YouTube" },
  facebook: { src: facebookIcon, label: "Facebook" },
  threads: { src: threadsIcon, label: "Threads", invertInDark: true },
  x: { src: xIcon, label: "X", invertInDark: true },
  twitter: { src: xIcon, label: "X", invertInDark: true },
  linkedin: { src: linkedinIcon, label: "LinkedIn" },
  pinterest: { src: pinterestIcon, label: "Pinterest" },
  reddit: { src: redditIcon, label: "Reddit" },
};

export function PlatformIcon({
  platform,
  className = "size-6",
}: {
  platform: string;
  className?: string;
}) {
  const key = platform.toLowerCase();
  const entry = PLATFORM_ICONS[key];
  if (!entry) {
    if (key === "whatsapp" || key === "whatsapp_business") {
      return (
        <span
          className={cn(
            "grid shrink-0 place-items-center rounded-md bg-[#25D366] text-white",
            className,
          )}
          title="WhatsApp"
        >
          <svg viewBox="0 0 24 24" className="size-[68%] fill-current" aria-hidden>
            <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91C21.95 6.45 17.5 2 12.04 2zm5.82 14.01c-.24.68-1.4 1.3-1.95 1.38-.5.08-1.13.11-1.83-.11-.42-.13-.97-.31-1.67-.61-2.94-1.27-4.86-4.23-5.01-4.43-.15-.2-1.2-1.6-1.2-3.05 0-1.45.76-2.16 1.03-2.46.27-.3.59-.37.79-.37.2 0 .4 0 .57.01.18.01.43-.07.67.51.24.59.84 2.04.91 2.19.07.15.12.32.02.52-.1.2-.15.32-.3.5-.15.17-.31.39-.44.52-.15.15-.3.31-.13.61.17.3.77 1.27 1.65 2.05 1.13 1.01 2.09 1.32 2.39 1.47.3.15.47.12.64-.07.17-.2.74-.86.94-1.16.2-.3.4-.25.67-.15.27.1 1.72.81 2.02.96.3.15.49.22.57.34.07.13.07.72-.17 1.4z" />
          </svg>
        </span>
      );
    }
    if (key === "telegram") {
      return (
        <span
          className={cn(
            "grid shrink-0 place-items-center rounded-md bg-[#229ED9] text-white",
            className,
          )}
          title="Telegram"
        >
          <svg viewBox="0 0 24 24" className="size-[66%] fill-current" aria-hidden>
            <path d="M20.66 3.72 2.93 10.56c-1.21.49-1.2 1.16-.22 1.46l4.55 1.42 10.53-6.64c.5-.3.96-.14.58.2l-8.53 7.7-.31 4.69c.46 0 .66-.21.92-.46l2.21-2.15 4.59 3.39c.85.47 1.46.23 1.67-.78l3.01-14.2c.31-1.24-.47-1.8-1.27-1.47z" />
          </svg>
        </span>
      );
    }
    if (key === "discord") {
      return (
        <span
          className={cn(
            "grid shrink-0 place-items-center rounded-md bg-[#5865F2] text-white",
            className,
          )}
          title="Discord"
        >
          <svg viewBox="0 0 24 24" className="size-[68%] fill-current" aria-hidden>
            <path d="M19.27 5.33C17.94 4.71 16.5 4.26 15 4a.09.09 0 0 0-.07.03c-.18.33-.39.76-.53 1.09a16.09 16.09 0 0 0-4.8 0c-.14-.34-.35-.76-.54-1.09-.01-.02-.04-.03-.07-.03-1.5.26-2.93.71-4.27 1.33-.01 0-.02.01-.03.02-2.72 4.07-3.47 8.03-3.1 11.95 0 .02.01.04.03.05 1.8 1.32 3.53 2.12 5.24 2.65.03.01.06 0 .07-.02.4-.55.76-1.13 1.07-1.74.02-.04 0-.08-.04-.09-.57-.22-1.11-.48-1.64-.78-.04-.02-.04-.08-.01-.11.11-.08.22-.17.33-.25.02-.02.05-.02.07-.01 3.44 1.57 7.15 1.57 10.55 0 .02-.01.05-.01.07.01.11.09.22.17.33.26.04.03.04.09-.01.11-.52.31-1.07.56-1.64.78-.04.01-.05.06-.04.09.32.61.68 1.19 1.07 1.74.03.01.06.02.09.01 1.72-.53 3.45-1.33 5.25-2.65.02-.01.03-.03.03-.05.44-4.53-.73-8.46-3.1-11.95-.01-.01-.02-.02-.04-.02zM8.52 14.91c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.84 2.12-1.89 2.12zm6.97 0c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.83 2.12-1.89 2.12z" />
          </svg>
        </span>
      );
    }
    if (key === "whop") {
      return (
        <span
          className={cn(
            "grid shrink-0 place-items-center rounded-md bg-[#FA4616] font-mono text-[10px] font-bold text-white",
            className,
          )}
          title="Whop"
        >
          W
        </span>
      );
    }
    return (
      <span
        className={cn(
          "grid shrink-0 place-items-center rounded-md bg-primary font-mono text-[10px] font-bold text-primary-foreground",
          className,
        )}
      >
        {platform.slice(0, 2).toUpperCase()}
      </span>
    );
  }
  return (
    <span className={cn("grid shrink-0 place-items-center overflow-hidden rounded-md", className)}>
      <img
        src={entry.src}
        alt={entry.label}
        className={cn("size-full object-contain", entry.invertInDark && "dark:invert")}
      />
    </span>
  );
}
