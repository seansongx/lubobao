// 动态：按时间倒序列出开播、下播、录制、转为 MP4、录后脚本、失败和用户操作，向下滚动分页加载，收到 activity 事件实时插入。
// 数据来自 Rust TaskManager::list_activity（src-tauri/src/tasks/activity.rs）。

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDot,
  CircleStop,
  Copy,
  Download,
  FileVideo,
  FolderSearch,
  Library,
  Loader2,
  MousePointerClick,
  Radio,
  RotateCw,
  Search,
  Square,
  SquareTerminal,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { dayKey, formatClock, formatDateTime, formatDay, formatDuration } from "@/components/format";
import type { FocusRequest, Navigate } from "@/components/navigation";
import { usePageActive } from "@/components/page-activity";
import { PageHeader } from "@/components/page-header";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { api, isMockBackend, type ActivityEntry, type ActivityKind, type TaskId, type TaskSnapshot } from "@/lib/api";
import { withShortcut } from "@/lib/platform";
import { useTasks } from "@/lib/use-backend";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 50;

interface ActivityPageProps {
  onNavigate: Navigate;
  /** 从别处跳过来时要筛选的任务（页面保活，按 seq 应用）。 */
  focusTask?: FocusRequest<TaskId> | null;
}

const KIND_FILTERS: { value: ActivityKind; label: string }[] = [
  { value: "live_start", label: "开播" },
  { value: "live_end", label: "下播" },
  { value: "record_start", label: "开始录制" },
  { value: "record_end", label: "录制结束" },
  { value: "convert", label: "转为 MP4" },
  { value: "script", label: "录后脚本" },
  { value: "failure", label: "失败" },
  { value: "warning", label: "提醒" },
  { value: "user_action", label: "用户操作" },
];

type Tone = "recording" | "failure" | "retrying" | "notify" | "muted";

const TONE_CLASS: Record<Tone, string> = {
  recording: "bg-status-recording-soft text-status-recording",
  failure: "bg-status-recording-soft text-destructive",
  retrying: "bg-status-retrying/15 text-status-retrying",
  notify: "bg-primary/10 text-primary",
  muted: "bg-muted text-muted-foreground",
};

/** 检测失败的这几类会自动重试，用琥珀色；其余失败需要用户处理，用红色警告。与 derive_display 一致。 */
const RETRYABLE = new Set(["network", "rate_limited", "parse", "preparing"]);

const FAILURE_KIND_LABEL: Record<string, string> = {
  network: "网络错误，会自动重试",
  rate_limited: "请求过于频繁，会自动重试",
  parse: "解析失败，会自动重试",
  auth_required: "需要登录，请在设置中填写 Cookie",
  invalid_url: "链接无效",
  config: "配置有误",
  preparing: "正在准备组件，稍后自动检测",
};

const QUALITY_LABEL: Record<string, string> = { OD: "原画", UHD: "超清", HD: "高清", SD: "标清", LD: "流畅" };

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function visual(entry: ActivityEntry): { icon: LucideIcon; tone: Tone; label: string } {
  switch (entry.kind) {
    case "live_start":
      return { icon: Radio, tone: "notify", label: "开播" };
    case "live_end":
      return { icon: CircleStop, tone: "muted", label: "下播" };
    case "record_start":
      return { icon: CircleDot, tone: "recording", label: "开始录制" };
    case "record_end":
      return { icon: Square, tone: "muted", label: "录制结束" };
    case "failure": {
      const kind = str(entry.detail?.kind);
      if (kind === "convert") return { icon: AlertTriangle, tone: "failure", label: "转为 MP4 失败" };
      return kind && RETRYABLE.has(kind)
        ? { icon: RotateCw, tone: "retrying", label: "检测失败，重试中" }
        : { icon: AlertTriangle, tone: "failure", label: "失败" };
    }
    // 录后转 MP4 的开始和完成；转换失败记为 failure（detail.kind 为 convert）。
    case "convert":
      return { icon: FileVideo, tone: "notify", label: "转为 MP4" };
    // 录后脚本执行成功；失败和退出时中止记为 warning（detail.kind 为 script）。
    case "script":
      return { icon: SquareTerminal, tone: "notify", label: "录后脚本" };
    case "user_action":
      return { icon: MousePointerClick, tone: "muted", label: "用户操作" };
    // 录制仍在进行，只是有需要留意的情况（例如 SOCKS 代理无法用于录制，已直连）。
    case "warning":
      return { icon: CircleAlert, tone: "retrying", label: "提醒" };
  }
}

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** 从 detail 拼出一行补充说明。 */
function describe(entry: ActivityEntry): string | null {
  const detail = entry.detail ?? {};
  const parts: string[] = [];
  const title = str(detail.title);
  if (title) parts.push(`直播标题：${title}`);
  const quality = str(detail.quality);
  if (quality) parts.push(QUALITY_LABEL[quality] ?? quality);
  if (typeof detail.durationMs === "number") parts.push(`时长 ${formatDuration(detail.durationMs)}`);
  if (typeof detail.durationSecs === "number") parts.push(`时长 ${formatDuration(detail.durationSecs * 1000)}`);
  const filePath = str(detail.filePath);
  if (filePath) parts.push(basename(filePath));
  const failureKind = entry.kind === "failure" ? str(detail.kind) : null;
  if (failureKind && FAILURE_KIND_LABEL[failureKind]) parts.push(FAILURE_KIND_LABEL[failureKind]);
  const url = str(detail.url);
  if (url) parts.push(url);
  return parts.length ? parts.join(" · ") : null;
}

