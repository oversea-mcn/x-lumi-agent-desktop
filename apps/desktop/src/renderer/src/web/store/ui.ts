import { create } from "zustand";
import { type OpsTab, readCurrentRoute, type ViewId } from "@/lib/router";

export type { OpsTab, ViewId };

export type ThemeMode = "light" | "dark" | "system";

const THEME_KEY = "lumi_theme_mode";

function loadTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // 忽略受限存储环境
  }
  return "system";
}

export type AccountsTab = "social" | "ads" | "chat";

interface UiState {
  view: ViewId;
  opsTab: OpsTab;
  accountsTab: AccountsTab;
  theme: ThemeMode;
  resolvedDark: boolean;
  sidebarOpen: boolean;
  toast: string | null;
  setView: (view: ViewId) => void;
  setOpsTab: (tab: OpsTab) => void;
  setAccountsTab: (tab: AccountsTab) => void;
  setTheme: (theme: ThemeMode) => void;
  setResolvedDark: (dark: boolean) => void;
  toggleSidebar: () => void;
  showToast: (msg: string) => void;
  clearToast: () => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
const initialRoute = readCurrentRoute();

export const useUiStore = create<UiState>((set) => ({
  view: initialRoute.view,
  opsTab: initialRoute.opsTab,
  accountsTab: "social",
  theme: loadTheme(),
  resolvedDark: false,
  sidebarOpen: true,
  toast: null,
  setView: (view) => set({ view }),
  setOpsTab: (opsTab) => set({ opsTab }),
  setAccountsTab: (accountsTab) => set({ accountsTab }),
  setTheme: (theme) => {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // 忽略受限存储环境
    }
    set({ theme });
  },
  setResolvedDark: (resolvedDark) => set({ resolvedDark }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: msg });
    toastTimer = setTimeout(() => set({ toast: null }), 3200);
  },
  clearToast: () => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: null });
  },
}));
