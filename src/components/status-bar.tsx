import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, Cpu, HardDrive, Loader2, RotateCw, Timer, Wifi } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatBytes } from "@/components/format";
import type { Navigate } from "@/components/navigation";
import { useDiskSpace } from "@/components/use-library-space";
import { api, SETTINGS_CHANGED_EVENT, type FfmpegStatus, type TaskSnapshot } from "@/lib/api";
import { useFfmpegStatus, useSchedulerStatus } from "@/lib/use-backend";
import { cn } from "@/lib/utils";
import { formatBitrate, isRecordingActive } from "@/pages/rooms/format";

interface StatusItemProps {
  hint: ReactNode;
  className?: string;
  onClick?: () => void;
  children: ReactNode;
}

// 开发调试面板（src/dev/debug-panel.tsx）：只在开发构建里加载，正式构建里这个分支和模块都会被摇掉。
const DebugPanel = import.meta.env.DEV ? lazy(() => import("@/dev/debug-panel")) : null;

function StatusItem({ hint, className, onClick, children }: StatusItemProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {onClick ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={onClick}
            className={cn("min-w-0 gap-1.5 whitespace-nowrap px-1.5 font-normal", className)}
          >
            {children}
          </Button>
        ) : (
          <span className={cn("flex min-w-0 items-center gap-1.5 whitespace-nowrap", className)} tabIndex={0}>
            {children}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-sm whitespace-normal">
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}

function formatMiB(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface FfmpegView {
  label: string;
  hint: string;
  busy?: boolean;
  tone?: "error" | "warning";
  retry?: boolean;
}

function describeFfmpeg(status: FfmpegStatus | null): FfmpegView {
  if (!status) return { label: "FFmpeg 检查中", hint: "正在读取 FFmpeg 组件状态", busy: true };
  switch (status.state) {
    case "checking":
      return { label: "FFmpeg 检查中", hint: "正在检查本地已安装的版本", busy: true };
    case "notInstalled":
      return { label: "FFmpeg 准备下载", hint: "本地没有可用版本，即将开始下载", busy: true };
    case "waiting":
      return { label: "FFmpeg 等待安装", hint: "另一个录播宝窗口正在安装 FFmpeg，完成后自动使用", busy: true };
    case "downloading": {
      const percent = status.total > 0 ? Math.floor((status.downloaded / status.total) * 100) : 0;
      return {
        label: `FFmpeg 下载中 ${percent}%`,
        hint: `已下载 ${formatMiB(status.downloaded)} / ${formatMiB(status.total)}，来源 ${status.source}`,
        busy: true,
      };
    }
    case "verifying":
      return { label: "FFmpeg 校验中", hint: "正在校验并安装下载的文件", busy: true };
    case "ready":
      if (status.installError) {
        // 旧版本可用，新版本安装失败：提示原因并允许重试。
        return {
          label: `FFmpeg ${status.ffmpegVersion}（旧版本）`,
          hint: `正在使用旧版本 ${status.ffmpegVersion}。新版本安装失败：${status.installError}`,
          tone: "warning",
          retry: true,
        };
      }
      if (status.outdated) {
        // 旧版本可用，新版本正在后台安装，属于正常状态。
        return {
          label: `FFmpeg ${status.ffmpegVersion}（正在更新）`,
          hint: `正在使用旧版本 ${status.ffmpegVersion}，新版本在后台安装，完成后自动切换`,
        };
      }
      return { label: `FFmpeg ${status.ffmpegVersion}`, hint: `FFmpeg 可用：${status.path}` };
    case "failed":
      return {
        label: `FFmpeg 不可用：${status.reason}`,
        hint: status.reason,
        tone: "error",
        retry: status.retryable,
      };
  }
}

function FfmpegItem({ onOpen }: { onOpen: () => void }) {
  const status = useFfmpegStatus();
  const [retrying, setRetrying] = useState(false);
  const view = describeFfmpeg(status);

  const retry = () => {
    setRetrying(true);
    void api.retryFfmpegInstall().finally(() => setRetrying(false));
  };

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <StatusItem
        hint={view.hint}
        onClick={onOpen}
        className={cn(
          view.tone === "error" && "text-destructive",
          view.tone === "warning" && "text-status-retrying",
        )}
      >
        {view.busy ? (
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
        ) : view.tone ? (
          <AlertTriangle className="size-3.5" aria-hidden />
        ) : (
          <Cpu className="size-3.5" aria-hidden />
        )}
        <span className="max-w-[22rem] truncate">{view.label}</span>
      </StatusItem>
      {view.retry && (
        <Button variant="ghost" size="xs" onClick={retry} disabled={retrying}>
          <RotateCw aria-hidden />
          重试
        </Button>
      )}
    </span>
  );
}

/** 默认最低提醒线：剩余空间低于 max(5 GB, 用户停止阈值 × 1.5) 时用琥珀色提醒。 */
const MIN_LOW_DISK_BYTES = 5 * 1024 ** 3;

function DiskItem({ onOpen }: { onOpen: () => void }) {
  const { space: stats, failed } = useDiskSpace();
  const [thresholdGb, setThresholdGb] = useState(2);

  useEffect(() => {
    let alive = true;
    const sync = () => {
      api
        .getSettings()
        .then((settings) => {
          if (alive && Number.isFinite(settings.recording_space_threshold)) {
            setThresholdGb(settings.recording_space_threshold);
          }
        })
        .catch(() => {});
    };
    sync();
    window.addEventListener(SETTINGS_CHANGED_EVENT, sync);
    return () => {
      alive = false;
      window.removeEventListener(SETTINGS_CHANGED_EVENT, sync);
    };
  }, []);

  const lowThresholdBytes = Math.max(MIN_LOW_DISK_BYTES, thresholdGb * 1.5 * 1024 ** 3);
  const available = stats?.availableBytes ?? null;
  const low = available !== null && available < lowThresholdBytes;
  const hint = !stats
    ? failed
      ? "无法读取磁盘空间"
      : "正在读取磁盘空间"
    : available === null
      ? `无法查询 ${stats.root} 所在磁盘的剩余空间`
      : [
          `保存目录 ${stats.root} 所在磁盘剩余 ${formatBytes(available)}`,
          stats.totalBytes !== null && `，共 ${formatBytes(stats.totalBytes)}`,
          !stats.rootExists && "。保存目录不存在，显示的是上级目录所在磁盘",
          low && `。剩余空间接近停止阈值（${thresholdGb} GB），录制可能会停止`,
        ]
          .filter(Boolean)
          .join("");

  return (
    <StatusItem hint={hint} onClick={onOpen} className={cn(low && "text-status-retrying")}>
      {low ? <AlertTriangle className="size-3.5" aria-hidden /> : <HardDrive className="size-3.5" aria-hidden />}
      磁盘余量 <span className="tabular-nums">{available === null ? "—" : formatBytes(available)}</span>
    </StatusItem>
  );
}

/** 下次检测倒计时：自己每秒刷新，不牵动整条状态栏。 */
function NextCheckItem({ onOpen }: { onOpen: () => void }) {
  const status = useSchedulerStatus();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  let label = "—";
  let hint = "正在读取调度状态";
  if (status) {
    if (status.nextCheckAt === null) {
      hint = status.checking > 0 ? `正在检测 ${status.checking} 个直播间` : "没有排定的检测（无监控中的任务，或都在录制）";
      label = status.checking > 0 ? "检测中" : "—";
    } else {
      const seconds = Math.max(0, Math.round((status.nextCheckAt - now) / 1000));
      label = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
      hint = `下一次开播检测：${new Date(status.nextCheckAt).toLocaleTimeString("zh-CN", { hour12: false })}${
        status.checking > 0 ? `，正在检测 ${status.checking} 个` : ""
      }`;
    }
  }
  return (
    <StatusItem hint={hint} onClick={onOpen} className="ml-auto">
      <Timer className="size-3.5" aria-hidden />
      下次检测 <span className="tabular-nums">{label}</span>
    </StatusItem>
  );
}

export function StatusBar({ tasks, onNavigate }: { tasks: readonly TaskSnapshot[]; onNavigate: Navigate }) {
  const recordingCount = tasks.filter((task) => isRecordingActive(task.record)).length;
  const bitrateKbps = tasks.reduce(
    (sum, task) => sum + (task.record.state === "recording" ? task.record.bitrateKbps : 0),
    0,
  );

  return (
    <footer className="flex h-6 shrink-0 items-center gap-2 overflow-hidden border-t bg-statusbar px-3 text-(length:--text-small) text-muted-foreground">
      <FfmpegItem onOpen={() => onNavigate("settings", { settingsGroup: "components" })} />
      <Separator orientation="vertical" />
      <StatusItem hint="正在录制的任务数，点击查看" onClick={() => onNavigate("rooms", { roomsGroup: "recording" })}>
        <span className="size-[7px] rounded-full bg-status-recording" aria-hidden />
        录制中 <span className="tabular-nums">{recordingCount}</span>
      </StatusItem>
      <Separator orientation="vertical" />
      <StatusItem hint="所有录制任务的总码率">
        <Wifi className="size-3.5" aria-hidden />
        <span className="tabular-nums">{bitrateKbps > 0 ? formatBitrate(bitrateKbps) : "—"}</span>
      </StatusItem>
      <Separator orientation="vertical" />
      <DiskItem onOpen={() => onNavigate("library")} />
      <NextCheckItem onOpen={() => onNavigate("settings", { settingsGroup: "check" })} />
      {DebugPanel && (
        <>
          <Separator orientation="vertical" />
          <Suspense fallback={null}>
            <DebugPanel />
          </Suspense>
        </>
      )}
    </footer>
  );
}
