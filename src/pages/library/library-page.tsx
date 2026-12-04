// 录像库：按目录浏览保存目录（设置 live_save_path）。
// 目录、文件、排序和越界检查都由 Rust（src-tauri/src/library）完成，这里只展示和收集操作。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  FileVideo,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  Layers,
  Copy,
  Loader2,
  Pencil,
  Play,
  RotateCw,
  Search,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { formatBytes, formatDateTime } from "@/components/format";
import type { Navigate } from "@/components/navigation";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useOnPageActivate, usePageActive } from "@/components/page-activity";
import { refreshDiskSpace, useDiskSpace, useLibraryUsage } from "@/components/use-library-space";
import {
  api,
  isLibraryError,
  type LibraryEntry,
  type LibraryError,
  type LibraryListing,
  type UsageSnapshot,
} from "@/lib/api";
import { useAppCommand } from "@/lib/app-commands";
import { isEditable } from "@/lib/native-behavior";
import { hasModifier, withShortcut } from "@/lib/platform";
import { cn } from "@/lib/utils";

interface LibraryPageProps {
  onNavigate: Navigate;
}

type Load =
  | { state: "loading"; previous: LibraryListing | null }
  | { state: "ready"; listing: LibraryListing }
  | { state: "error"; error: LibraryError };

function toLibraryError(error: unknown): LibraryError {
  if (isLibraryError(error)) return error;
  return { kind: "io", message: String((error as { message?: unknown })?.message ?? error), root: "" };
}

function parentOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

type Row =
  | { type: "entry"; entry: LibraryEntry; nested: boolean }
  | { type: "group"; key: string; name: string; count: number; size: number; latest: number | null };

/** 行高固定，虚拟滚动据此计算位置。 */
const ENTRY_HEIGHT = 44;
const GROUP_HEIGHT = 32;
/** 可视区上下多渲染的高度。 */
const OVERSCAN_PX = 400;

const rowHeight = (row: Row) => (row.type === "group" ? GROUP_HEIGHT : ENTRY_HEIGHT);

const collator = new Intl.Collator("zh-CN", { numeric: true });

type SortKey = "name" | "size" | "modifiedAt";
type FormatFilter = "all" | "mp4" | "ts" | "other";

interface LibrarySort {
  key: SortKey;
  desc: boolean;
}

const DEFAULT_SORT: LibrarySort = { key: "modifiedAt", desc: true };

function matchesFormat(entry: LibraryEntry, format: FormatFilter): boolean {
  if (format === "all") return true;
  if (entry.kind === "dir") return true;
  const lower = entry.name.toLowerCase();
  if (format === "mp4") return lower.endsWith(".mp4");
  if (format === "ts") return lower.endsWith(".ts");
  return !lower.endsWith(".mp4") && !lower.endsWith(".ts");
}

function compareEntries(a: LibraryEntry, b: LibraryEntry, sort: LibrarySort): number {
  const dir = sort.desc ? -1 : 1;
  switch (sort.key) {
    case "name":
      return collator.compare(a.name, b.name) * dir;
    case "size": {
      const av = a.kind === "dir" ? (a.childCount ?? -1) : (a.size ?? -1);
      const bv = b.kind === "dir" ? (b.childCount ?? -1) : (b.size ?? -1);
      if (av !== bv) return (av - bv) * dir;
      return collator.compare(a.name, b.name);
    }
    case "modifiedAt": {
      const av = a.modifiedAt ?? 0;
      const bv = b.modifiedAt ?? 0;
      if (av !== bv) return (av - bv) * dir;
      return collator.compare(a.name, b.name);
    }
  }
}

/**
 * 同一次录制的多个分段前插入一行分组标题，分段缩进显示。线性复杂度：先一遍汇总各组，再一遍生成行。
 * 默认按修改时间降序且无筛选时保持同组分段相邻；自定义排序或筛选时直接按当前排序展示。
 */
function buildRows(
  listed: LibraryEntry[],
  query: string,
  format: FormatFilter,
  sort: LibrarySort,
  collapsedGroups: ReadonlySet<string>,
): Row[] {
  const needle = query.trim().toLowerCase();
  const filtered = listed.filter((entry) => {
    if (needle && !entry.name.toLowerCase().includes(needle)) return false;
    return matchesFormat(entry, format);
  });
  const isDefaultOrder = sort.key === "modifiedAt" && sort.desc && !needle && format === "all";
  const dirs = filtered
    .filter((entry) => entry.kind === "dir")
    .sort((a, b) => (isDefaultOrder ? collator.compare(a.name, b.name) : compareEntries(a, b, sort)));
  const files = filtered.filter((entry) => entry.kind === "file");

  if (!isDefaultOrder) {
    const sortedFiles = [...files].sort((a, b) => compareEntries(a, b, sort));
    return [
      ...dirs.map((entry): Row => ({ type: "entry", entry, nested: false })),
      ...sortedFiles.map((entry): Row => ({ type: "entry", entry, nested: false })),
    ];
  }

  const groups = new Map<string, { count: number; size: number; latest: number }>();
  for (const file of files) {
    if (file.segment === null || !file.group) continue;
    const group = groups.get(file.group) ?? { count: 0, size: 0, latest: 0 };
    group.count += 1;
    group.size += file.size ?? 0;
    group.latest = Math.max(group.latest, file.modifiedAt ?? 0);
    groups.set(file.group, group);
  }
  const rows: Row[] = dirs.map((entry) => ({ type: "entry", entry, nested: false }));
  let currentGroup: string | null = null;
  for (const file of files) {
    const summary = file.group ? groups.get(file.group) : undefined;
    const group = summary && summary.count > 1 ? file.group : null;
    if (group && summary && group !== currentGroup) {
      rows.push({
        type: "group",
        key: `group:${group}`,
        name: group.replace(/\.[^.]+$/, ""),
        count: summary.count,
        size: summary.size,
        latest: summary.latest || null,
      });
    }
    currentGroup = group;
    if (group && collapsedGroups.has(group)) continue;
    rows.push({ type: "entry", entry: file, nested: group !== null });
  }
  return rows;
}

