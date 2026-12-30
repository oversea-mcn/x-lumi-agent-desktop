import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { EngineKind, RuntimeOptionChoice, SessionRuntimeState } from "@lumi-desktop/shared";

export interface CachedEngineCatalog {
  engineKind: Exclude<EngineKind, "pi">;
  supportsSteer: boolean;
  models: RuntimeOptionChoice[];
  efforts: RuntimeOptionChoice[];
  defaultModel: string | null;
  defaultEffort: string | null;
  effortsByModel?: Record<string, { efforts: RuntimeOptionChoice[]; defaultEffort: string | null }>;
  updatedAt: number;
}

type CatalogFileShape = Partial<Record<Exclude<EngineKind, "pi">, CachedEngineCatalog>>;

let memoryCatalog: CatalogFileShape | null = null;
let memoryCatalogPath: string | null = null;

function catalogFilePath(): string {
  const dataDir =
    process.env.LUMI_DATA_DIR?.trim() || join(homedir(), ".local", "share", "lumi-desktop");
  return join(dataDir, "model-catalog.json");
}

function ensureLoaded(): CatalogFileShape {
  const file = catalogFilePath();
  if (memoryCatalog && memoryCatalogPath === file) return memoryCatalog;
  memoryCatalogPath = file;
  if (!existsSync(file)) {
    memoryCatalog = {};
    return memoryCatalog;
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as CatalogFileShape;
    memoryCatalog = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    memoryCatalog = {};
  }
  return memoryCatalog;
}

function persistCatalog(data: CatalogFileShape): void {
  const file = catalogFilePath();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    renameSync(tmp, file);
  } catch {
    // 落盘失败不影响内存缓存可用性
  }
}

export function getCachedEngineCatalog(
  kind: Exclude<EngineKind, "pi">,
): CachedEngineCatalog | null {
  const entry = ensureLoaded()[kind];
  if (!entry || !Array.isArray(entry.models) || entry.models.length === 0) return null;
  return entry;
}

export function getAllCachedEngineCatalogs(): CatalogFileShape {
  return { ...ensureLoaded() };
}

export function saveCachedEngineCatalog(entry: CachedEngineCatalog): void {
  if (!entry.models || entry.models.length === 0) return;
  const current = ensureLoaded();
  current[entry.engineKind] = {
    ...entry,
    updatedAt: entry.updatedAt || Date.now(),
  };
  persistCatalog(current);
}

export function catalogToRuntimeState(
  entry: CachedEngineCatalog,
  desired?: { model?: string | null; effort?: string | null },
): SessionRuntimeState {
  const currentModel = desired?.model ?? entry.defaultModel ?? entry.models[0]?.value ?? null;
  const modelEfforts =
    currentModel && entry.effortsByModel?.[currentModel]
      ? entry.effortsByModel[currentModel]
      : null;
  const efforts = modelEfforts?.efforts?.length ? modelEfforts.efforts : entry.efforts;
  let currentEffort =
    desired?.effort ??
    modelEfforts?.defaultEffort ??
    entry.defaultEffort ??
    efforts[0]?.value ??
    null;
  if (currentEffort && efforts.length > 0 && !efforts.some((e) => e.value === currentEffort)) {
    currentEffort = modelEfforts?.defaultEffort ?? efforts[0]?.value ?? null;
  }

  return {
    engineKind: entry.engineKind,
    supportsSteer: entry.supportsSteer,
    currentModel,
    models: entry.models,
    currentEffort,
    efforts,
    contextUsedTokens: 0,
    contextWindowTokens: 0,
    contextPercent: 0,
  };
}
