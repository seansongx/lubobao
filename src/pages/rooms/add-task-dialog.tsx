import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, CircleAlert, ExternalLink, Loader2, Plus, XCircle } from "lucide-react";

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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  api,
  isMockBackend,
  type Quality,
  type ResolvedRoom,
  type TaskId,
  type TaskSnapshot,
} from "@/lib/api";
import type { Navigate } from "@/components/navigation";
import { AnchorAvatar, PlatformTag } from "@/pages/rooms/anchor";
import { buyLicense } from "@/lib/license";
import { describeError, fixActionForError, qualityLabels, type ErrorFixTarget, type ErrorView } from "@/pages/rooms/format";
import { Notice } from "@/pages/rooms/notice";
import { statusText } from "@/pages/rooms/task-status";
import { RecordOptions } from "@/pages/rooms/task-form-fields";

interface BatchItemResult {
  url: string;
  status: "added" | "duplicate" | "error";
  label: string;
  detail?: string;
  taskId?: TaskId;
}

type Phase =
  | { step: "input" }
  | { step: "resolving"; force: boolean }
  | { step: "added"; task: TaskSnapshot }
  | { step: "duplicate"; existing: TaskSnapshot[]; candidate: ResolvedRoom }
  | { step: "error"; error: ErrorView; force: boolean }
  | { step: "batch"; total: number; done: number; running: boolean; results: BatchItemResult[] };

/** 浏览器假数据下的示例链接，便于演示各种结果。 */
const mockExamples: { label: string; url: string }[] = [
  { label: "新直播间", url: "https://live.douyin.com/745964462470" },
  { label: "重复（主页短链）", url: "https://v.douyin.com/CeiU5cbX" },
  { label: "快手", url: "https://live.kuaishou.com/u/3xdemo" },
  { label: "B站", url: "https://live.bilibili.com/22603245" },
  { label: "虎牙", url: "https://www.huya.com/52333" },
  { label: "斗鱼", url: "https://www.douyu.com/topic/demo?rid=5201314" },
  { label: "小红书", url: "https://www.xiaohongshu.com/livestream/570555100739016375" },
  { label: "YY", url: "https://www.yy.com/22490906/22490906" },
  { label: "网易CC", url: "https://cc.163.com/583946984" },
  { label: "微博", url: "https://weibo.com/l/wblive/p/show/1022:2321325026370190442592" },
  { label: "AcFun", url: "https://live.acfun.cn/live/179922" },
  { label: "花椒", url: "https://www.huajiao.com/user/243575475" },
  { label: "映客", url: "https://www.inke.cn/liveroom/index.html?uid=22954469&id=1720860391070904" },
  { label: "酷狗", url: "https://fanxing2.kugou.com/50428671?refer=2177&sourceFrom=" },
  { label: "六间房", url: "https://v.6.cn/58018" },
  { label: "百度", url: "https://live.baidu.com/m/media/pclive/pchome/live.html?room_id=9175031377&tab_category" },
  { label: "知乎", url: "https://www.zhihu.com/theater/10687?drama_id=2037464603865642996" },
  { label: "猫耳FM", url: "https://fm.missevan.com/live/868895007" },
  { label: "TikTok", url: "https://www.tiktok.com/@nbcnews/live" },
  { label: "Twitch", url: "https://www.twitch.tv/shroud" },
  { label: "YouTube", url: "https://www.youtube.com/@LofiGirl/live" },
  { label: "SOOP", url: "https://play.sooplive.com/superbsw123" },
  { label: "CHZZK", url: "https://chzzk.naver.com/live/0b33823ac81de48d5b78a38cdbc0ab94" },
  { label: "TwitCasting", url: "https://twitcasting.tv/twitcasting_jp" },
  { label: "ShowRoom", url: "https://www.showroom-live.com/r/yuo0503" },
  { label: "17Live", url: "https://17.live/en/live/321847" },
  { label: "需要登录", url: "https://live.douyin.com/login-required" },
  { label: "不支持的平台", url: "https://www.example.com/live/1" },
  { label: "网络错误", url: "https://live.douyin.com/network-timeout" },
];