/** 规范化路径以便比较是否为默认保存目录。 */
function samePath(a: string, b: string): boolean {
  const norm = (value: string) => value.trim().replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) !== "" && norm(a) === norm(b);
}

/** 根目录本身的问题：只显示根目录面包屑，提示去设置修改。 */
function isRootError(error: LibraryError, path: string): boolean {
  return error.kind === "root_missing" || error.kind === "root_not_directory" || (path === "" && error.kind !== "not_found");
}

export function LibraryPage({ onNavigate }: LibraryPageProps) {
  const [path, setPath] = useState("");
  const [load, setLoad] = useState<Load>({ state: "loading", previous: null });
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [format, setFormat] = useState<FormatFilter>("all");
  const [sort, setSort] = useState<LibrarySort>(DEFAULT_SORT);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const historyRef = useRef<Map<string, { scrollTop: number; selected: string[] }>>(new Map());
  const [deleting, setDeleting] = useState<{ open: boolean; entries: LibraryEntry[]; key: number }>({
    open: false,
    entries: [],
    key: 0,
  });
  const [renaming, setRenaming] = useState<{ open: boolean; entry: LibraryEntry | null; key: number }>({
    open: false,
    entry: null,
    key: 0,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [defaultSavePath, setDefaultSavePath] = useState<string | null>(null);
  const [creatingRoot, setCreatingRoot] = useState(false);
  const { space } = useDiskSpace();
  const active = usePageActive();
  const anchorPathRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .getSettingDefaults()
      .then((defaults) => {
        if (alive) setDefaultSavePath(defaults.live_save_path);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const { snapshot: usage, refresh: refreshUsage } = useLibraryUsage(active);
  const request = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 0 });

  const fetchListing = useCallback((target: string) => {
    const id = ++request.current;
    setLoad((current) => ({
      state: "loading",
      previous: current.state === "ready" ? current.listing : current.state === "loading" ? current.previous : null,
    }));
    api.listLibrary(target).then(
      (listing) => {
        if (id === request.current) setLoad({ state: "ready", listing });
      },
      (error: unknown) => {
        if (id === request.current) setLoad({ state: "error", error: toLibraryError(error) });
      },
    );
  }, []);

  useEffect(() => {
    fetchListing(path);
  }, [path, fetchListing]);

  const go = (target: string) => {
    historyRef.current.set(path, {
      scrollTop: listRef.current?.scrollTop ?? 0,
      selected: selectedPaths,
    });
    const saved = historyRef.current.get(target);
    setNotice(null);
    setSelectedPaths(saved?.selected ?? []);
    anchorPathRef.current = saved?.selected.at(-1) ?? null;
    setQuery("");
    setFormat("all");
    setCollapsedGroups(new Set());
    setPath(target);
  };

  const reload = () => {
    setNotice(null);
    fetchListing(path);
    refreshUsage();
  };

  const createRoot = () => {
    if (creatingRoot) return;
    setCreatingRoot(true);
    setNotice(null);
    api
      .createLibraryRoot()
      .then(
        () => {
          toast.success("已创建录像目录");
          refreshDiskSpace();
          if (path) setPath("");
          else fetchListing("");
          refreshUsage();
        },
        (error: unknown) => {
          const failure = toLibraryError(error);
          setNotice(failure.message);
        },
      )
      .finally(() => setCreatingRoot(false));
  };

  // 回到录像库：后台重新读取当前目录，读完前继续显示旧列表，不转圈、不清空；
  // 根目录失效后去设置修改保存目录再切回时，也自动重新加载；当前目录已被删除时回到上一级并提示。
  useOnPageActivate(() => {
    if (load.state === "loading") return;
    if (load.state === "error") {
      if (isRootError(load.error, path)) {
        if (path) setPath("");
        else fetchListing("");
      } else {
        fetchListing(path);
      }
      refreshUsage();
      return;
    }
    const target = path;
    const id = ++request.current;
    api.listLibrary(target).then(
      (next) => {
        if (id === request.current) setLoad({ state: "ready", listing: next });
      },
      (error: unknown) => {
        if (id !== request.current) return;
        const failure = toLibraryError(error);
        if (failure.kind === "not_found" && target) {
          go(parentOf(target));
          setNotice(`文件夹「${target.split("/").pop()}」已不存在，已回到上一级。`);
        } else {
          setLoad({ state: "error", error: failure });
        }
      },
    );
  });

  // 页面激活且处于子目录时，即使当前目录为空（不渲染 listbox）也支持 Backspace 返回上级。
  useEffect(() => {
    if (!active || !path) return;
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Backspace" || event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditable(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      go(parentOf(path));
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [active, path]);

  const listing = load.state === "ready" ? load.listing : load.state === "loading" ? load.previous : null;
  const rows = useMemo(
    () => buildRows(listing?.entries ?? [], query, format, sort, collapsedGroups),
    [listing, query, format, sort, collapsedGroups],
  );
  const toggleGroup = useCallback((groupKey: string) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }, []);
  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const primarySelected = selectedPaths.length > 0 ? selectedPaths[selectedPaths.length - 1] : null;
  const selectedEntries = useMemo(() => {
    if (selectedPaths.length === 0 || !listing) return [];
    const byPath = new Map(listing.entries.map((entry) => [entry.path, entry]));
    return selectedPaths.map((item) => byPath.get(item)).filter((entry): entry is LibraryEntry => entry !== undefined);
  }, [selectedPaths, listing]);

  const openDelete = useCallback((entries: LibraryEntry[]) => {
    if (entries.length === 0) return;
    setDeleting((current) => ({ open: true, entries, key: current.key + 1 }));
  }, []);

  const openRename = useCallback((entry: LibraryEntry) => {
    setRenaming((current) => ({ open: true, entry, key: current.key + 1 }));
  }, []);

  const convertToMp4 = (entry: LibraryEntry) => {
    const id = toast.loading(`正在将 ${entry.name} 转为 MP4…`);
    api.convertLibraryFile(entry.path).then(
      (outputName) => {
        toast.success(`已转为 MP4：${outputName}`, { id });
        fetchListing(path);
        refreshDiskSpace();
        refreshUsage();
      },
      (error: unknown) => {
        toast.error("转为 MP4 失败", { id, description: toLibraryError(error).message });
      },
    );
  };

  useAppCommand("delete-selection", () => {
    if (selectedEntries.length === 0) return false;
    openDelete(selectedEntries);
  });
  useAppCommand("dismiss", () => {
    if (selectedPaths.length === 0) return false;
    setSelectedPaths([]);
    anchorPathRef.current = null;
  });

  const toggleSort = (key: SortKey) => {
    setSort((current) =>
      current.key === key
        ? { key, desc: !current.desc }
        : { key, desc: key === "name" ? false : true },
    );
  };
  // 每行的起始位置；entryRows 记录可选行在 rows 中的下标，供键盘导航。
  const layout = useMemo(() => {
    const offsets = new Array<number>(rows.length + 1);
    offsets[0] = 0;
    rows.forEach((row, index) => {
      offsets[index + 1] = offsets[index] + rowHeight(row);
    });
    const entryRows = rows.flatMap((row, index) => (row.type === "entry" ? [index] : []));
    return { offsets, entryRows };
  }, [rows]);

  // 切换目录时恢复该目录上次的滚动位置（首次进入回到顶部）；跟踪列表可视区的大小。
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const savedTop = listing?.path !== undefined ? (historyRef.current.get(listing.path)?.scrollTop ?? 0) : 0;
    list.scrollTop = savedTop;
    setScroll({ top: list.scrollTop, height: list.clientHeight });
    const observer = new ResizeObserver(() => setScroll({ top: list.scrollTop, height: list.clientHeight }));
    observer.observe(list);
    return () => observer.disconnect();
  }, [listing?.path, rows.length > 0]);

  // 只渲染可视区附近的行（二分查找起点）。
  const visible = useMemo(() => {
    const { offsets } = layout;
    const from = Math.max(0, scroll.top - OVERSCAN_PX);
    const to = scroll.top + scroll.height + OVERSCAN_PX;
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (offsets[mid + 1] <= from) low = mid + 1;
      else high = mid;
    }
    let end = low;
    while (end < rows.length && offsets[end] < to) end += 1;
    return { start: low, end };
  }, [layout, rows.length, scroll]);

  const runAction = (action: Promise<void>) => {
    action.then(
      () => setNotice(null),
      (error: unknown) => {
        const failure = toLibraryError(error);
        setNotice(failure.message);
        // 文件已被删除或目录失效时刷新列表。
        if (failure.kind === "not_found" || failure.kind === "root_missing") fetchListing(path);
      },
    );
  };

  const activate = (entry: LibraryEntry) => {
    if (entry.kind === "dir") {
      go(entry.path);
    } else {
      if (entry.recording) {
        toast.info("该文件正在录制中，部分播放器可能无法完整读取");
      }
      runAction(api.openLibraryFile(entry.path));
    }
  };

  const reveal = (target: string) => runAction(api.revealLibraryItem(target));
  const openFolder = (target: string) => runAction(api.openLibraryFolder(target));

  const selectEntry = (entryPath: string, event?: MouseEvent) => {
    const mod = event ? hasModifier(event.nativeEvent) && !event.altKey : false;
    if (event?.shiftKey && anchorPathRef.current) {
      const ordered = layout.entryRows.map((rowIndex) => (rows[rowIndex] as Extract<Row, { type: "entry" }>).entry.path);
      const from = ordered.indexOf(anchorPathRef.current);
      const to = ordered.indexOf(entryPath);
      if (from !== -1 && to !== -1) {
        const [start, end] = from < to ? [from, to] : [to, from];
        setSelectedPaths(ordered.slice(start, end + 1));
        return;
      }
    }
    if (mod) {
      anchorPathRef.current = entryPath;
      setSelectedPaths((current) =>
        current.includes(entryPath) ? current.filter((item) => item !== entryPath) : [...current, entryPath],
      );
      return;
    }
    anchorPathRef.current = entryPath;
    setSelectedPaths([entryPath]);
  };

  const [menuEntry, setMenuEntry] = useState<LibraryEntry | null>(null);
  // 整个列表共用一个右键菜单：按右键所在行（data-path）决定内容，空白处不弹。
  const onListContextMenu = (event: MouseEvent) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-path]") : null;
    // 键盘触发（焦点在列表本身）时用当前选中的项
    const entryPath = row?.dataset.path ?? (event.target === listRef.current ? primarySelected : null);
    const entry = entryPath ? listing?.entries.find((item) => item.path === entryPath) : undefined;
    if (!entry) {
      event.preventDefault();
      return;
    }
    if (!selectedSet.has(entry.path)) {
      anchorPathRef.current = entry.path;
      setSelectedPaths([entry.path]);
    }
    setMenuEntry(entry);
  };

  const openMenuForSelected = () => {
    if (!primarySelected) return;
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-path]") ?? [])].find(
      (element) => element.dataset.path === primarySelected,
    );
    if (!row) return;
    const rect = row.getBoundingClientRect();
    row.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 32,
        clientY: rect.top + rect.height / 2,
      }),
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (hasModifier(event.nativeEvent) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") {
      event.preventDefault();
      const all = layout.entryRows.map((rowIndex) => (rows[rowIndex] as Extract<Row, { type: "entry" }>).entry.path);
      setSelectedPaths(all);
      return;
    }
    // Shift+F10 或菜单键：在当前选中的行上打开右键菜单。
    if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      event.preventDefault();
      openMenuForSelected();
      return;
    }
    if (event.key === "Backspace" && path) {
      event.preventDefault();
      go(parentOf(path));
      return;
    }
    const { entryRows, offsets } = layout;
    if (entryRows.length === 0) return;
    const entryAt = (position: number) => (rows[entryRows[position]] as Extract<Row, { type: "entry" }>).entry;
    const index = entryRows.findIndex(
      (rowIndex) => (rows[rowIndex] as Extract<Row, { type: "entry" }>).entry.path === primarySelected,
    );
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next =
        event.key === "ArrowDown" ? Math.min(entryRows.length - 1, index + 1) : Math.max(0, index < 0 ? 0 : index - 1);
      const nextPath = entryAt(next).path;
      anchorPathRef.current = nextPath;
      setSelectedPaths([nextPath]);
      // 行可能还没渲染，按计算的位置滚动到可见。
      const list = listRef.current;
      const rowIndex = entryRows[next];
      if (list) {
        const top = offsets[rowIndex];
        const bottom = offsets[rowIndex + 1];
        if (top < list.scrollTop) list.scrollTop = top;
        else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
      }
    } else if (event.key === "Enter" && index >= 0) {
      event.preventDefault();
      activate(entryAt(index));
    }
  };

  const root = listing?.root ?? (load.state === "error" ? load.error.root : space?.root) ?? "";
  const rootBroken = load.state === "error" && isRootError(load.error, path);
  // 根目录失效时只显示根目录，重新检查也从根目录开始。
  const parts = path && !rootBroken ? path.split("/") : [];
  const filtered = query.trim().length > 0 || format !== "all";
  const visibleEntryCount = layout.entryRows.length;
  const menuTargets =
    menuEntry && selectedSet.has(menuEntry.path) && selectedEntries.length > 1
      ? selectedEntries
      : menuEntry
        ? [menuEntry]
        : [];

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader
        title="录像库"
        summary={
          <LibrarySummary
            usage={usage?.rootExists ? usage : null}
            availableBytes={space?.availableBytes ?? null}
            totalBytes={space?.totalBytes ?? null}
          />
        }
        actions={
          <>
            {listing && listing.entries.length > 0 && (
              <InputGroup className="w-[188px] min-w-[130px] shrink">
                <InputGroupAddon>
                  <Search aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  data-search-input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      if (query) setQuery("");
                      else event.currentTarget.blur();
                    }
                  }}
                  placeholder="搜索文件名"
                  aria-label="搜索当前目录文件"
                  title={withShortcut("搜索", "F")}
                  spellCheck={false}
                  autoComplete="off"
                />
                {query && (
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton size="icon-xs" aria-label="清除搜索" onClick={() => setQuery("")}>
                      <X aria-hidden />
                    </InputGroupButton>
                  </InputGroupAddon>
                )}
              </InputGroup>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" onClick={reload} aria-label="刷新">
                  <RotateCw className={cn(load.state === "loading" && "animate-spin")} aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent>刷新</TooltipContent>
            </Tooltip>
            <Button variant="outline" onClick={() => openFolder(path)} disabled={rootBroken}>
              <FolderOpen aria-hidden />
              打开目录
            </Button>
          </>
        }
      />

      <div className="flex min-w-0 items-center gap-1.5 px-(--page-pad) pt-2.5 pb-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => go(parentOf(path))}
              disabled={!path}
              aria-label="返回上级"
            >
              <ArrowUp aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>返回上级（Backspace）</TooltipContent>
        </Tooltip>
        <Breadcrumb className="min-w-0 flex-1">
          <BreadcrumbList className="flex-nowrap">
            <BreadcrumbItem className="min-w-0">
              <CrumbButton current={parts.length === 0} title={root} onClick={() => go("")}>
                {root || "录像目录"}
              </CrumbButton>
            </BreadcrumbItem>
            {parts.map((part, index) => (
              <CrumbSegment
                key={parts.slice(0, index + 1).join("/")}
                label={part}
                current={index === parts.length - 1}
                onClick={() => go(parts.slice(0, index + 1).join("/"))}
              />
            ))}
          </BreadcrumbList>
        </Breadcrumb>
        {listing && listing.entries.length > 0 && (
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {filtered && (
              <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums" aria-live="polite">
                {visibleEntryCount} / {listing.entries.length} 项
              </span>
            )}
            <Select value={format} onValueChange={(next) => setFormat(next as FormatFilter)}>
              <SelectTrigger className="w-24" aria-label="按格式筛选">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="all">全部格式</SelectItem>
                  <SelectItem value="mp4">MP4</SelectItem>
                  <SelectItem value="ts">TS</SelectItem>
                  <SelectItem value="other">其他</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {notice && (
        <div
          role="alert"
          className="mx-(--page-pad) mb-2 flex items-start gap-2 rounded-lg border border-destructive/30 bg-status-recording-soft px-3 py-2 text-(length:--text-dense) select-text"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <span className="min-w-0 flex-1 break-all">{notice}</span>
          <Button variant="ghost" size="icon-xs" onClick={() => setNotice(null)} aria-label="关闭提示">
            <X aria-hidden />
          </Button>
        </div>
      )}

      <div className="relative mx-2.5 mb-2 flex min-h-0 flex-1 flex-col overflow-hidden text-(length:--text-dense)">
        {load.state === "error" ? (
          load.error.kind === "root_missing" && defaultSavePath && samePath(load.error.root, defaultSavePath) ? (
            <EmptyFolder atRoot root={load.error.root} uncreated onNavigate={onNavigate} />
          ) : (
            <LibraryErrorView
              error={load.error}
              atRoot={rootBroken}
              creatingRoot={creatingRoot}
              onCreateRoot={createRoot}
              onNavigate={onNavigate}
              onRetry={rootBroken && path ? () => go("") : reload}
              onRoot={() => go("")}
            />
          )
        ) : !listing ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            正在读取录像目录…
          </div>
        ) : listing.entries.length === 0 ? (
          <EmptyFolder atRoot={listing.path === ""} root={listing.root} onNavigate={onNavigate} />
        ) : (
          <>
            <div className="grid h-8 grid-cols-[minmax(0,1fr)_88px_112px_64px] items-center gap-3 border-b px-3 text-xs font-medium text-muted-foreground">
              <SortHeader label="名称" active={sort.key === "name"} desc={sort.desc} onClick={() => toggleSort("name")} />
              <SortHeader
                label="大小"
                align="right"
                active={sort.key === "size"}
                desc={sort.desc}
                onClick={() => toggleSort("size")}
              />
              <SortHeader
                label="修改时间"
                active={sort.key === "modifiedAt"}
                desc={sort.desc}
                onClick={() => toggleSort("modifiedAt")}
              />
              <span className="sr-only">操作</span>
            </div>
            {rows.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 py-14 text-center text-muted-foreground">
                没有符合条件的文件
                {filtered && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setQuery("");
                      setFormat("all");
                    }}
                  >
                    清除筛选
                  </Button>
                )}
              </div>
            ) : (
              <ContextMenu onOpenChange={(open) => !open && setMenuEntry(null)}>
                <ContextMenuTrigger asChild onContextMenu={onListContextMenu}>
                  <div
                    ref={listRef}
                    role="listbox"
                    aria-multiselectable="true"
                    aria-label="录像文件"
                    tabIndex={0}
                    onKeyDown={onKeyDown}
                    onScroll={(event) =>
                      setScroll({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight })
                    }
                    className={cn(
                      "relative min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
                      selectedEntries.length > 1 && "pb-16",
                    )}
                  >
                    <div style={{ height: layout.offsets[rows.length] }}>
                      {rows.slice(visible.start, visible.end).map((row, offset) => {
                        const index = visible.start + offset;
                        const style = { top: layout.offsets[index] };
                        return row.type === "group" ? (
                          <GroupRow
                            key={row.key}
                            row={row}
                            style={style}
                            collapsed={collapsedGroups.has(row.key.slice("group:".length))}
                            onToggle={() => toggleGroup(row.key.slice("group:".length))}
                          />
                        ) : (
                          <EntryRow
                            key={row.entry.path}
                            entry={row.entry}
                            nested={row.nested}
                            style={style}
                            selected={selectedSet.has(row.entry.path)}
                            onSelect={(event) => selectEntry(row.entry.path, event)}
                            onActivate={() => activate(row.entry)}
                            onReveal={() => reveal(row.entry.path)}
                          />
                        );
                      })}
                    </div>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent className="min-w-52">
                  {menuEntry && (
                    <>
                      {menuTargets.length === 1 && (
                        <>
                          <ContextMenuItem onSelect={() => activate(menuEntry)}>
                            {menuEntry.kind === "dir" ? <FolderOpen aria-hidden /> : <Play aria-hidden />}
                            {menuEntry.kind === "dir" ? "进入文件夹" : "用系统播放器打开"}
                          </ContextMenuItem>
                          <ContextMenuItem onSelect={() => reveal(menuEntry.path)}>
                            <FolderSearch aria-hidden />
                            在文件夹中显示
                          </ContextMenuItem>
                          {menuEntry.kind === "file" && /\.(ts|flv)$/i.test(menuEntry.name) && !menuEntry.recording && (
                            <ContextMenuItem onSelect={() => convertToMp4(menuEntry)}>
                              <FileVideo aria-hidden />
                              转为 MP4
                            </ContextMenuItem>
                          )}
                          <ContextMenuSeparator />
                          <ContextMenuItem disabled={menuEntry.recording} onSelect={() => openRename(menuEntry)}>
                            <Pencil aria-hidden />
                            重命名…
                          </ContextMenuItem>
                          <ContextMenuItem onSelect={() => void copyPath(root, menuEntry.path)}>
                            <Copy aria-hidden />
                            复制路径
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                        </>
                      )}
                      <ContextMenuItem variant="destructive" onSelect={() => openDelete(menuTargets)}>
                        <Trash2 aria-hidden />
                        {menuTargets.length > 1 ? `删除已选 ${menuTargets.length} 项…` : "删除…"}
                      </ContextMenuItem>
                    </>
                  )}
                </ContextMenuContent>
              </ContextMenu>
            )}
          </>
        )}

        {selectedEntries.length > 1 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
            <div
              role="toolbar"
              aria-label="批量操作"
              className="pointer-events-auto flex items-center gap-1 rounded-xl bg-popover py-1 pr-1 pl-3.5 text-popover-foreground shadow-lg ring-1 ring-foreground/10"
            >
              <span className="mr-1.5 text-(length:--text-dense) whitespace-nowrap tabular-nums">
                已选 {selectedEntries.length} 项
              </span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="destructive" size="sm" onClick={() => openDelete(selectedEntries)}>
                    <Trash2 aria-hidden />
                    删除
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{withShortcut("删除所选", "Delete", false)}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="取消选择"
                    onClick={() => {
                      setSelectedPaths([]);
                      anchorPathRef.current = null;
                    }}
                  >
                    <X aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{withShortcut("取消选择", "Escape", false)}</TooltipContent>
              </Tooltip>
            </div>
          </div>
        )}
      </div>

      <DeleteLibraryDialog
        key={"delete-library-" + deleting.key}
        entries={deleting.entries}
        open={deleting.open}
        onOpenChange={(open) => setDeleting((current) => ({ ...current, open }))}
        onDeleted={(removed) => {
          const removedSet = new Set(removed);
          setSelectedPaths((current) => current.filter((item) => !removedSet.has(item)));
          fetchListing(path);
          refreshDiskSpace();
          refreshUsage();
        }}
      />

      <RenameLibraryDialog
        key={"rename-library-" + renaming.key}
        entry={renaming.entry}
        open={renaming.open}
        onOpenChange={(open) => setRenaming((current) => ({ ...current, open }))}
        onRenamed={(nextPath) => {
          setSelectedPaths([nextPath]);
          anchorPathRef.current = nextPath;
          fetchListing(path);
        }}
      />
    </section>
  );
}