/** 按 id 去重并倒序合并。 */
function merge(current: ActivityEntry[], incoming: ActivityEntry[]): ActivityEntry[] {
  const seen = new Set(current.map((entry) => entry.id));
  const added = incoming.filter((entry) => !seen.has(entry.id));
  if (added.length === 0) return current;
  return [...current, ...added].sort((a, b) => b.id - a.id);
}

type KindFilterValue = ActivityKind | "issues";

interface Filter {
  taskId: TaskId | null;
  kind: KindFilterValue | null;
}

function kindsForApi(kind: KindFilterValue | null): ActivityKind[] | undefined {
  if (kind === null) return undefined;
  if (kind === "issues") return ["failure", "warning"];
  return [kind];
}

function matches(entry: ActivityEntry, filter: Filter): boolean {
  if (filter.taskId !== null && entry.taskId !== filter.taskId) return false;
  if (filter.kind === null) return true;
  if (filter.kind === "issues") return entry.kind === "failure" || entry.kind === "warning";
  return (
    entry.kind === filter.kind ||
    // 与 Rust 一致：「转为 MP4」「录后脚本」也包括它们的失败和提醒。
    ((filter.kind === "convert" || filter.kind === "script") && entry.detail?.kind === filter.kind)
  );
}

function matchesSearch(entry: ActivityEntry, needle: string, taskName?: string): boolean {
  if (!needle) return true;
  const haystacks = [
    taskName,
    entry.anchorName,
    entry.message,
    describe(entry),
    str(entry.detail?.filePath),
    str(entry.detail?.stderr),
    str(entry.detail?.url),
    str(entry.detail?.title),
  ];
  return haystacks.some((value) => value && value.toLowerCase().includes(needle));
}

function buildCopyText(entry: ActivityEntry, name: string): string {
  const lines = [`[${formatDateTime(entry.at)}] ${name || "已删除的任务"}：${entry.message}`];
  const detail = entry.detail;
  if (detail) {
    const filePath = str(detail.filePath) ?? str(detail.targetPath);
    if (filePath) lines.push(`文件：${filePath}`);
    const sourcePath = str(detail.sourcePath);
    if (sourcePath) lines.push(`源文件：${sourcePath}`);
    const url = str(detail.url);
    if (url) lines.push(`链接：${url}`);
    if (typeof detail.exitCode === "number") lines.push(`退出码：${detail.exitCode}`);
    const stderr = str(detail.stderr);
    if (stderr) lines.push(`输出：\n${stderr}`);
  }
  return lines.join("\n");
}

type LoadState = "loading" | "idle" | "loadingMore" | "error";

