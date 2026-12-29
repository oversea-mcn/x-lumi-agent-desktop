/// <reference types="vite/client" />
import type { LumiDesktopBridge } from "../../preload/index.ts";

declare global {
  interface Window {
    lumiDesktop?: LumiDesktopBridge;
  }
}