function LibrarySummary(props: {
  usage: UsageSnapshot | null;
  availableBytes: number | null;
  totalBytes: number | null;
}) {
  const { usage } = props;
  return (
    <span className="flex min-w-0 items-center gap-3 truncate text-xs text-muted-foreground tabular-nums">
      {usage && (
        <span
          title={
            usage.computedAt
              ? `统计于 ${formatDateTime(usage.computedAt)}${usage.computing ? "，正在重新统计" : ""}`
              : "正在统计"
          }
        >
          已占用{" "}
          {usage.usage ? (
            <>
              <span className="text-foreground">{formatBytes(usage.usage.usedBytes)}</span>
              {` · ${usage.usage.fileCount} 个录像`}
            </>
          ) : (
            "—"
          )}
          {usage.computing && (
            <span className="ml-1.5 inline-flex items-center gap-1">
              <Loader2 className="size-3 animate-spin" aria-hidden />
              统计中
            </span>
          )}
        </span>
      )}
      {props.availableBytes !== null && (
        <span>
          磁盘剩余 <span className="text-foreground">{formatBytes(props.availableBytes)}</span>
          {props.totalBytes !== null && ` / ${formatBytes(props.totalBytes)}`}
        </span>
      )}
    </span>
  );
}

function CrumbButton(props: { current: boolean; title?: string; onClick: () => void; children: string }) {
  if (props.current) {
    return (
      <BreadcrumbPage className="block max-w-[28rem] truncate" title={props.title}>
        {props.children}
      </BreadcrumbPage>
    );
  }
  return (
    <BreadcrumbLink asChild>
      <button type="button" title={props.title} onClick={props.onClick} className="block max-w-[16rem] truncate">
        {props.children}
      </button>
    </BreadcrumbLink>
  );
}

