import lumiLogoUrl from "../assets/lumi-logo.png";

interface LumiLogoProps {
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}

const SIZE_MAP = {
  xs: "h-5 w-5 rounded-md p-0.5",
  sm: "h-7 w-7 rounded-lg p-1",
  md: "h-10 w-10 rounded-xl p-1.5",
  lg: "h-14 w-14 rounded-2xl p-2",
} as const;

export function LumiLogo({ size = "sm", className = "" }: LumiLogoProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center bg-white/95 shadow-xs ring-1 ring-black/10 ${SIZE_MAP[size]} ${className}`}
    >
      <img src={lumiLogoUrl} alt="Lumi" className="h-full w-full object-contain" />
    </span>
  );
}