export function ActivityPage({ onNavigate, focusTask }: ActivityPageProps) {
  const tasks = useTasks();
  const active = usePageActive();
  const activeRef = useRef(active);
  const [filter, setFilter] = useState<Filter>(() => ({ taskId: focusTask?.value ?? null, kind: null }));
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<ActivityEntry[]>([]);
  const [pending, setPending] = useState<ActivityEntry[]>([]);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [error, setError] = useState<string | null>(null);
  const [freshIds, setFreshIds] = useState<Set<number>>(new Set());
  const request = useRef(0);
  const filterRef = useRef(filter);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const fetchPage = useCallback((target: Filter, before: number | null, replace = false) => {
    const id = ++request.current;
    setState(before === null ? "loading" : "loadingMore");
    setError(null);
    api
      .listActivity({
        taskId: target.taskId ?? undefined,
        kinds: kindsForApi(target.kind),
        before: before ?? undefined,
        limit: PAGE_SIZE,
      })
      .then(
        (page) => {
          if (id !== request.current) return;
          setItems((current) => (replace ? page.items : merge(current, page.items)));
          setNextBefore(page.nextBefore);
          setState("idle");
        },
        (failure: unknown) => {
          if (id !== request.current) return;
          setError(String((failure as { message?: unknown })?.message ?? failure));
          setState("error");
        },
      );
  }, []);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  // 从直播间详情跳过来：只看该任务的全部动态。首次挂载时初始值已经用上，这里处理之后的跳转。
  const handledFocus = useRef(focusTask?.seq ?? 0);
  useEffect(() => {
    if (!focusTask || focusTask.seq === handledFocus.current) return;
    handledFocus.current = focusTask.seq;
    setFilter({ taskId: focusTask.value, kind: null });
    setQuery("");
  }, [focusTask]);

  // 筛选变化：保留旧列表直到新页到达再替换，避免切换筛选时闪白。
  useEffect(() => {
    filterRef.current = filter;
    setPending([]);
    setExpandedId(null);
    setNextBefore(null);
    scrollRef.current?.scrollTo({ top: 0 });
    fetchPage(filter, null, true);
  }, [filter, fetchPage]);

  const markFresh = useCallback((ids: number[]) => {
    setFreshIds((current) => {
      const next = new Set(current);
      for (const id of ids) next.add(id);
      if (next.size > 60) {
        const trimmed = [...next].slice(-40);
        return new Set(trimmed);
      }
      return next;
    });
  }, []);

  const flushPending = useCallback(() => {
    setPending((buffered) => {
      if (buffered.length === 0) return buffered;
      setItems((current) => merge(current, buffered));
      markFresh(buffered.map((entry) => entry.id));
      return [];
    });
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [markFresh]);

  // 实时插入：在顶部直接插入；用户正在往下翻看时暂存，避免列表跳动。
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void api
      .onActivity((entry) => {
        if (!matches(entry, filterRef.current)) return;
        const scrolledDown = activeRef.current && (scrollRef.current?.scrollTop ?? 0) > 40;
        if (scrolledDown) {
          setPending((current) => merge(current, [entry]));
          return;
        }
        setItems((current) => merge(current, [entry]));
        // 页面隐藏时照常收下新动态，但不标记为新到（否则切回来才播放入场动画）。
        if (activeRef.current) markFresh([entry.id]);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [markFresh]);

  // 滚到底部附近时加载下一页。
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || nextBefore === null || state !== "idle") return;
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) fetchPage(filterRef.current, nextBefore);
      },
      { root: scrollRef.current, rootMargin: "200px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [nextBefore, state, fetchPage, items.length]);

  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const taskOptions = useMemo(
    () => tasks.slice().sort((a, b) => a.anchorName.localeCompare(b.anchorName, "zh-CN")),
    [tasks],
  );

  const needle = query.trim().toLowerCase();
  const visibleItems = useMemo(
    () =>
      needle
        ? items.filter((entry) =>
            matchesSearch(entry, needle, entry.taskId === null ? undefined : taskById.get(entry.taskId)?.anchorName),
          )
        : items,
    [items, needle, taskById],
  );

  // 列表按 id 排序、按 at 分组：时钟回拨时同一天可能出现两段，key 用首条 id 保证唯一。
  const days = useMemo(() => {
    const groups: { key: number; day: number; entries: ActivityEntry[] }[] = [];
    for (const entry of visibleItems) {
      const day = dayKey(entry.at);
      const last = groups[groups.length - 1];
      if (last && last.day === day) last.entries.push(entry);
      else groups.push({ key: entry.id, day, entries: [entry] });
    }
    return groups;
  }, [visibleItems]);

  const filtered = filter.taskId !== null || filter.kind !== null || needle.length > 0;
  const clearTargetName = filter.taskId !== null ? taskById.get(filter.taskId)?.anchorName : null;

  const confirmClearActivity = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      const removed = await api.clearActivity(filter.taskId ?? undefined);
      setItems([]);
      setPending([]);
      setExpandedId(null);
      setNextBefore(null);
      setConfirmClear(false);
      toast.success(removed > 0 ? `已清空 ${removed} 条动态` : "没有可清空的动态");
    } catch (reason) {
      toast.error("清空动态失败", { description: String((reason as { message?: unknown })?.message ?? reason) });
    } finally {
      setClearing(false);
    }
  };

  const exportActivity = () => {
    if (visibleItems.length === 0) return;
    const lines = visibleItems.map((entry) => {
      const name = (entry.taskId === null ? undefined : taskById.get(entry.taskId)?.anchorName) ?? entry.anchorName;
      return buildCopyText(entry, name);
    });
    const blob = new Blob([lines.join("\n\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const date = new Date().toISOString().slice(0, 10);
    const link = document.createElement("a");
    link.href = url;
    link.download = `lubobao-activity-${date}.txt`;
    link.click();
    URL.revokeObjectURL(url);
    toast.success(`已导出 ${visibleItems.length} 条动态`);
  };

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader
        title="动态"
        actions={
          <>
            <InputGroup className="w-[200px] min-w-[140px] shrink">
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
                placeholder="搜索已加载动态"
                aria-label="搜索已加载动态"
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
            <Button variant="outline" disabled={visibleItems.length === 0} onClick={exportActivity}>
              <Download aria-hidden />
              导出
            </Button>
            <Button
              variant="outline"
              disabled={items.length === 0 && pending.length === 0}
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 aria-hidden />
              清空
            </Button>
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-(--page-pad) pt-2.5">
        <ToggleGroup
          type="single"
          size="sm"
          spacing={0}
          variant="outline"
          value={filter.kind ?? "all"}
          onValueChange={(value) =>
            value && setFilter((current) => ({ ...current, kind: value === "all" ? null : (value as KindFilterValue) }))
          }
          aria-label="按类型筛选"
        >
          <ToggleGroupItem value="all">全部</ToggleGroupItem>
          <ToggleGroupItem value="issues">仅异常</ToggleGroupItem>
          {KIND_FILTERS.map((option) => (
            <ToggleGroupItem
              key={option.value}
              value={option.value}
            >
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Select
          value={filter.taskId === null ? "all" : String(filter.taskId)}
          onValueChange={(value) =>
            setFilter((current) => ({ ...current, taskId: value === "all" ? null : Number(value) }))
          }
        >
          <SelectTrigger size="sm" className="w-40" aria-label="按任务筛选">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">全部任务</SelectItem>
            </SelectGroup>
            {(taskOptions.length > 0 || (filter.taskId !== null && !taskById.has(filter.taskId))) && (
              <>
                <SelectSeparator />
                <SelectGroup>
                  {taskOptions.map((task) => (
                    <SelectItem key={task.id} value={String(task.id)}>
                      {task.anchorName} · {task.platformName}
                    </SelectItem>
                  ))}
                  {/* 筛选中的任务被删除后仍保留选项，避免显示空白。 */}
                  {filter.taskId !== null && !taskById.has(filter.taskId) && (
                    <SelectItem value={String(filter.taskId)}>已删除的任务</SelectItem>
                  )}
                </SelectGroup>
              </>
            )}
          </SelectContent>
        </Select>
      </div>

      {pending.length > 0 && (
        <div className="flex justify-center px-(--page-pad) pt-2">
          <Button variant="outline" size="xs" onClick={flushPending}>
            <ArrowUp aria-hidden />
            有 {pending.length} 条新动态，点击查看
          </Button>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={(event) => {
          if (pending.length > 0 && event.currentTarget.scrollTop <= 20) flushPending();
        }}
        className="mx-2.5 mt-3 mb-2 flex min-h-0 flex-1 flex-col overflow-y-auto text-(length:--text-dense)"
      >
        {state === "loading" && items.length === 0 ? (
          <CenterNote>
            <Loader2 className="size-4 animate-spin" aria-hidden />
            正在读取动态…
          </CenterNote>
        ) : state === "error" && items.length === 0 ? (
          <ErrorNote message={error} onRetry={() => fetchPage(filter, null)} />
        ) : visibleItems.length === 0 ? (
          <EmptyNote
            filtered={filtered}
            onClear={() => {
              setFilter({ taskId: null, kind: null });
              setQuery("");
            }}
          />
        ) : (
          <>
            {days.map((group) => (
              <div key={group.key}>
                <div className="sticky top-0 z-10 border-b bg-content px-3.5 py-2 text-xs font-semibold text-muted-foreground backdrop-blur-xl">
                  {formatDay(group.day)}
                </div>
                {group.entries.map((entry) => (
                  <ActivityRow
                    key={entry.id}
                    entry={entry}
                    task={entry.taskId === null ? undefined : taskById.get(entry.taskId)}
                    fresh={freshIds.has(entry.id)}
                    expanded={expandedId === entry.id}
                    onToggleExpand={() => setExpandedId((current) => (current === entry.id ? null : entry.id))}
                    onNavigate={onNavigate}
                  />
                ))}
              </div>
            ))}
            <div ref={sentinelRef} className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
              {state === "loadingMore" ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  正在加载更早的动态…
                </>
              ) : state === "error" ? (
                <>
                  <span className="text-destructive">加载失败：{error}</span>
                  <Button variant="ghost" size="xs" onClick={() => fetchPage(filter, nextBefore)}>
                    重试
                  </Button>
                </>
              ) : nextBefore === null ? (
                "没有更早的动态了"
              ) : (
                <Button variant="ghost" size="xs" onClick={() => fetchPage(filter, nextBefore)}>
                  加载更多
                </Button>
              )}
            </div>
          </>
        )}
      </div>
      <AlertDialog open={confirmClear} onOpenChange={(next) => !clearing && setConfirmClear(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {filter.taskId !== null ? `清空「${clearTargetName || "该任务"}」的动态？` : "清空全部动态记录？"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              清空后历史动态将无法恢复，不影响直播间任务和已录制的录像文件。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={clearing}>取消</AlertDialogCancel>
            <Button variant="destructive" disabled={clearing} onClick={() => void confirmClearActivity()}>
              {clearing ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
              清空
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

interface ActivityRowProps {
  entry: ActivityEntry;
  task: TaskSnapshot | undefined;
  fresh: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onNavigate: Navigate;
}

function ActivityRow({ entry, task, fresh, expanded, onToggleExpand, onNavigate }: ActivityRowProps) {
  const { icon: Icon, tone, label } = visual(entry);
  const description = describe(entry);
  const open = task ? () => onNavigate("rooms", { taskId: task.id }) : undefined;
  const name = task?.anchorName ?? entry.anchorName;
  const detail = entry.detail ?? {};
  const detailKind = str(detail.kind);
  const filePath = str(detail.filePath) ?? str(detail.targetPath);
  const sourcePath = str(detail.sourcePath);
  const files = Array.isArray(detail.files) ? detail.files.filter((item): item is string => typeof item === "string") : [];
  const stderr = str(detail.stderr);
  const exitCode = typeof detail.exitCode === "number" ? detail.exitCode : null;

  const actionButton = (() => {
    if (entry.kind === "failure" && detailKind === "auth_required") {
      return { label: "配置账号", onClick: () => onNavigate("settings", { settingsGroup: "accounts" }) };
    }
    if ((entry.kind === "failure" || entry.kind === "warning") && detailKind === "script") {
      return { label: "检查脚本", onClick: () => onNavigate("settings", { settingsGroup: "script" }) };
    }
    if (open && tone === "failure") {
      return { label: "处理", onClick: open };
    }
    return null;
  })();

  const copyDetail = async () => {
    try {
      await navigator.clipboard.writeText(buildCopyText(entry, name));
      toast.success("已复制动态详情");
    } catch (error) {
      toast.error("复制失败", { description: String(error) });
    }
  };

  const revealFile = async (target: string) => {
    if (isMockBackend) {
      toast.info("浏览器预览无法打开本地文件夹", { description: target });
      return;
    }
    try {
      await revealItemInDir(target);
    } catch (error) {
      toast.error("无法打开文件夹", { description: String(error) });
    }
  };

  return (
    <div
      className={cn(
        "border-b last:border-b-0",
        fresh && "animate-in fade-in slide-in-from-top-1 duration-500 motion-reduce:animate-none",
      )}
    >
      <div
        className="grid cursor-default grid-cols-[16px_44px_28px_minmax(0,1fr)_auto] items-center gap-2.5 px-3.5 py-2.5 hover:bg-accent/50"
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("button, a")) return;
          if (window.getSelection()?.toString()) return;
          onToggleExpand();
        }}
      >
        <span className="grid place-items-center text-muted-foreground" aria-hidden>
          {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </span>
        <time
          dateTime={new Date(entry.at).toISOString()}
          title={formatDateTime(entry.at)}
          className="text-xs text-muted-foreground tabular-nums"
        >
          {formatClock(entry.at)}
        </time>
        <span className={cn("grid size-7 place-items-center rounded-full", TONE_CLASS[tone])} title={label}>
          <Icon className="size-3.5" aria-hidden />
          <span className="sr-only">{label}</span>
        </span>
        <div className="min-w-0">
          <div className={expanded ? "wrap-anywhere" : "truncate"}>
            {open ? (
              <Button variant="link" onClick={open} title="在直播间中查看">
                {name}
              </Button>
            ) : (
              <span className="font-medium text-muted-foreground" title="任务已删除">
                {name || "已删除的任务"}
              </span>
            )}{" "}
            <span className="select-text">{entry.message}</span>
          </div>
          {description && !expanded && (
            <div className="truncate text-xs text-muted-foreground select-text" title={description}>
              {description}
            </div>
          )}
        </div>
        {actionButton ? (
          <Button variant="outline" size="xs" onClick={actionButton.onClick}>
            {actionButton.label}
          </Button>
        ) : (
          <span />
        )}
      </div>

      {expanded && (
        <div className="flex flex-col gap-2 bg-muted/35 py-2.5 pr-4 pl-[106px] text-xs">
          <div className="text-muted-foreground tabular-nums select-text">
            时间：{formatDateTime(entry.at)} · 类型：{label}
          </div>
          {description && <div className="wrap-anywhere text-muted-foreground select-text">{description}</div>}
          {filePath && (
            <div className="break-all text-muted-foreground select-text">
              文件：<span className="text-foreground">{filePath}</span>
            </div>
          )}
          {sourcePath && sourcePath !== filePath && (
            <div className="break-all text-muted-foreground select-text">
              源文件：<span className="text-foreground">{sourcePath}</span>
            </div>
          )}
          {files.length > 0 && (
            <div className="flex flex-col gap-0.5 text-muted-foreground select-text">
              <span>分段文件（{files.length}）：</span>
              {files.map((item) => (
                <span key={item} className="break-all pl-2 text-foreground">
                  {item}
                </span>
              ))}
            </div>
          )}
          {exitCode !== null && (
            <div className="text-muted-foreground tabular-nums select-text">退出码：{exitCode}</div>
          )}
          {stderr && (
            <pre className="m-0 max-h-40 overflow-auto rounded-md border bg-background p-2 font-mono text-[11px] whitespace-pre-wrap break-all select-text">
              {stderr}
            </pre>
          )}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <Button variant="outline" size="xs" onClick={() => void copyDetail()}>
              <Copy aria-hidden />
              复制详情
            </Button>
            {filePath && (
              <>
                <Button variant="outline" size="xs" onClick={() => void revealFile(filePath)}>
                  <FolderSearch aria-hidden />
                  在文件夹中显示
                </Button>
                <Button variant="ghost" size="xs" onClick={() => onNavigate("library")}>
                  <Library aria-hidden />
                  前往录像库
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CenterNote({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center justify-center gap-2 text-muted-foreground">{children}</div>;
}

function EmptyNote({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  return (
    <div className="flex flex-1 items-center justify-center">
      <div className="flex max-w-sm flex-col items-center gap-2 px-6 py-14 text-center">
        <span className="mb-1 grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
          <Radio className="size-5" aria-hidden />
        </span>
        <p className="m-0 text-sm font-medium">{filtered ? "没有符合条件的动态" : "暂无动态"}</p>
        <p className="m-0 text-muted-foreground">
          {filtered
            ? "换一个任务或类型试试。"
            : "开播、开始录制、录制结束、失败和你的操作会按时间顺序显示在这里。"}
        </p>
        {filtered && (
          <Button variant="outline" size="sm" className="mt-2" onClick={onClear}>
            清除筛选
          </Button>
        )}
      </div>
    </div>
  );
}

function ErrorNote({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <div className="flex flex-1 items-center justify-center">
      <div role="alert" className="flex max-w-sm flex-col items-center gap-2 px-6 py-14 text-center">
        <span className="mb-1 grid size-10 place-items-center rounded-full bg-status-recording-soft text-destructive">
          <AlertTriangle className="size-5" aria-hidden />
        </span>
        <p className="m-0 text-sm font-medium">无法读取动态</p>
        <p className="m-0 break-all text-muted-foreground">{message}</p>
        <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
          <RotateCw aria-hidden />
          重试
        </Button>
      </div>
    </div>
  );
}
