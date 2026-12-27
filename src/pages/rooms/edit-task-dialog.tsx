import { useId, useState, type FormEvent } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";

import type { Navigate } from "@/components/navigation";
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
import { api, type Quality, type TaskSnapshot, type UpdateTaskInput } from "@/lib/api";
import { buyLicense } from "@/lib/license";
import { describeError, isRecordingActive, type ErrorView } from "@/pages/rooms/format";
import { Notice } from "@/pages/rooms/notice";
import { RecordOptions } from "@/pages/rooms/task-form-fields";

interface EditTaskDialogProps {
  /** 最新的任务快照。父组件每次打开时换 key，草稿按打开时的快照初始化。 */
  task: TaskSnapshot;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate?: Navigate;
}

type Problem = { kind: "error"; error: ErrorView } | { kind: "duplicate"; existing: TaskSnapshot[] };

export function EditTaskDialog({ task, open, onOpenChange, onNavigate }: EditTaskDialogProps) {
  const id = useId();
  const [url, setUrl] = useState(() => task.url);
  const [quality, setQuality] = useState<Quality>(() => task.quality);
  const [notifyOnly, setNotifyOnly] = useState(() => task.notifyOnly);
  const [note, setNote] = useState(() => task.note);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  const current = task;

  const urlLocked = isRecordingActive(current.record);
  const changes: UpdateTaskInput = { id: current.id };
  if (!urlLocked && url.trim() !== current.url) changes.url = url.trim();
  if (quality !== current.quality) changes.quality = quality;
  if (notifyOnly !== current.notifyOnly) changes.notifyOnly = notifyOnly;
  if (note !== current.note) changes.note = note;
  const dirty = Object.keys(changes).length > 1;
  const recordingOptionChanged = urlLocked && (quality !== current.quality || notifyOnly !== current.notifyOnly);

  async function save(force: boolean) {
    if (!dirty || saving) return;
    if (changes.url !== undefined && !changes.url) {
      setProblem({ kind: "error", error: { title: "链接不能为空", advice: "", message: "" } });
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      const result = await api.updateTask({ ...changes, force: force || undefined });
      if (result.result === "duplicate") {
        setProblem({ kind: "duplicate", existing: result.existing });
      } else {
        toast.success(`已保存 ${result.task.anchorName}`);
        onOpenChange(false);
      }
    } catch (error) {
      setProblem({ kind: "error", error: describeError(error) });
    } finally {
      setSaving(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void save(false);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-(--dialog-width)">
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>编辑 {current.anchorName}</DialogTitle>
            <DialogDescription>
              {current.platformName} · {current.roomId}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-url`}>链接</Label>
            <Input
              id={`${id}-url`}
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
                setProblem(null);
              }}
              spellCheck={false}
              autoComplete="off"
              readOnly={saving || urlLocked}
            />
            {urlLocked && (
              <p className="m-0 text-xs text-muted-foreground">正在录制，链接暂不可修改；停止录制后再修改。</p>
            )}
          </div>

          <RecordOptions
            quality={quality}
            onQualityChange={setQuality}
            notifyOnly={notifyOnly}
            onNotifyOnlyChange={setNotifyOnly}
            disabled={saving}
          />
          {recordingOptionChanged && (
            <p className="m-0 -mt-2 text-xs text-muted-foreground">
              当前正在录制，画质和仅通知修改不会中断当前录制，将在下次开播时生效。
            </p>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-note`}>备注</Label>
            <Textarea
              id={`${id}-note`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="只在录播宝内显示"
              readOnly={saving}
            />
          </div>

          {problem?.kind === "error" && (
            <Notice
              tone="error"
              title={problem.error.title}
              actions={
                problem.error.kind === "room_limit" && onNavigate ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        onOpenChange(false);
                        onNavigate("settings", { settingsGroup: "license" });
                      }}
                    >
                      输入激活码
                    </Button>
                    <Button type="button" variant="outline" size="xs" onClick={buyLicense}>
                      购买
                      <ExternalLink aria-hidden />
                    </Button>
                  </>
                ) : undefined
              }
            >
              {problem.error.advice && <span className="block">{problem.error.advice}</span>}
              {problem.error.message && <span className="mt-0.5 block text-xs">原因：{problem.error.message}</span>}
            </Notice>
          )}
          {problem?.kind === "duplicate" && (
            <Notice tone="warning" title="新链接与已有任务重复">
              {problem.existing.map((item) => `${item.anchorName}（${item.platformName} · ${item.roomId}）`).join("、")}
            </Notice>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              取消
            </Button>
            {problem?.kind === "duplicate" ? (
              <Button type="button" autoFocus onClick={() => void save(true)} disabled={saving}>
                仍然保存
              </Button>
            ) : (
              <Button type="submit" disabled={!dirty || saving}>
                {saving && <Loader2 className="animate-spin" aria-hidden />}
                保存
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