interface AddTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 添加成功或用户选择查看已有任务后定位到该任务。 */
  onShowTask: (id: TaskId) => void;
  onNavigate?: Navigate;
}

export function AddTaskDialog({ open, onOpenChange, onShowTask, onNavigate }: AddTaskDialogProps) {
  const id = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // 父组件每次打开都换 key 重新挂载，草稿从空白开始，不会闪出上一次的内容。
  const [url, setUrl] = useState("");
  const [note, setNote] = useState("");
  const [quality, setQuality] = useState<Quality>("OD");
  const [notifyOnly, setNotifyOnly] = useState(false);
  const [defaultQuality, setDefaultQuality] = useState<Quality | undefined>();
  const [phase, setPhase] = useState<Phase>({ step: "input" });
  const touched = useRef({ quality: false, notifyOnly: false });

  const lines = useMemo(
    () =>
      url
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    [url],
  );
  const isBatch = lines.length > 1;

  // 默认值取自设置；设置晚到时，不覆盖用户已经改过的字段。
  useEffect(() => {
    if (!open) return;
    let active = true;
    void api.getSettings().then(
      (settings) => {
        if (!active) return;
        setDefaultQuality(settings.record_quality);
        if (!touched.current.quality) setQuality(settings.record_quality);
        if (!touched.current.notifyOnly) setNotifyOnly(settings.only_notify_no_record);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [open]);

  const busy = phase.step === "resolving" || (phase.step === "batch" && phase.running);

  async function submitBatch(batchLines: string[]) {
    const trimmedNote = note.trim() || undefined;
    const results: BatchItemResult[] = [];
    setPhase({ step: "batch", total: batchLines.length, done: 0, running: true, results: [] });
    for (let index = 0; index < batchLines.length; index++) {
      const line = batchLines[index];
      try {
        const result = await api.addTask({ url: line, quality, notifyOnly, note: trimmedNote, force: false });
        if (result.result === "duplicate") {
          results.push({
            url: line,
            status: "duplicate",
            label: `${result.candidate.anchorName}（${result.candidate.platformName}）`,
            detail: "已在任务列表中，已跳过",
            taskId: result.existing[0]?.id,
          });
        } else {
          results.push({
            url: line,
            status: "added",
            label: `${result.task.anchorName}（${result.task.platformName}）`,
            taskId: result.task.id,
          });
        }
      } catch (error) {
        const view = describeError(error);
        results.push({
          url: line,
          status: "error",
          label: line,
          detail: view.message || view.title,
        });
      }
      setPhase({
        step: "batch",
        total: batchLines.length,
        done: index + 1,
        running: index + 1 < batchLines.length,
        results: [...results],
      });
    }
  }

  async function submit(force: boolean) {
    if (lines.length === 0 || busy) return;
    if (lines.length > 1) {
      await submitBatch(lines);
      return;
    }
    const trimmed = lines[0];
    setPhase({ step: "resolving", force });
    try {
      const result = await api.addTask({
        url: trimmed,
        quality,
        notifyOnly,
        note: note.trim() || undefined,
        force,
      });
      if (result.result === "duplicate") {
        setPhase({ step: "duplicate", existing: result.existing, candidate: result.candidate });
      } else {
        setPhase({ step: "added", task: result.task });
      }
    } catch (error) {
      setPhase({ step: "error", error: describeError(error), force });
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (phase.step === "added" || (phase.step === "batch" && !phase.running)) {
      // 再添加一个：清空输入。
      setUrl("");
      setNote("");
      setPhase({ step: "input" });
      inputRef.current?.focus();
      return;
    }
    // 强制添加失败后点“重试”，仍按强制添加提交。
    void submit(phase.step === "error" && phase.force);
  }

  function editUrl(next: string) {
    setUrl(next);
    if (!busy && phase.step !== "input") setPhase({ step: "input" });
  }

  function handleOpenChange(next: boolean) {
    if (busy) return;
    if (!next) {
      if (phase.step === "added") {
        onShowTask(phase.task.id);
      } else if (phase.step === "batch" && !phase.running) {
        const firstAdded = phase.results.find((item) => item.status === "added")?.taskId;
        if (firstAdded !== undefined) onShowTask(firstAdded);
      }
    }
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="sm:max-w-(--dialog-width)"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>添加直播间</DialogTitle>
            <DialogDescription>
              粘贴直播间链接、主播主页或分享短链；每行一条可一次批量添加多个直播间。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`${id}-url`}>链接</Label>
              {isBatch && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  批量模式 · {lines.length} 条链接
                </span>
              )}
            </div>
            <Textarea
              id={`${id}-url`}
              ref={inputRef}
              rows={isBatch ? Math.min(6, lines.length + 1) : 2}
              value={url}
              onChange={(event) => editUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !isBatch && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void submit(phase.step === "error" && phase.force);
                }
              }}
              placeholder={"https://live.douyin.com/…\n每行一条可批量添加"}
              autoComplete="off"
              spellCheck={false}
              // 识别期间只读而非禁用，焦点留在输入框，出错后可直接修改。
              readOnly={busy}
              aria-busy={busy}
              className="min-h-14 resize-y"
            />
            {isMockBackend && phase.step === "input" && (
              <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                假数据示例：
                {mockExamples.map((example) => (
                  <Button key={example.url} type="button" variant="link" size="xs" onClick={() => editUrl(example.url)}>
                    {example.label}
                  </Button>
                ))}
              </div>
            )}
          </div>

          <RecordOptions
            quality={quality}
            onQualityChange={(value) => {
              touched.current.quality = true;
              setQuality(value);
            }}
            notifyOnly={notifyOnly}
            onNotifyOnlyChange={(value) => {
              touched.current.notifyOnly = true;
              setNotifyOnly(value);
            }}
            defaultQuality={defaultQuality}
            disabled={busy || phase.step === "duplicate"}
          />

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-note`}>备注（可选）</Label>
            <Input
              id={`${id}-note`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={isBatch ? "将应用到本次批量添加的全部直播间" : "例如：晚间固定档、主号"}
              disabled={busy || phase.step === "duplicate"}
              autoComplete="off"
            />
          </div>

          <PhaseView
            phase={phase}
            onShowTask={(taskId) => {
              onOpenChange(false);
              onShowTask(taskId);
            }}
            onOpenSettings={
              onNavigate
                ? (group) => {
                    onOpenChange(false);
                    onNavigate("settings", { settingsGroup: group });
                  }
                : undefined
            }
          />

          <DialogFooter>
            {phase.step === "duplicate" ? (
              <>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                  取消
                </Button>
                <Button type="button" autoFocus onClick={() => void submit(true)}>
                  仍然添加
                </Button>
              </>
            ) : phase.step === "added" ? (
              <>
                <Button type="submit" variant="outline">
                  <Plus aria-hidden />
                  继续添加
                </Button>
                <Button
                  type="button"
                  autoFocus
                  onClick={() => {
                    onOpenChange(false);
                    onShowTask(phase.task.id);
                  }}
                >
                  完成
                </Button>
              </>
            ) : phase.step === "batch" && !phase.running ? (
              <>
                <Button type="submit" variant="outline">
                  <Plus aria-hidden />
                  继续添加
                </Button>
                <Button
                  type="button"
                  autoFocus
                  onClick={() => {
                    const firstAdded = phase.results.find((item) => item.status === "added")?.taskId;
                    onOpenChange(false);
                    if (firstAdded !== undefined) onShowTask(firstAdded);
                  }}
                >
                  完成
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                  取消
                </Button>
                <Button type="submit" disabled={busy || lines.length === 0}>
                  {busy && <Loader2 className="animate-spin" aria-hidden />}
                  {phase.step === "batch"
                    ? `正在添加 (${phase.done}/${phase.total})…`
                    : busy
                      ? "正在识别…"
                      : phase.step === "error"
                        ? "重试"
                        : isBatch
                          ? `批量添加 ${lines.length} 个`
                          : "识别并添加"}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PhaseView({
  phase,
  onShowTask,
  onOpenSettings,
}: {
  phase: Phase;
  onShowTask: (id: TaskId) => void;
  onOpenSettings?: (group: ErrorFixTarget["group"]) => void;
}) {
  switch (phase.step) {
    case "input":
      return null;
    case "resolving":
      return (
        <Notice tone="info" title={phase.force ? "正在添加…" : "正在识别…"}>
          正在向平台查询直播间和主播信息。
        </Notice>
      );
    case "added": {
      const { task } = phase;
      return (
        <Notice tone="success" title="已添加，开始监控">
          <span className="mt-1.5 flex items-center gap-2 text-foreground">
            <AnchorAvatar task={task} />
            <span className="min-w-0">
              <span className="block truncate font-medium">{task.anchorName}</span>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <PlatformTag task={task} />
                {task.roomId} · {qualityLabels[task.quality]}
                {task.notifyOnly && " · 仅通知"}
                {task.live.state === "live" ? " · 正在直播" : task.live.state === "offline" ? " · 当前未开播" : ""}
              </span>
            </span>
          </span>
        </Notice>
      );
    }
    case "duplicate":
      return (
        <Notice tone="warning" title={`${phase.candidate.anchorName}（${phase.candidate.platformName}）已在任务列表中`}>
          <span className="mb-1 block">可以查看已有任务，或者仍然添加一个新任务。</span>
          <ul className="mt-1 flex flex-col gap-1">
            {phase.existing.map((task) => (
              <li key={task.id} className="flex items-center gap-2 text-foreground">
                <AnchorAvatar task={task} className="size-[22px] text-[11px]" />
                <span className="min-w-0 flex-1 truncate">
                  {task.anchorName}
                  <span className="text-xs text-muted-foreground">
                    {" "}
                    · {task.platformName} · {task.roomId} · {statusText(task)}
                  </span>
                </span>
                <Button type="button" variant="outline" size="xs" onClick={() => onShowTask(task.id)}>
                  查看
                </Button>
              </li>
            ))}
          </ul>
        </Notice>
      );
    case "batch": {
      const addedCount = phase.results.filter((item) => item.status === "added").length;
      const dupCount = phase.results.filter((item) => item.status === "duplicate").length;
      const errCount = phase.results.filter((item) => item.status === "error").length;
      const tone = phase.running ? "info" : errCount > 0 && addedCount === 0 ? "error" : errCount > 0 || dupCount > 0 ? "warning" : "success";
      const title = phase.running
        ? `正在批量添加 (${phase.done}/${phase.total})…`
        : `批量添加完成：成功 ${addedCount}，重复跳过 ${dupCount}，失败 ${errCount}`;
      return (
        <Notice tone={tone} title={title}>
          {phase.results.length > 0 && (
            <ul className="mt-1.5 flex max-h-40 flex-col gap-1 overflow-y-auto text-xs">
              {phase.results.map((item, index) => (
                <li key={`${index}-${item.url}`} className="flex items-start gap-1.5 text-foreground">
                  {item.status === "added" ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                  ) : item.status === "duplicate" ? (
                    <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-status-retrying" aria-hidden />
                  ) : (
                    <XCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 break-all">
                    {item.label}
                    {item.detail && <span className="text-muted-foreground"> — {item.detail}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Notice>
      );
    }
    case "error": {
      const fix = onOpenSettings ? fixActionForError(phase.error.kind) : null;
      return (
        <Notice
          tone="error"
          title={phase.error.title}
          actions={
            fix && onOpenSettings ? (
              <>
                <Button type="button" variant="outline" size="xs" onClick={() => onOpenSettings(fix.group)}>
                  {fix.label}
                </Button>
                {fix.group === "license" && (
                  <Button type="button" variant="outline" size="xs" onClick={buyLicense}>
                    购买
                    <ExternalLink aria-hidden />
                  </Button>
                )}
              </>
            ) : undefined
          }
        >
          {phase.error.advice && <span className="block">{phase.error.advice}</span>}
          {phase.error.message && <span className="mt-0.5 block text-xs">原因：{phase.error.message}</span>}
        </Notice>
      );
    }
  }
}
