import {
  AlertCircle,
  Check,
  ChevronDown,
  Download,
  Eye,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BatchUploadDialog } from "@/components/assets/batch-upload-dialog";
import { KnowledgePanel, type KnowledgePanelHandle } from "@/components/assets/knowledge-panel";
import { SkillsPanel, type SkillsPanelHandle } from "@/components/assets/skills-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  type AssetInfo,
  type AssetKind,
  type AssetSource,
  assetsApi,
  type Caller,
} from "@/lib/api";
import {
  cancelBackgroundUpload,
  enqueueBackgroundUploads,
  retryBackgroundUpload,
  subscribeBackgroundAssetCreated,
  useBackgroundUploads,
} from "@/lib/upload-manager";
import { dragHasFiles, formatFileSize, UPLOAD_ACCEPT } from "@/lib/uploads";

type SystemFolderFilter = "all" | "video" | "image" | "document";
type OriginFilter = "all" | "upload" | "lumi";
type MatViewMode = "list" | "grid";

const CUSTOM_FOLDER_PREFIX = "custom:";
const SYSTEM_FOLDER_IDS = new Set<string>(["all", "video", "image", "document"]);
/** 素材库仅展示视频、图片与文档(不展示内部脚本、音频包、压缩包等 file 类型资产)。 */
const LIBRARY_ASSET_KINDS: AssetKind[] = ["video", "image", "document"];
const LIBRARY_ASSET_KIND_SET = new Set<AssetKind>(LIBRARY_ASSET_KINDS);

function toCustomFolderKey(name: string): string {
  return `${CUSTOM_FOLDER_PREFIX}${name}`;
}

function parseCustomFolderName(key: string): string | null {
  return key.startsWith(CUSTOM_FOLDER_PREFIX) ? key.slice(CUSTOM_FOLDER_PREFIX.length) : null;
}

function loadSavedFolders(workspaceId: string | null): string[] {
  if (!workspaceId || typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(`lumi.assets.folders.${workspaceId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function persistSavedFolders(workspaceId: string | null, folders: string[]): void {
  if (!workspaceId || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(`lumi.assets.folders.${workspaceId}`, JSON.stringify(folders));
  } catch {
    // 忽略隐私模式配额错误
  }
}

/** 视频首帧懒加载缩略图:进入视口前不挂载 video 节点,解不出首帧时优雅回退到播放图标。 */
function VideoThumb({ url, className }: { url: string; className?: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  const [readyUrl, setReadyUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const ready = readyUrl === url;
  const failed = failedUrl === url;

  useEffect(() => {
    if (inView) return;
    const el = hostRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inView]);

  return (
    <div ref={hostRef} className={className}>
      {inView && !failed && (
        <video
          key={url}
          src={`${url}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          onLoadedData={() => setReadyUrl(url)}
          onError={() => setFailedUrl(url)}
          className={`size-full object-cover transition-opacity duration-200 ${
            ready ? "opacity-100" : "opacity-0"
          }`}
        />
      )}
    </div>
  );
}

const KIND_LABEL: Record<AssetKind, string> = {
  image: "图片",
  video: "视频",
  document: "文档",
  file: "文件",
};

const SOURCE_LABEL: Record<AssetSource, string> = {
  upload: "本地上传",
  generated: "Lumi 生成",
  deliverable: "Lumi 交付",
};

const FOLDER_META: {
  id: SystemFolderFilter;
  label: string;
  icon: typeof LayoutGrid;
}[] = [
  { id: "all", label: "全部素材", icon: LayoutGrid },
  { id: "video", label: "视频素材", icon: Film },
  { id: "image", label: "图片素材", icon: ImageIcon },
  { id: "document", label: "文档素材", icon: FileText },
];

const ORIGIN_OPTIONS: { id: OriginFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "upload", label: "我上传的" },
  { id: "lumi", label: "Lumi 生成" },
];

function isLumiAsset(source: AssetSource): boolean {
  return source === "generated" || source === "deliverable";
}

function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function formatAssetMeta(asset: AssetInfo): string {
  const parts: string[] = [KIND_LABEL[asset.kind]];
  if (asset.durationSec !== null) {
    parts.push(formatDuration(asset.durationSec));
  }
  if (asset.width && asset.height) {
    parts.push(`${asset.width}×${asset.height}`);
  }
  if (asset.bytes) {
    parts.push(formatFileSize(asset.bytes));
  }
  const uniqueTags = Array.from(new Set(asset.tags.filter(Boolean)));
  if (uniqueTags.length > 0) {
    parts.push(uniqueTags.slice(0, 2).join(" · "));
  }
  return parts.join(" · ");
}

