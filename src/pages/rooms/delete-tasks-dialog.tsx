import { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";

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
import { api, type TaskId, type TaskSnapshot } from "@/lib/api";
import { describeError, isRecordingActive, type ErrorView } from "@/pages/rooms/format";
import { Notice } from "@/pages/rooms/notice";

interface DeleteTasksDialogProps {
  /** 待删除的任务。关闭后父组件保留上一份列表，关闭动画期间标题不变。 */
  tasks: TaskSnapshot[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: (ids: TaskId[]) => void;
}

export function DeleteTasksDialog({ tasks, open, onOpenChange, onDeleted }: DeleteTasksDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<ErrorView | null>(null);
  const list = tasks;
  const recordingList = list.filter((task) => isRecordingActive(task.record));
  const deletableList = list.filter((task) => !isRecordingActive(task.record));
  const names = list.slice(0, 5).map((task) => task.anchorName).join("、");
  const more = list.length > 5 ? ` 等 ${list.length} 个任务` : "";
  const recordingNames = recordingList.slice(0, 3).map((task) => task.anchorName).join("、");
  const recordingMore = recordingList.length > 3 ? ` 等 ${recordingList.length} 个` : "";

  async function confirm() {
    if (deletableList.length === 0) return;
    setDeleting(true);
    setError(null);
    try {
      const removed = await api.deleteTasks(deletableList.map((task) => task.id));
      onDeleted(removed);
      toast.success(`已删除 ${removed.length} 个任务`);
      onOpenChange(false);
    } catch (reason) {
      // 后端拒绝时整批不删除，保持对话框打开并显示原因。
      setError(describeError(reason));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <AlertDialog open={open && list.length > 0} onOpenChange={(next) => !deleting && onOpenChange(next)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除 {list.length === 1 ? list[0].anchorName : `${list.length} 个任务`}？</AlertDialogTitle>
          <AlertDialogDescription>
            {list.length > 1 && <span className="block">{names}{more}。</span>}
            删除后不再监控{list.length > 1 ? "这些" : "这个"}直播间，已录制的文件不会删除。
          </AlertDialogDescription>
        </AlertDialogHeader>
        {recordingList.length > 0 && (
          <Notice
            tone="warning"
            title={deletableList.length === 0 ? "正在录制，暂时无法删除" : `${recordingList.length} 个任务正在录制，将跳过`}
          >
            {recordingNames}
            {recordingMore} 正在录制中，请先停止录制后再删除。
          </Notice>
        )}
        {error && (
          <Notice tone="error" title={`无法删除：${error.title}`}>
            {error.message}
          </Notice>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
          <Button variant="destructive" onClick={() => void confirm()} disabled={deleting || deletableList.length === 0}>
            {deleting ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
            {recordingList.length > 0 && deletableList.length > 0 ? `仅删除其余 ${deletableList.length} 个` : "删除"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