function CrumbSegment(props: { label: string; current: boolean; onClick: () => void }) {
  return (
    <>
      <BreadcrumbSeparator />
      <BreadcrumbItem className="min-w-0">
        <CrumbButton current={props.current} onClick={props.onClick}>
          {props.label}
        </CrumbButton>
      </BreadcrumbItem>
    </>
  );
}

function GroupRow({
  row,
  style,
  collapsed,
  onToggle,
}: {
  row: Extract<Row, { type: "group" }>;
  style: CSSProperties;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      style={style}
      onClick={onToggle}
      title={collapsed ? "点击展开分段" : "点击折叠分段"}
      className="absolute inset-x-0 grid h-8 cursor-default grid-cols-[minmax(0,1fr)_88px_112px_64px] items-center gap-3 border-b bg-muted/60 px-3 text-xs text-muted-foreground select-none hover:bg-accent"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {collapsed ? <ChevronRight className="size-3.5 shrink-0" aria-hidden /> : <ChevronDown className="size-3.5 shrink-0" aria-hidden />}
        <Layers className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate" title={row.name}>
          {row.name}
        </span>
        <span className="shrink-0">· {row.count} 段</span>
      </span>
      <span className="text-right tabular-nums">{formatBytes(row.size)}</span>
      <span className="tabular-nums">{formatDateTime(row.latest)}</span>
      <span />
    </div>
  );
}