export function AssetsView({
  identity,
  workspaceId,
  workspaceName,
  canWriteKnowledge = true,
  initialTab = "materials",
  onUseInChat,
  onUsePrompt,
  onToast,
}: {
  identity: Caller;
  workspaceId: string | null;
  workspaceName: string | null;
  canWriteKnowledge?: boolean;
  initialTab?: "materials" | "knowledge" | "skills";
  onUseInChat: (asset: AssetInfo) => void;
  onUsePrompt: (prompt: string) => void;
  onToast: (msg: string) => void;
}) {
  const [tab, setTab] = useState<"materials" | "knowledge" | "skills">(initialTab);
  const [kbCount, setKbCount] = useState<number | null>(null);
  const [skillsCount, setSkillsCount] = useState<number | null>(null);
  const [kbUploading, setKbUploading] = useState(false);
  const [assets, setAssets] = useState<AssetInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [folder, setFolder] = useState<string>("all");
  const [savedFolders, setSavedFolders] = useState<string[]>([]);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<string | null>(null);
  const [deletingFolder, setDeletingFolder] = useState(false);
  const [originFilter, setOriginFilter] = useState<OriginFilter>("all");
  const [matView, setMatView] = useState<MatViewMode>("list");
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<AssetInfo | null>(null);
  const [batchUploadOpen, setBatchUploadOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Record<string, true>>({});

  // 重命名弹窗
  const [renameTarget, setRenameTarget] = useState<AssetInfo | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);

  // 删除确认弹窗（支持单条或批量）
  const [deleteTargets, setDeleteTargets] = useState<AssetInfo[]>([]);
  const [deleting, setDeleting] = useState(false);

  const allBgJobs = useBackgroundUploads();
  const jobs = useMemo(
    () =>
      workspaceId
        ? allBgJobs.filter((j) => j.workspaceId === workspaceId && j.status !== "done")
        : [],
    [allBgJobs, workspaceId],
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const kbPanelRef = useRef<KnowledgePanelHandle>(null);
  const skillsPanelRef = useRef<SkillsPanelHandle>(null);
  const dragDepthRef = useRef(0);
  const wsGenRef = useRef(0);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadAssets = useCallback(async () => {
    if (!workspaceId) {
      setAssets([]);
      setLoadError(null);
      return;
    }
    const gen = wsGenRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await assetsApi.list(identity, workspaceId, {
        kinds: LIBRARY_ASSET_KINDS,
        limit: 100,
      });
      if (wsGenRef.current !== gen) return;
      setAssets(res.assets.filter((a) => LIBRARY_ASSET_KIND_SET.has(a.kind)));
      setBrokenImages({});
      setSelectedIds([]);
    } catch (err) {
      if (wsGenRef.current !== gen) return;
      const msg = err instanceof Error ? err.message : "加载素材失败";
      setLoadError(msg);
      onToast(msg);
    } finally {
      if (wsGenRef.current === gen) setLoading(false);
    }
  }, [identity, workspaceId, onToast]);

  useEffect(() => {
    wsGenRef.current += 1;
    setPreview(null);
    setSelectedIds([]);
    setFolder("all");
    setSavedFolders(loadSavedFolders(workspaceId));
    setCreatingFolder(false);
    setNewFolderName("");
    setDeleteFolderTarget(null);
    setDeletingFolder(false);
    setRenameTarget(null);
    setRenameDraft("");
    setRenaming(false);
    setDeleteTargets([]);
    setDeleting(false);
    setKbCount(null);
    setSkillsCount(null);
    setKbUploading(false);
    void loadAssets();
    return () => {
      wsGenRef.current += 1;
    };
  }, [loadAssets, workspaceId]);

  // 订阅全局后台上传完成事件:切页或后台传完后回到资产库立即可见
  useEffect(() => {
    if (!workspaceId) return;
    return subscribeBackgroundAssetCreated((createdWsId, created) => {
      if (createdWsId !== workspaceId) return;
      if (!LIBRARY_ASSET_KIND_SET.has(created.kind)) return;
      setAssets((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
    });
  }, [workspaceId]);

  useEffect(() => {
    if (tab !== "knowledge") setKbUploading(false);
  }, [tab]);

  // 兜底重置拖拽态(拖出窗口或松手在侧边栏时不残留遮罩)
  useEffect(() => {
    const resetDrag = () => {
      dragDepthRef.current = 0;
      setDragging(false);
    };
    window.addEventListener("dragend", resetDrag);
    window.addEventListener("drop", resetDrag);
    return () => {
      window.removeEventListener("dragend", resetDrag);
      window.removeEventListener("drop", resetDrag);
    };
  }, []);

  const activeCustomFolder = parseCustomFolderName(folder);

  const customFolders = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const f of savedFolders) {
      const clean = f.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        list.push(clean);
      }
    }
    for (const asset of assets) {
      for (const tag of asset.tags) {
        const clean = tag.trim();
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          list.push(clean);
        }
      }
    }
    return list;
  }, [savedFolders, assets]);

  const ensureSavedFolder = useCallback(
    (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      setSavedFolders((prev) => {
        if (prev.includes(clean)) return prev;
        const next = [...prev, clean];
        persistSavedFolders(workspaceId, next);
        return next;
      });
    },
    [workspaceId],
  );

  const handleCreateFolder = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFolderName.trim();
    if (!clean) return;
    ensureSavedFolder(clean);
    setFolder(toCustomFolderKey(clean));
    setSelectedIds([]);
    setNewFolderName("");
    setCreatingFolder(false);
    onToast(`已创建文件夹「${clean}」`);
  };

  const handleAddAssetsToFolder = useCallback(
    async (assetIds: string[], folderName: string) => {
      if (!workspaceId || !canWriteKnowledge || assetIds.length === 0) return;
      const clean = folderName.trim();
      if (!clean) return;
      ensureSavedFolder(clean);
      const targets = assets.filter((a) => assetIds.includes(a.id) && !a.tags.includes(clean));
      if (targets.length === 0) {
        onToast(`所选素材已在「${clean}」中`);
        return;
      }
      const gen = wsGenRef.current;
      const targetWs = workspaceId;
      let ok = 0;
      const updatedMap = new Map<string, AssetInfo>();
      for (const item of targets) {
        try {
          const updated = await assetsApi.update(identity, targetWs, item.id, {
            tags: [...item.tags, clean],
          });
          updatedMap.set(item.id, updated);
          ok += 1;
        } catch (err) {
          onToast(err instanceof Error ? err.message : `添加到「${clean}」失败`);
        }
      }
      if (wsGenRef.current !== gen || updatedMap.size === 0) return;
      setAssets((prev) => prev.map((a) => updatedMap.get(a.id) ?? a));
      setPreview((prev) => (prev ? (updatedMap.get(prev.id) ?? prev) : null));
      setSelectedIds([]);
      onToast(ok === 1 ? `已添加到「${clean}」` : `已将 ${ok} 项添加到「${clean}」`);
    },
    [assets, canWriteKnowledge, ensureSavedFolder, identity, onToast, workspaceId],
  );

  const handleRemoveAssetsFromFolder = useCallback(
    async (assetIds: string[], folderName: string) => {
      if (!workspaceId || !canWriteKnowledge || assetIds.length === 0) return;
      const clean = folderName.trim();
      const targets = assets.filter((a) => assetIds.includes(a.id) && a.tags.includes(clean));
      if (targets.length === 0) return;
      const gen = wsGenRef.current;
      const targetWs = workspaceId;
      let ok = 0;
      const updatedMap = new Map<string, AssetInfo>();
      for (const item of targets) {
        try {
          const updated = await assetsApi.update(identity, targetWs, item.id, {
            tags: item.tags.filter((t) => t !== clean),
          });
          updatedMap.set(item.id, updated);
          ok += 1;
        } catch (err) {
          onToast(err instanceof Error ? err.message : `移出「${clean}」失败`);
        }
      }
      if (wsGenRef.current !== gen || updatedMap.size === 0) return;
      setAssets((prev) => prev.map((a) => updatedMap.get(a.id) ?? a));
      setPreview((prev) => (prev ? (updatedMap.get(prev.id) ?? prev) : null));
      setSelectedIds([]);
      onToast(ok === 1 ? `已移出「${clean}」` : `已将 ${ok} 项移出「${clean}」`);
    },
    [assets, canWriteKnowledge, identity, onToast, workspaceId],
  );

  const handleDeleteFolderConfirm = async () => {
    if (!workspaceId || !deleteFolderTarget || deletingFolder) return;
    const targetName = deleteFolderTarget;
    const gen = wsGenRef.current;
    const targetWs = workspaceId;
    setDeletingFolder(true);
    const updatedMap = new Map<string, AssetInfo>();
    try {
      // 按 tag 从服务端分页拉取全量命中素材,避免工作区超过 100 条素材时遗漏清理
      const processedIds = new Set<string>();
      for (let round = 0; round < 20; round++) {
        const res = await assetsApi.list(identity, targetWs, { tag: targetName, limit: 200 });
        const batch = res.assets.filter(
          (a) => a.tags.includes(targetName) && !processedIds.has(a.id),
        );
        if (batch.length === 0) break;
        for (const item of batch) {
          processedIds.add(item.id);
          const updated = await assetsApi.update(identity, targetWs, item.id, {
            tags: item.tags.filter((t) => t !== targetName),
          });
          updatedMap.set(item.id, updated);
        }
        if (res.assets.length < 200) break;
      }
      if (wsGenRef.current !== gen) return;
      setSavedFolders((prev) => {
        const next = prev.filter((f) => f !== targetName);
        persistSavedFolders(targetWs, next);
        return next;
      });
      if (activeCustomFolder === targetName) {
        setFolder("all");
        setSelectedIds([]);
      }
      setDeleteFolderTarget(null);
      onToast(`已删除文件夹「${targetName}」，素材仍保留在全部素材中`);
    } catch (err) {
      if (wsGenRef.current === gen) {
        onToast(err instanceof Error ? err.message : "删除文件夹失败");
      }
    } finally {
      if (wsGenRef.current === gen) {
        if (updatedMap.size > 0) {
          setAssets((prev) => prev.map((a) => updatedMap.get(a.id) ?? a));
          setPreview((prev) => (prev ? (updatedMap.get(prev.id) ?? prev) : null));
        }
        setDeletingFolder(false);
      }
    }
  };

  const enqueueFiles = useCallback(
    (files: File[]) => {
      if (!canWriteKnowledge) {
        onToast("当前账号为只读权限，无法上传素材");
        return;
      }
      if (!workspaceId) {
        onToast("先选一个工作区再上传素材");
        return;
      }
      const tags = activeCustomFolder ? [activeCustomFolder] : [];
      const { skipped } = enqueueBackgroundUploads({
        caller: identity,
        workspaceId,
        entries: files.map((file) => ({ file, tags })),
        onToast,
      });
      for (const name of skipped) {
        onToast(`暂不支持「${name}」，请传图片、视频或文档`);
      }
    },
    [activeCustomFolder, canWriteKnowledge, identity, workspaceId, onToast],
  );

  const counts = useMemo(
    () => ({
      all: assets.length,
      video: assets.filter((a) => a.kind === "video").length,
      image: assets.filter((a) => a.kind === "image").length,
      document: assets.filter((a) => a.kind === "document").length,
    }),
    [assets],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((a) => {
      if (activeCustomFolder) {
        if (!a.tags.includes(activeCustomFolder)) return false;
      } else if (SYSTEM_FOLDER_IDS.has(folder) && folder !== "all" && a.kind !== folder) {
        return false;
      }
      if (originFilter === "upload" && a.source !== "upload") return false;
      if (originFilter === "lumi" && !isLumiAsset(a.source)) return false;
      if (!q) return true;
      return `${a.name} ${a.tags.join(" ")}`.toLowerCase().includes(q);
    });
  }, [activeCustomFolder, assets, folder, originFilter, query]);

  const activeFolderLabel = activeCustomFolder
    ? activeCustomFolder
    : (FOLDER_META.find((f) => f.id === folder)?.label ?? "全部素材");

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const openRename = (asset: AssetInfo) => {
    setRenameTarget(asset);
    setRenameDraft(asset.name);
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId || !renameTarget || renaming) return;
    const nextName = renameDraft.trim();
    if (!nextName || nextName === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    const gen = wsGenRef.current;
    const targetWs = workspaceId;
    const targetId = renameTarget.id;
    setRenaming(true);
    try {
      const updated = await assetsApi.update(identity, targetWs, targetId, {
        name: nextName,
      });
      if (wsGenRef.current !== gen) return;
      setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      setPreview((prev) => (prev?.id === updated.id ? updated : prev));
      setRenameTarget(null);
      onToast(`已重命名为「${updated.name}」`);
    } catch (err) {
      if (wsGenRef.current !== gen) return;
      onToast(err instanceof Error ? err.message : "重命名失败");
    } finally {
      if (wsGenRef.current === gen) setRenaming(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!workspaceId || deleteTargets.length === 0 || deleting) return;
    const gen = wsGenRef.current;
    const targetWs = workspaceId;
    const ids = deleteTargets.map((t) => t.id);
    setDeleting(true);
    const deletedIds: string[] = [];
    let failedCount = 0;
    let lastError: string | null = null;
    try {
      for (const id of ids) {
        if (wsGenRef.current !== gen) return;
        try {
          await assetsApi.remove(identity, targetWs, id);
          deletedIds.push(id);
        } catch (err) {
          failedCount += 1;
          lastError = err instanceof Error ? err.message : "删除失败";
        }
      }
      if (wsGenRef.current !== gen) return;
      if (deletedIds.length > 0) {
        const deletedSet = new Set(deletedIds);
        setAssets((prev) => prev.filter((a) => !deletedSet.has(a.id)));
        setSelectedIds((prev) => prev.filter((id) => !deletedSet.has(id)));
        setPreview((prev) => (prev && deletedSet.has(prev.id) ? null : prev));
      }
      setDeleteTargets([]);
      if (failedCount === 0) {
        onToast(deletedIds.length === 1 ? "已删除素材" : `已删除 ${deletedIds.length} 项素材`);
      } else if (ids.length === 1 && lastError) {
        onToast(lastError);
      } else {
        onToast(`已删除 ${deletedIds.length} 项，${failedCount} 项删除失败`);
      }
    } finally {
      if (wsGenRef.current === gen) setDeleting(false);
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (
      !canWriteKnowledge ||
      tab !== "materials" ||
      !workspaceId ||
      !dragHasFiles(e.dataTransfer)
    ) {
      return;
    }
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (
      !canWriteKnowledge ||
      tab !== "materials" ||
      !workspaceId ||
      !dragHasFiles(e.dataTransfer)
    ) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!canWriteKnowledge || !dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!canWriteKnowledge || !dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    if (tab !== "materials") return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length) void enqueueFiles(files);
  };

  const allFilteredSelected =
    filtered.length > 0 && filtered.every((m) => selectedIds.includes(m.id));

  const renderItemMenu = (asset: AssetInfo, triggerSize: "md" | "sm" = "md") => (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`${asset.name} 更多操作`}
          className={`grid cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground ${
            triggerSize === "sm" ? "size-6" : "size-7"
          }`}
        >
          <MoreHorizontal className={triggerSize === "sm" ? "size-3.5" : "size-4"} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-[144px] rounded-lg border border-border bg-popover p-1 text-xs shadow-md"
        >
          <DropdownMenu.Item
            onSelect={() => setPreview(asset)}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-foreground outline-none hover:bg-muted data-[highlighted]:bg-muted"
          >
            <Eye className="size-3.5 text-muted-foreground" />
            预览
          </DropdownMenu.Item>
          <DropdownMenu.Item asChild>
            <a
              href={asset.url}
              target="_blank"
              rel="noopener noreferrer"
              download={asset.name}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-foreground outline-none hover:bg-muted data-[highlighted]:bg-muted"
            >
              <Download className="size-3.5 text-muted-foreground" />
              下载
            </a>
          </DropdownMenu.Item>
          {canWriteKnowledge && (
            <>
              <DropdownMenu.Separator className="my-1 h-px bg-border" />
              <div className="px-2 py-1 text-[10.5px] font-medium text-muted-foreground">
                添加到文件夹
              </div>
              {customFolders.length === 0 ? (
                <DropdownMenu.Item
                  onSelect={() => setCreatingFolder(true)}
                  className="flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-muted-foreground outline-none hover:bg-muted hover:text-foreground data-[highlighted]:bg-muted"
                >
                  <FolderPlus className="size-3.5" />
                  新建文件夹…
                </DropdownMenu.Item>
              ) : (
                customFolders.map((cf) => {
                  const added = asset.tags.includes(cf);
                  return (
                    <DropdownMenu.Item
                      key={cf}
                      onSelect={() =>
                        void (added
                          ? handleRemoveAssetsFromFolder([asset.id], cf)
                          : handleAddAssetsToFolder([asset.id], cf))
                      }
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-foreground outline-none hover:bg-muted data-[highlighted]:bg-muted"
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                        <FolderInput className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">{cf}</span>
                      </span>
                      {added && <Check className="size-3 shrink-0 text-foreground" />}
                    </DropdownMenu.Item>
                  );
                })
              )}
              {activeCustomFolder && (
                <DropdownMenu.Item
                  onSelect={() => void handleRemoveAssetsFromFolder([asset.id], activeCustomFolder)}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-muted-foreground outline-none hover:bg-muted hover:text-foreground data-[highlighted]:bg-muted"
                >
                  移出此文件夹
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Separator className="my-1 h-px bg-border" />
              <DropdownMenu.Item
                onSelect={() => openRename(asset)}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-foreground outline-none hover:bg-muted data-[highlighted]:bg-muted"
              >
                <Pencil className="size-3.5 text-muted-foreground" />
                重命名
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => setDeleteTargets([asset])}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-destructive outline-none hover:bg-destructive/10 data-[highlighted]:bg-destructive/10"
              >
                <Trash2 className="size-3.5" />
                删除
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );

  return (
    <section
      aria-label="资产库"
      className="relative h-full overflow-y-auto px-7 py-5 [scrollbar-gutter:stable]"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={UPLOAD_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const list = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          if (list.length) void enqueueFiles(list);
        }}
      />

      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-4">
        {/* 顶部单行栏（对齐原型 AssetsView / AccountsView / OpsView） */}
        <header className="flex min-h-11 flex-wrap items-stretch justify-between gap-3 border-b border-border/80">
          <div className="flex flex-wrap items-stretch gap-4">
            <h1 className="flex items-center pt-0.5 pb-2.5 text-[20px] font-semibold tracking-tight text-foreground">
              资产库
            </h1>
            {workspaceId && (
              <>
                <span aria-hidden className="mb-1.5 h-4 w-px self-center bg-border" />
                <div className="flex items-stretch gap-5">
                  <button
                    type="button"
                    onClick={() => setTab("materials")}
                    className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                      tab === "materials"
                        ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                        : "font-medium text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    素材库
                    <span className="text-xs font-normal tabular-nums text-muted-foreground/80">
                      {counts.all}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("knowledge")}
                    className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                      tab === "knowledge"
                        ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                        : "font-medium text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    知识库
                    {kbCount !== null && (
                      <span className="text-xs font-normal tabular-nums text-muted-foreground/80">
                        {kbCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("skills")}
                    className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                      tab === "skills"
                        ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                        : "font-medium text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    技能
                    {skillsCount !== null && (
                      <span className="text-xs font-normal tabular-nums text-muted-foreground/80">
                        {skillsCount}
                      </span>
                    )}
                  </button>
                </div>
              </>
            )}
          </div>

          {workspaceId && (
            <div className="flex items-center gap-2 pb-2">
              {tab === "materials" ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={loading}
                    onClick={() => void loadAssets()}
                  >
                    <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
                    刷新
                  </Button>
                  {canWriteKnowledge && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setBatchUploadOpen(true)}>
                        <FolderOpen className="size-3.5" />
                        文件夹上传
                      </Button>
                      <Button size="sm" onClick={() => fileInputRef.current?.click()}>
                        <Upload className="size-3.5" />
                        上传素材
                      </Button>
                    </>
                  )}
                </>
              ) : tab === "knowledge" ? (
                canWriteKnowledge && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => kbPanelRef.current?.openReorganize()}
                    >
                      <Sparkles className="size-3.5" />
                      重新整理品牌资料
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={kbUploading}
                      onClick={() => kbPanelRef.current?.triggerUploadFile()}
                    >
                      {kbUploading ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Upload className="size-3.5" />
                      )}
                      上传文件
                    </Button>
                    <Button size="sm" onClick={() => kbPanelRef.current?.openCreate()}>
                      <Plus className="size-3.5" />
                      新建知识文档
                    </Button>
                  </>
                )
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => skillsPanelRef.current?.refresh()}
                  >
                    <RefreshCw className="size-3.5" />
                    刷新
                  </Button>
                  {canWriteKnowledge && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onUsePrompt("帮我创建一个新技能：")}
                      >
                        <Sparkles className="size-3.5" />
                        对话新建
                      </Button>
                      <Button size="sm" onClick={() => skillsPanelRef.current?.openCreate()}>
                        <Plus className="size-3.5" />
                        新建技能
                      </Button>
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </header>

        {!workspaceId ? (
          <div className="flex min-h-[420px] flex-col items-center justify-center gap-2 rounded-xl border border-border/80 bg-card py-16 text-center">
            <p className="text-sm font-medium text-foreground">还没有选中工作区</p>
            <p className="text-xs text-muted-foreground">
              在左侧切换或新建工作区后即可上传和管理素材与知识库。
            </p>
          </div>
        ) : tab === "knowledge" ? (
          <KnowledgePanel
            ref={kbPanelRef}
            identity={identity}
            workspaceId={workspaceId}
            workspaceName={workspaceName}
            canWrite={canWriteKnowledge}
            onCountChange={setKbCount}
            onUploadingChange={setKbUploading}
            onToast={onToast}
          />
        ) : tab === "skills" ? (
          <SkillsPanel
            key={workspaceId}
            ref={skillsPanelRef}
            identity={identity}
            workspaceId={workspaceId}
            canWrite={canWriteKnowledge}
            onCountChange={setSkillsCount}
            onUsePrompt={onUsePrompt}
            onToast={onToast}
          />
        ) : (
          /* 素材库：Finder 式统一双栏卡片 */
          <div className="grid min-h-[520px] overflow-hidden rounded-xl border border-border/80 bg-card md:grid-cols-[208px_minmax(0,1fr)]">
            {/* 左侧文件夹栏 */}
            <aside className="flex flex-col border-b border-border/60 bg-muted/25 p-2.5 md:border-r md:border-b-0">
              <div className="mb-1.5 px-2 pt-0.5 text-[11px] font-medium text-muted-foreground">
                文件夹
              </div>
              <nav className="space-y-0.5">
                {FOLDER_META.map((f) => {
                  const Icon = f.icon;
                  const active = folder === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setFolder(f.id);
                        setSelectedIds([]);
                      }}
                      className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors ${
                        active
                          ? "bg-muted font-medium text-foreground"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                      }`}
                    >
                      <Icon className="size-3.5 shrink-0" />
                      <span className="flex-1 truncate">{f.label}</span>
                      <span className="font-mono text-[11px] tabular-nums opacity-65">
                        {counts[f.id]}
                      </span>
                    </button>
                  );
                })}

                <div className="my-2 border-t border-border/60" />

                {customFolders.map((cf) => {
                  const key = toCustomFolderKey(cf);
                  const active = folder === key;
                  const cnt = assets.filter((a) => a.tags.includes(cf)).length;
                  return (
                    <div
                      key={cf}
                      className={`group flex items-center rounded-lg pr-1 transition-colors ${
                        active
                          ? "bg-card font-medium text-foreground shadow-2xs ring-1 ring-border/70"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setFolder(key);
                          setSelectedIds([]);
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-[13px]"
                      >
                        <Folder className="size-3.5 shrink-0" />
                        <span className="flex-1 truncate">{cf}</span>
                        <span className="font-mono text-[11px] tabular-nums opacity-65">{cnt}</span>
                      </button>
                      {canWriteKnowledge && (
                        <button
                          type="button"
                          aria-label={`删除文件夹 ${cf}`}
                          onClick={() => setDeleteFolderTarget(cf)}
                          className="hidden size-6 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-background/70 hover:text-destructive group-hover:grid"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      )}
                    </div>
                  );
                })}

                {canWriteKnowledge &&
                  (creatingFolder ? (
                    <form onSubmit={handleCreateFolder} className="mt-1 space-y-1.5 px-1">
                      <Input
                        autoFocus
                        value={newFolderName}
                        onChange={(e) => setNewFolderName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setCreatingFolder(false);
                            setNewFolderName("");
                          }
                        }}
                        placeholder="输入文件夹名称…"
                        maxLength={60}
                        className="h-7.5 bg-card text-xs"
                      />
                      <div className="flex justify-end gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            setCreatingFolder(false);
                            setNewFolderName("");
                          }}
                        >
                          取消
                        </Button>
                        <Button type="submit" size="xs" disabled={!newFolderName.trim()}>
                          创建
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCreatingFolder(true)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    >
                      <FolderPlus className="size-3.5" />
                      新建文件夹
                    </button>
                  ))}
              </nav>
            </aside>

            {/* 右侧内容区 */}
            <div className="relative flex min-w-0 flex-col">
              {/* 工具栏：当前文件夹名 + 来源筛选 + 搜索 + 视图切换 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-5 py-3">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex items-baseline gap-2">
                    <span className="text-[13.5px] font-semibold text-foreground">
                      {activeFolderLabel}
                    </span>
                    <span className="font-mono text-[11.5px] text-muted-foreground tabular-nums">
                      {filtered.length} 项
                    </span>
                  </div>
                  <div className="inline-flex rounded-lg bg-muted p-0.5 text-[11.5px]">
                    {ORIGIN_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setOriginFilter(opt.id);
                          setSelectedIds([]);
                        }}
                        className={`cursor-pointer rounded-md px-2.5 py-1 transition-colors ${
                          originFilter === opt.id
                            ? "bg-card font-medium text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative w-56">
                    <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
                    <Input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索素材名称或标签…"
                      className="h-8 bg-muted/30 pl-8 text-xs"
                    />
                  </div>
                  <div className="inline-flex rounded-lg bg-muted p-0.5">
                    <button
                      type="button"
                      aria-label="列表视图"
                      onClick={() => setMatView("list")}
                      className={`grid size-7 cursor-pointer place-items-center rounded-md transition-colors ${
                        matView === "list"
                          ? "bg-card text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <List className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="网格视图"
                      onClick={() => setMatView("grid")}
                      className={`grid size-7 cursor-pointer place-items-center rounded-md transition-colors ${
                        matView === "grid"
                          ? "bg-card text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <LayoutGrid className="size-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* 上传进度队列 */}
              {jobs.length > 0 && (
                <div className="space-y-1.5 border-b border-border/60 bg-muted/20 px-5 py-2.5">
                  {jobs.map((job) => (
                    <div
                      key={job.id}
                      className="flex items-center gap-3 rounded-lg border border-border/70 bg-card px-3 py-2 text-xs"
                    >
                      {job.status === "error" ? (
                        <AlertCircle className="size-4 shrink-0 text-destructive" />
                      ) : (
                        <Loader2 className="size-4 shrink-0 animate-spin text-tide" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-foreground">{job.name}</span>
                          {job.status === "error" ? (
                            <span className="text-destructive">{job.error ?? "上传失败"}</span>
                          ) : (
                            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                              {job.stage ? `${job.stage} · ` : ""}
                              {job.progress}%
                            </span>
                          )}
                        </div>
                        {job.status !== "error" && (
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-tide transition-all"
                              style={{ width: `${job.progress}%` }}
                            />
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {job.status === "error" && (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => retryBackgroundUpload(job.id)}
                          >
                            续传
                          </Button>
                        )}
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={job.status === "error" ? "关闭" : "取消上传"}
                          onClick={() => cancelBackgroundUpload(job.id)}
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* 内容主体 */}
              <div className="flex-1">
                {loadError ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
                    <p className="text-sm font-medium text-foreground">素材列表暂时没加载出来</p>
                    <p className="text-xs text-muted-foreground">{loadError}</p>
                    <Button size="sm" variant="outline" onClick={() => void loadAssets()}>
                      重新加载
                    </Button>
                  </div>
                ) : loading && assets.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
                    <Loader2 className="size-4 animate-spin text-tide" />
                    正在加载素材…
                  </div>
                ) : filtered.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2.5 py-20 text-center">
                    <span className="grid size-11 place-items-center rounded-2xl bg-muted text-muted-foreground">
                      <Upload className="size-5" />
                    </span>
                    <p className="text-sm font-medium text-foreground">
                      {assets.length === 0 ? "这个工作区还没有素材" : "没有匹配的素材"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {assets.length === 0
                        ? canWriteKnowledge
                          ? "点右上角「上传素材」，或者把图片、视频、文档直接拖进来"
                          : "当前账号为只读权限，暂无可查看的素材"
                        : "换个关键词或切换筛选条件试试"}
                    </p>
                    {assets.length === 0 && canWriteKnowledge && (
                      <Button size="sm" onClick={() => fileInputRef.current?.click()}>
                        <Plus className="size-4" />
                        上传素材
                      </Button>
                    )}
                  </div>
                ) : matView === "list" ? (
                  /* 列表视图（对齐原型表格） */
                  <div className={`overflow-x-auto ${selectedIds.length > 0 ? "pb-16" : ""}`}>
                    <table className="w-full table-fixed text-left text-[13px]">
                      <colgroup>
                        {canWriteKnowledge && <col className="w-[44px]" />}
                        <col />
                        <col className="w-[18%]" />
                        <col className="w-[14%]" />
                        <col className="w-[128px]" />
                      </colgroup>
                      <thead className="border-b border-border/50 text-[11.5px] text-muted-foreground">
                        <tr>
                          {canWriteKnowledge && (
                            <th className="py-2.5 pr-2 pl-5">
                              <button
                                type="button"
                                aria-pressed={allFilteredSelected}
                                aria-label="全选当前列表"
                                onClick={() => {
                                  setSelectedIds(
                                    allFilteredSelected ? [] : filtered.map((m) => m.id),
                                  );
                                }}
                                className={`grid size-4 cursor-pointer place-items-center rounded border transition-all ${
                                  allFilteredSelected
                                    ? "border-foreground bg-foreground text-background opacity-100"
                                    : selectedIds.length > 0
                                      ? "border-border bg-card text-transparent opacity-100 hover:border-foreground/40"
                                      : "border-border/80 bg-card text-transparent opacity-45 hover:border-foreground/40 hover:opacity-100 focus-visible:opacity-100"
                                }`}
                              >
                                <Check className="size-3" />
                              </button>
                            </th>
                          )}
                          <th
                            className={`py-2.5 pr-3 font-medium ${canWriteKnowledge ? "pl-1" : "pl-5"}`}
                          >
                            名称
                          </th>
                          <th className="px-3 py-2.5 font-medium">来源</th>
                          <th className="px-3 py-2.5 font-medium">上传时间</th>
                          <th className="py-2.5 pr-5 pl-3 font-medium">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/50">
                        {filtered.map((asset) => {
                          const Icon =
                            asset.kind === "video"
                              ? Film
                              : asset.kind === "image"
                                ? ImageIcon
                                : FileText;
                          const checked = selectedIds.includes(asset.id);
                          const imgBroken = Boolean(brokenImages[asset.id]);
                          return (
                            <tr
                              key={asset.id}
                              className={`group transition-colors ${
                                checked ? "bg-muted/45" : "hover:bg-muted/30"
                              }`}
                            >
                              {canWriteKnowledge && (
                                <td className="py-2.5 pr-2 pl-5">
                                  <button
                                    type="button"
                                    aria-pressed={checked}
                                    aria-label={
                                      checked ? `取消选择 ${asset.name}` : `选择 ${asset.name}`
                                    }
                                    onClick={() => toggleSelect(asset.id)}
                                    className={`grid size-4 cursor-pointer place-items-center rounded border transition-all ${
                                      checked
                                        ? "border-foreground bg-foreground text-background opacity-100"
                                        : selectedIds.length > 0
                                          ? "border-border bg-card text-transparent opacity-100 hover:border-foreground/40"
                                          : "border-border bg-card text-transparent opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:border-foreground/40"
                                    }`}
                                  >
                                    <Check className="size-3" />
                                  </button>
                                </td>
                              )}
                              <td className={`py-2.5 pr-3 ${canWriteKnowledge ? "pl-1" : "pl-5"}`}>
                                <div className="flex min-w-0 items-center gap-3">
                                  {asset.kind === "image" && !imgBroken ? (
                                    <button
                                      type="button"
                                      onClick={() => setPreview(asset)}
                                      aria-label={`预览 ${asset.name}`}
                                      className="h-9 w-7 shrink-0 cursor-pointer overflow-hidden rounded-md bg-muted/60 shadow-2xs transition-shadow hover:ring-2 hover:ring-foreground/20"
                                    >
                                      <img
                                        src={asset.url}
                                        alt={asset.name}
                                        loading="lazy"
                                        onError={() =>
                                          setBrokenImages((prev) => ({ ...prev, [asset.id]: true }))
                                        }
                                        className="size-full object-cover"
                                      />
                                    </button>
                                  ) : asset.kind === "video" ? (
                                    <button
                                      type="button"
                                      onClick={() => setPreview(asset)}
                                      aria-label={`预览 ${asset.name}`}
                                      className="relative grid size-9 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-md bg-muted/75 text-muted-foreground transition-colors hover:ring-2 hover:ring-foreground/20"
                                    >
                                      <VideoThumb
                                        url={asset.url}
                                        className="absolute inset-0 size-full"
                                      />
                                      <Play className="relative z-10 size-3.5 fill-current opacity-85 drop-shadow-xs" />
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setPreview(asset)}
                                      aria-label={`预览 ${asset.name}`}
                                      className="grid h-9 w-7 shrink-0 cursor-pointer place-items-center rounded-md bg-muted/75 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    >
                                      <Icon className="size-4" />
                                    </button>
                                  )}
                                  <div className="min-w-0">
                                    <button
                                      type="button"
                                      onClick={() => setPreview(asset)}
                                      className="block max-w-full cursor-pointer truncate text-left font-medium text-foreground hover:underline"
                                      title={asset.name}
                                    >
                                      {asset.name}
                                    </button>
                                    <div className="truncate text-[11.5px] text-muted-foreground">
                                      {formatAssetMeta(asset)}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="truncate px-3 py-3 text-xs text-muted-foreground">
                                {SOURCE_LABEL[asset.source]}
                              </td>
                              <td className="truncate px-3 py-3 font-mono text-xs text-muted-foreground tabular-nums">
                                {formatShortTime(asset.createdAt)}
                              </td>
                              <td className="py-3 pr-5 pl-3">
                                <div className="inline-flex items-center gap-1">
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    className="group-hover:border-foreground/30"
                                    onClick={() => onUseInChat(asset)}
                                  >
                                    @ 引用
                                  </Button>
                                  {renderItemMenu(asset, "md")}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  /* 网格视图（对齐原型 4 列卡片） */
                  <div
                    className={`grid gap-3.5 p-5 sm:grid-cols-2 lg:grid-cols-4 ${
                      selectedIds.length > 0 ? "pb-20" : ""
                    }`}
                  >
                    {filtered.map((asset) => {
                      const isMedia = asset.kind === "video" || asset.kind === "image";
                      const checked = selectedIds.includes(asset.id);
                      const imgBroken = Boolean(brokenImages[asset.id]);
                      const lumi = isLumiAsset(asset.source);
                      const badgeText =
                        asset.durationSec !== null
                          ? formatDuration(asset.durationSec)
                          : asset.width && asset.height
                            ? `${asset.width}×${asset.height}`
                            : KIND_LABEL[asset.kind];
                      return (
                        <div
                          key={asset.id}
                          className={`group flex flex-col overflow-hidden rounded-xl border bg-card transition-all ${
                            checked
                              ? "border-foreground ring-1 ring-foreground"
                              : "border-border/80 hover:border-foreground/25"
                          }`}
                        >
                          {isMedia ? (
                            <div className="relative flex aspect-[9/12] flex-col justify-between overflow-hidden bg-muted/45 p-2.5 select-none">
                              {asset.kind === "image" && !imgBroken && (
                                <img
                                  src={asset.url}
                                  alt={asset.name}
                                  loading="lazy"
                                  onError={() =>
                                    setBrokenImages((prev) => ({ ...prev, [asset.id]: true }))
                                  }
                                  className="absolute inset-0 size-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                                />
                              )}
                              {asset.kind === "video" && (
                                <VideoThumb
                                  url={asset.url}
                                  className="absolute inset-0 size-full transition-transform duration-200 group-hover:scale-[1.03]"
                                />
                              )}
                              <div className="relative z-10 flex items-center justify-between gap-1.5">
                                {canWriteKnowledge ? (
                                  <button
                                    type="button"
                                    aria-pressed={checked}
                                    aria-label={
                                      checked ? `取消选择 ${asset.name}` : `选择 ${asset.name}`
                                    }
                                    onClick={() => toggleSelect(asset.id)}
                                    className={`grid size-5 cursor-pointer place-items-center rounded-md border transition-colors ${
                                      checked
                                        ? "border-foreground bg-foreground text-background"
                                        : "border-background/80 bg-foreground/30 text-transparent hover:bg-foreground/45"
                                    }`}
                                  >
                                    <Check className="size-3" />
                                  </button>
                                ) : (
                                  <span />
                                )}
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium backdrop-blur-xs ${
                                    lumi
                                      ? "bg-foreground/80 text-background"
                                      : "bg-card/90 text-foreground"
                                  }`}
                                >
                                  {lumi ? "Lumi 生成" : "上传"}
                                </span>
                              </div>

                              <button
                                type="button"
                                aria-label={`预览 ${asset.name}`}
                                onClick={() => setPreview(asset)}
                                className="absolute inset-0 grid cursor-pointer place-items-center focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              >
                                {(asset.kind === "video" || imgBroken) && (
                                  <span className="grid size-9 place-items-center rounded-full bg-card/90 text-foreground shadow-xs transition-transform group-hover:scale-105">
                                    {asset.kind === "video" ? (
                                      <Play className="ml-0.5 size-3.5 fill-current" />
                                    ) : (
                                      <ImageIcon className="size-4 text-muted-foreground" />
                                    )}
                                  </span>
                                )}
                              </button>

                              <span className="relative z-10 self-end rounded bg-foreground/75 px-1.5 py-0.5 font-mono text-[10.5px] text-background">
                                {badgeText}
                              </span>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/25 px-3 py-2.5 text-xs text-muted-foreground">
                              <div className="flex min-w-0 items-center gap-2">
                                {canWriteKnowledge && (
                                  <button
                                    type="button"
                                    aria-pressed={checked}
                                    aria-label={
                                      checked ? `取消选择 ${asset.name}` : `选择 ${asset.name}`
                                    }
                                    onClick={() => toggleSelect(asset.id)}
                                    className={`grid size-4 shrink-0 cursor-pointer place-items-center rounded border transition-colors ${
                                      checked
                                        ? "border-foreground bg-foreground text-background"
                                        : "border-border bg-card text-transparent hover:border-foreground/40"
                                    }`}
                                  >
                                    <Check className="size-3" />
                                  </button>
                                )}
                                <FileText className="size-3.5 shrink-0" />
                                <span className="truncate">{KIND_LABEL[asset.kind]}</span>
                              </div>
                              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground/75">
                                {lumi ? "Lumi 生成" : "上传"}
                              </span>
                            </div>
                          )}

                          <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                            <div className="space-y-0.5">
                              <button
                                type="button"
                                onClick={() => setPreview(asset)}
                                className="block w-full cursor-pointer truncate text-left text-[13px] font-medium text-foreground hover:underline"
                                title={asset.name}
                              >
                                {asset.name}
                              </button>
                              <p className="line-clamp-1 text-[11px] text-muted-foreground">
                                {formatAssetMeta(asset)}
                              </p>
                            </div>
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                                {formatShortTime(asset.createdAt)}
                              </span>
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => onUseInChat(asset)}
                                >
                                  @ 引用
                                </Button>
                                {renderItemMenu(asset, "sm")}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 底部悬浮批量操作栏 */}
              {canWriteKnowledge && selectedIds.length > 0 && (
                <div className="sticky bottom-3 z-10 mx-auto mb-3 flex items-center gap-2 rounded-xl bg-foreground px-3.5 py-2 text-xs text-background shadow-lg">
                  <span className="px-1">
                    已选 <b className="font-mono">{selectedIds.length}</b> 项
                  </span>
                  {selectedIds.length === 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = assets.find((a) => a.id === selectedIds[0]);
                        if (target) onUseInChat(target);
                      }}
                      className="cursor-pointer rounded-lg bg-background px-3 py-1 font-medium text-foreground transition-opacity hover:opacity-90"
                    >
                      @ 引用到新任务
                    </button>
                  )}
                  <DropdownMenu.Root modal={false}>
                    <DropdownMenu.Trigger asChild>
                      <button
                        type="button"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-background/15 px-2.5 py-1 text-background/90 transition-colors hover:bg-background/25"
                      >
                        添加到文件夹
                        <ChevronDown className="size-3" />
                      </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content
                        align="center"
                        side="top"
                        sideOffset={8}
                        className="z-50 min-w-[164px] rounded-lg border border-border bg-popover p-1 text-xs shadow-md"
                      >
                        {customFolders.length === 0 ? (
                          <DropdownMenu.Item
                            onSelect={() => setCreatingFolder(true)}
                            className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-muted-foreground outline-none hover:bg-muted hover:text-foreground data-[highlighted]:bg-muted"
                          >
                            <FolderPlus className="size-3.5" />
                            新建文件夹…
                          </DropdownMenu.Item>
                        ) : (
                          customFolders.map((cf) => (
                            <DropdownMenu.Item
                              key={cf}
                              onSelect={() => void handleAddAssetsToFolder(selectedIds, cf)}
                              className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-foreground outline-none hover:bg-muted data-[highlighted]:bg-muted"
                            >
                              <FolderInput className="size-3.5 text-muted-foreground" />
                              <span className="truncate">{cf}</span>
                            </DropdownMenu.Item>
                          ))
                        )}
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                  {activeCustomFolder && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleRemoveAssetsFromFolder(selectedIds, activeCustomFolder)
                      }
                      className="cursor-pointer rounded-lg bg-background/15 px-2.5 py-1 text-background/90 transition-colors hover:bg-background/25"
                    >
                      移出此文件夹
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const targets = assets.filter((a) => selectedIds.includes(a.id));
                      if (targets.length) setDeleteTargets(targets);
                    }}
                    className="cursor-pointer rounded-lg bg-destructive px-2.5 py-1 font-medium text-destructive-foreground transition-opacity hover:opacity-90"
                  >
                    删除
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="cursor-pointer px-1 text-background/70 hover:text-background"
                  >
                    取消
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 批量 / 文件夹上传弹窗 */}
      <BatchUploadDialog
        open={batchUploadOpen}
        onOpenChange={setBatchUploadOpen}
        caller={identity}
        workspaceId={workspaceId}
        existingNames={assets.map((a) => a.name)}
        defaultFolder={activeCustomFolder}
        existingFolders={customFolders}
        onFolderTargeted={(folderName) => {
          ensureSavedFolder(folderName);
          setFolder(toCustomFolderKey(folderName));
          setSelectedIds([]);
        }}
        onToast={onToast}
      />

      {/* 删除自定义文件夹确认弹窗 */}
      <Dialog
        open={Boolean(deleteFolderTarget)}
        onOpenChange={(open) => {
          if (!open && !deletingFolder) setDeleteFolderTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除文件夹</DialogTitle>
            <DialogDescription>
              确定删除文件夹「{deleteFolderTarget}
              」吗？仅删除分组关系，里面的素材仍保留在「全部素材」中。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deletingFolder}
              onClick={() => setDeleteFolderTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deletingFolder}
              onClick={() => void handleDeleteFolderConfirm()}
            >
              {deletingFolder ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 预览弹窗 */}
      <Dialog open={Boolean(preview)} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="max-w-4xl p-4" aria-describedby={undefined}>
          <DialogTitle className="truncate pr-8 text-sm font-medium">{preview?.name}</DialogTitle>
          {preview && (
            <div className="space-y-3">
              {preview.kind === "image" ? (
                <div className="flex max-h-[72vh] items-center justify-center overflow-hidden rounded-xl bg-muted/40">
                  <img
                    src={preview.url}
                    alt={preview.name}
                    className="max-h-[70vh] w-auto object-contain"
                  />
                </div>
              ) : preview.kind === "video" ? (
                <div className="overflow-hidden rounded-xl bg-muted">
                  <video
                    src={preview.url}
                    controls
                    playsInline
                    className="max-h-[70vh] w-full object-contain"
                  >
                    <track kind="captions" />
                  </video>
                </div>
              ) : (
                <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/30 p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-secondary text-harbor">
                    <FileText className="size-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">
                      {preview.name}
                    </div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {preview.bytes ? formatFileSize(preview.bytes) : "可下载文档"} ·{" "}
                      {formatShortTime(preview.createdAt)}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Badge variant="secondary">{KIND_LABEL[preview.kind]}</Badge>
                  {preview.width && preview.height ? (
                    <span className="font-mono tabular-nums">
                      {preview.width}×{preview.height}
                    </span>
                  ) : null}
                  {preview.durationSec !== null ? (
                    <span className="font-mono tabular-nums">
                      {formatDuration(preview.durationSec)}
                    </span>
                  ) : null}
                  {preview.bytes ? (
                    <span className="tabular-nums">{formatFileSize(preview.bytes)}</span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" asChild>
                    <a
                      href={preview.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      download={preview.name}
                    >
                      <Download className="size-3.5" />
                      下载
                    </a>
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      const target = preview;
                      setPreview(null);
                      onUseInChat(target);
                    }}
                  >
                    在对话中使用
                  </Button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* 重命名弹窗 */}
      <Dialog
        open={Boolean(renameTarget)}
        onOpenChange={(open) => {
          if (!open && !renaming) setRenameTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名素材</DialogTitle>
            <DialogDescription>输入新的素材名称，同一工作区内不能重名。</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleRenameSubmit(e)} className="space-y-3">
            <Input
              aria-label="新素材名称"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              placeholder="输入素材名称"
              maxLength={200}
              autoFocus
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={renaming}
                onClick={() => setRenameTarget(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={renaming || !renameDraft.trim()}>
                {renaming ? "保存中…" : "确认重命名"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 删除确认弹窗 */}
      <Dialog
        open={deleteTargets.length > 0}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTargets([]);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除素材</DialogTitle>
            <DialogDescription>
              {deleteTargets.length === 1
                ? `确定删除「${deleteTargets[0]?.name}」吗？删除后将不再出现在素材库中。`
                : `确定删除已选的 ${deleteTargets.length} 项素材吗？删除后将不再出现在素材库中。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={() => setDeleteTargets([])}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {dragging && (
        <div className="pointer-events-none absolute inset-4 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-ring bg-background/85 backdrop-blur-xs">
          <span className="grid size-11 place-items-center rounded-2xl bg-secondary text-harbor">
            <Upload className="size-5" />
          </span>
          <p className="text-sm font-medium text-foreground">松开上传到当前工作区资产库</p>
          <p className="text-xs text-muted-foreground">支持图片、视频及 PDF / Word / 文本</p>
        </div>
      )}
    </section>
  );
}