interface EntryRowProps {
  entry: LibraryEntry;
  nested: boolean;
  style: CSSProperties;
  selected: boolean;
  onSelect: (event: MouseEvent) => void;
  onActivate: () => void;
  onReveal: () => void;
}

function EntryRow({ entry, nested, style, selected, onSelect, onActivate, onReveal }: EntryRowProps) {
  const isDir = entry.kind === "dir";
  return (
    <div
      role="option"
      aria-selected={selected}
      data-path={entry.path}
      style={style}
      onClick={onSelect}
      onDoubleClick={onActivate}
      title={isDir ? "双击进入文件夹" : "双击用系统播放器打开"}
      className={cn(
        "group absolute inset-x-0 grid h-11 cursor-default grid-cols-[minmax(0,1fr)_88px_112px_64px] items-center gap-3 border-b px-3 select-none hover:bg-accent",
        selected && "bg-selection hover:bg-selection",
      )}
    >
      <span className={cn("flex min-w-0 items-center gap-2.5", nested && "pl-5")}>
        {isDir ? (
          <Folder className="size-4 shrink-0 text-primary" aria-hidden />
        ) : (
          <FileVideo className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span className="truncate" title={entry.name}>{entry.name}</span>
        {entry.recording && (
          <Badge variant="destructive" className="shrink-0">
            录制中
          </Badge>
        )}
        {entry.segment !== null && nested && (
          <span className="shrink-0 rounded bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">
            第 {entry.segment + 1} 段
          </span>
        )}
      </span>
      <span className="text-right text-muted-foreground tabular-nums">
        {isDir ? (entry.childCount === null ? "—" : `${entry.childCount} 项`) : formatBytes(entry.size)}
      </span>
      <span className="text-muted-foreground tabular-nums">{formatDateTime(entry.modifiedAt)}</span>
      <span
        className={cn(
          "flex justify-end gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100",
          selected && "opacity-100",
        )}
      >
        <RowAction label={isDir ? "进入文件夹" : "用系统播放器打开"} onClick={onActivate}>
          {isDir ? <FolderOpen aria-hidden /> : <Play aria-hidden />}
        </RowAction>
        <RowAction label="在文件夹中显示" onClick={onReveal}>
          <FolderSearch aria-hidden />
        </RowAction>
      </span>
    </div>
  );
}

/** 行内按钮用原生 title 提示：列表可能有几千行，不给每行挂两个 Radix tooltip。 */
function RowAction(props: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={props.label}
      title={props.label}
      onClick={(event) => {
        event.stopPropagation();
        props.onClick();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {props.children}
    </Button>
  );
}

function EmptyFolder({
  atRoot,
  root,
  uncreated,
  onNavigate,
}: {
  atRoot: boolean;
  root: string;
  uncreated?: boolean;
  onNavigate?: Navigate;
}) {
  return (
    <div className="flex flex-1 items-center justify-center">
      <div className="flex max-w-sm flex-col items-center gap-2 px-6 py-14 text-center">
        <span className="mb-1 grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
          <FolderOpen className="size-5" aria-hidden />
        </span>
        <p className="m-0 text-sm font-medium">{atRoot ? "还没有录像" : "这个文件夹是空的"}</p>
        <p className="m-0 break-all text-muted-foreground">
          {atRoot
            ? uncreated
              ? `开始录制后会自动创建目录，录像将按“平台/主播”保存在 ${root}。`
              : `录制完成的文件会按“平台/主播”保存在 ${root}，并显示在这里。`
            : "这里没有子文件夹，也没有录像文件。"}
        </p>
        {atRoot && uncreated && onNavigate && (
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => onNavigate("rooms")}>
              前往直播间
            </Button>
            <Button variant="outline" size="sm" onClick={() => onNavigate("settings", { settingsGroup: "record" })}>
              <Settings aria-hidden />
              更改目录
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

interface LibraryErrorViewProps {
  error: LibraryError;
  /** 错误出在根目录本身；只有这时才建议到设置中换保存目录。 */
  atRoot: boolean;
  creatingRoot: boolean;
  onCreateRoot: () => void;
  onNavigate: Navigate;
  onRetry: () => void;
  onRoot: () => void;
}

function LibraryErrorView({ error, atRoot, creatingRoot, onCreateRoot, onNavigate, onRetry, onRoot }: LibraryErrorViewProps) {
  const view = (() => {
    switch (error.kind) {
      case "root_missing":
        return {
          title: "找不到录像目录",
          description: `保存目录 ${error.root} 不存在。可能是移动硬盘没有连接，或者目录被移动、删除。可以手动创建该目录，或到设置中修改保存目录。`,
          settings: true,
          canCreate: true,
        };
      case "root_not_directory":
        return {
          title: "保存目录不是文件夹",
          description: `${error.root} 是一个文件，不能用来保存录像。请到设置中修改保存目录。`,
          settings: true,
        };
      case "permission_denied":
        return atRoot
          ? {
              title: "没有权限读取录像目录",
              description: `${error.message}。请检查文件夹权限，或到设置中换一个保存目录。`,
              settings: true,
            }
          : {
              title: "没有权限读取这个文件夹",
              description: `${error.message}。请检查这个文件夹的权限。`,
              root: true,
            };
      case "not_found":
        return { title: "这个文件夹已不存在", description: error.message, root: true };
      default:
        return { title: "无法读取录像目录", description: error.message };
    }
  })();

  return (
    <div className="flex flex-1 items-center justify-center">
      <div role="alert" className="flex max-w-md flex-col items-center gap-2 px-6 py-14 text-center">
        <span className="mb-1 grid size-10 place-items-center rounded-full bg-status-recording-soft text-destructive">
          <AlertTriangle className="size-5" aria-hidden />
        </span>
        <p className="m-0 text-sm font-medium">{view.title}</p>
        <p className="m-0 break-all text-muted-foreground">{view.description}</p>
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          {"canCreate" in view && view.canCreate && (
            <Button size="sm" onClick={onCreateRoot} disabled={creatingRoot}>
              {creatingRoot ? <Loader2 className="animate-spin" aria-hidden /> : <FolderPlus aria-hidden />}
              {creatingRoot ? "正在创建…" : "创建该目录"}
            </Button>
          )}
          {"settings" in view && view.settings && (
            <Button
              variant={"canCreate" in view && view.canCreate ? "outline" : "default"}
              size="sm"
              onClick={() => onNavigate("settings", { settingsGroup: "record" })}
            >
              <Settings aria-hidden />
              前往设置
            </Button>
          )}
          {"root" in view && view.root ? (
            <Button size="sm" onClick={onRoot}>
              返回录像目录
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RotateCw aria-hidden />
              重新检查
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** 复制录像的完整路径（保存目录 + 相对路径，分隔符跟随保存目录）。 */
async function copyPath(root: string, relative: string): Promise<void> {
  const separator = root.includes("\\") ? "\\" : "/";
  const full = root ? `${root.replace(/[\\/]+$/, "")}${separator}${relative.split("/").join(separator)}` : relative;
  try {
    await navigator.clipboard.writeText(full);
    toast.success("已复制路径", { description: full });
  } catch (error) {
    toast.error("复制失败", { description: String(error) });
  }
}

function SortHeader(props: {
  label: string;
  active: boolean;
  desc: boolean;
  align?: "left" | "right";
  onClick: () => void;
}) {
  return (
    <div className={cn("flex items-center", props.align === "right" && "justify-end")}>
      <Button
        variant="ghost"
        size="sm"
        className={props.align === "right" ? "-mr-2.5" : "-ml-2.5"}
        onClick={props.onClick}
        aria-label={`按${props.label}排序`}
      >
        {props.label}
        {props.active ? (
          props.desc ? (
            <ArrowDown aria-hidden />
          ) : (
            <ArrowUp aria-hidden />
          )
        ) : (
          <ArrowUpDown aria-hidden />
        )}
      </Button>
    </div>
  );
}

function DeleteLibraryDialog({
  entries,
  open,
  onOpenChange,
  onDeleted,
}: {
  entries: LibraryEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: (removed: string[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [permanent, setPermanent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recordingEntries = entries.filter((entry) => entry.recording);
  const deletableEntries = entries.filter((entry) => !entry.recording);
  const hasDir = deletableEntries.some((entry) => entry.kind === "dir");
  const names = entries.slice(0, 5).map((entry) => entry.name).join("、");
  const more = entries.length > 5 ? ` 等 ${entries.length} 项` : "";

  async function confirm() {
    if (deletableEntries.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const removed = await api.deleteLibraryItems(
        deletableEntries.map((entry) => entry.path),
        permanent,
      );
      onDeleted(removed);
      toast.success(permanent ? `已永久删除 ${removed.length} 项` : `已将 ${removed.length} 项移入回收站`);
      onOpenChange(false);
    } catch (reason) {
      setError(toLibraryError(reason).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog open={open && entries.length > 0} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {permanent ? "永久删除" : "移入回收站"} {entries.length === 1 ? entries[0].name : `${entries.length} 项`}？
          </AlertDialogTitle>
          <AlertDialogDescription>
            {entries.length > 1 && (
              <span className="block break-all">
                {names}
                {more}。
              </span>
            )}
            {permanent
              ? `此操作会直接从磁盘永久删除${hasDir ? "所选文件夹及其内部全部文件" : "所选文件"}，不经过回收站且无法恢复。`
              : `${hasDir ? "所选文件夹及其内部文件" : "所选文件"}将被移入系统回收站，可在回收站中恢复。`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex items-center gap-2">
          <Checkbox
            id="delete-library-permanent"
            checked={permanent}
            onCheckedChange={(value) => setPermanent(value === true)}
            disabled={busy}
          />
          <Label htmlFor="delete-library-permanent" className="text-xs font-normal text-muted-foreground">
            跳过回收站，永久删除（网络盘不支持回收站时可勾选）
          </Label>
        </div>
        {recordingEntries.length > 0 && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-status-recording-soft px-3 py-2 text-(length:--text-dense)"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            <span className="min-w-0 flex-1 break-all">
              {deletableEntries.length === 0
                ? "所选项目正在录制中，请先停止录制后再删除。"
                : `其中 ${recordingEntries.length} 项正在录制中，将被跳过。`}
            </span>
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-status-recording-soft px-3 py-2 text-(length:--text-dense) select-text"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            <span className="min-w-0 flex-1 break-all">{error}</span>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <Button variant="destructive" onClick={() => void confirm()} disabled={busy || deletableEntries.length === 0}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
            {recordingEntries.length > 0 && deletableEntries.length > 0
              ? `${permanent ? "永久删除" : "移入回收站"}其余 ${deletableEntries.length} 项`
              : permanent
                ? "永久删除"
                : "移入回收站"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function RenameLibraryDialog({
  entry,
  open,
  onOpenChange,
  onRenamed,
}: {
  entry: LibraryEntry | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRenamed: (nextPath: string) => void;
}) {
  const [name, setName] = useState(entry?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!entry || busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("名称不能为空");
      return;
    }
    if (trimmed === entry.name) {
      onOpenChange(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const nextPath = await api.renameLibraryItem(entry.path, trimmed);
      toast.success(`已重命名为 ${trimmed}`);
      onRenamed(nextPath);
      onOpenChange(false);
    } catch (reason) {
      setError(toLibraryError(reason).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open && entry !== null} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="flex flex-col gap-4"
        >
          <DialogHeader>
            <DialogTitle>重命名{entry?.kind === "dir" ? "文件夹" : "文件"}</DialogTitle>
            <DialogDescription>修改「{entry?.name}」的名称。</DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
          />
          {error && (
            <p role="alert" className="m-0 text-xs text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
