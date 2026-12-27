// 直播间页的命令调用：成功和失败都用提示反馈，失败时显示后端返回的原因。

import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { toast } from "sonner";

import { api, isMockBackend, type Quality, type TaskId, type TaskSnapshot } from "@/lib/api";
import { toastRoomLimit } from "@/lib/license";
import { describeError, isRecordingActive, qualityLabels } from "@/pages/rooms/format";

function reportError(action: string, error: unknown) {
  const view = describeError(error);
  if (view.kind === "room_limit") {
    toastRoomLimit(view.message);
    return;
  }
  toast.error(`${action}失败：${view.title}`, { description: view.message || view.advice });
}

export async function setMonitoring(ids: TaskId[], enabled: boolean): Promise<boolean> {
  const action = enabled ? "开始监控" : "暂停监控";
  try {
    const result = await api.setMonitoring(ids, enabled);
    if (result.length === 0) {
      toast.info(enabled ? "所选任务均已处于监控状态" : "所选任务均已暂停监控");
    } else {
      toast.success(`已${action} ${result.length} 个任务`);
    }
    return true;
  } catch (error) {
    reportError(action, error);
    return false;
  }
}

export async function stopRecording(task: TaskSnapshot): Promise<void> {
  try {
    await api.stopRecording([task.id]);
    toast.success(`已停止录制 ${task.anchorName}`, { description: "手动停止后保持停止，直到下次开播。" });
  } catch (error) {
    reportError("停止录制", error);
  }
}

export async function stopRecordings(ids: TaskId[]): Promise<boolean> {
  try {
    const result = await api.stopRecording(ids);
    toast.success(`已请求停止 ${result.length} 个任务的录制`);
    return true;
  } catch (error) {
    reportError("停止录制", error);
    return false;
  }
}

export async function checkTasksNow(ids: TaskId[]): Promise<boolean> {
  try {
    const result = await api.checkTasksNow(ids);
    if (result.length === 0) {
      toast.info("所选任务当前无法立即检测", { description: "仅对监控中且未在录制的任务生效。" });
      return false;
    }
    toast.success(result.length === 1 ? `正在立即检测 ${result[0].anchorName}` : `正在立即检测 ${result.length} 个任务`);
    return true;
  } catch (error) {
    reportError("立即检测", error);
    return false;
  }
}

export async function batchUpdateTasks(
  ids: TaskId[],
  options: { quality?: Quality; notifyOnly?: boolean },
): Promise<boolean> {
  try {
    const result = await api.batchUpdateTasks(ids, options);
    if (result.length === 0) {
      toast.info("所选任务已是目标设置，无需修改");
      return true;
    }
    if (options.quality !== undefined) {
      toast.success(`已将 ${result.length} 个任务的画质改为${qualityLabels[options.quality]}`);
    } else if (options.notifyOnly !== undefined) {
      toast.success(
        options.notifyOnly ? `已将 ${result.length} 个任务设为仅通知` : `已为 ${result.length} 个任务恢复自动录制`,
      );
    }
    return true;
  } catch (error) {
    reportError("批量修改", error);
    return false;
  }
}

export function canCheckNow(task: TaskSnapshot): boolean {
  return task.monitoring === "enabled" && !isRecordingActive(task.record);
}

export async function startRecording(task: TaskSnapshot): Promise<void> {
  try {
    const result = await api.startRecording([task.id]);
    if (result.length === 0) {
      toast.info(`${task.anchorName} 现在无法开始录制`, { description: "请先恢复监控，或等当前录制结束。" });
      return;
    }
    toast.success(`正在检测 ${task.anchorName}`, { description: "仍在直播就会立即开始录制。" });
  } catch (error) {
    reportError("开始录制", error);
  }
}

/** 录制文件所在位置；没有文件时为保存目录。 */
export async function folderFor(task: TaskSnapshot): Promise<{ path: string; isFile: boolean }> {
  const { record } = task;
  if (record.state === "recording" || record.state === "finishing") return { path: record.filePath, isFile: true };
  if (record.state === "failed" && record.filePath) return { path: record.filePath, isFile: true };
  const settings = await api.getSettings();
  return { path: settings.live_save_path, isFile: false };
}

export async function openFolder(task: TaskSnapshot): Promise<void> {
  let target: { path: string; isFile: boolean };
  try {
    target = await folderFor(task);
  } catch (error) {
    reportError("打开文件夹", error);
    return;
  }
  if (isMockBackend) {
    toast.info("浏览器预览无法打开文件夹", { description: target.path });
    return;
  }
  try {
    // opener:default 只允许在文件管理器中定位；目录会在其上级目录中选中。
    await revealItemInDir(target.path);
  } catch (error) {
    toast.error("打开文件夹失败", { description: `${target.path}：${String(error)}` });
  }
}

export async function openInBrowser(task: TaskSnapshot): Promise<void> {
  const raw = (task.liveUrl ?? task.url).trim();
  // 后端接受不带协议的输入（如 v.douyin.com/xxx），opener 只允许 http/https。
  const url = raw.includes("://") ? raw : `https://${raw}`;
  if (isMockBackend) {
    window.open(url, "_blank", "noopener");
    return;
  }
  try {
    await openUrl(url);
  } catch (error) {
    toast.error("无法打开链接", { description: String(error) });
  }
}

/** 手动停止后保持停止、录制失败后不再自动重试：这两种情况给一个直接重新开始的入口。 */
export function canRestartRecording(task: TaskSnapshot): boolean {
  return (
    !isRecordingActive(task.record) &&
    task.monitoring !== "paused" &&
    !task.notifyOnly &&
    (task.recordHeld || task.record.state === "failed")
  );
}

export async function copyRoomLink(task: TaskSnapshot): Promise<void> {
  const url = (task.liveUrl ?? task.url).trim();
  try {
    await navigator.clipboard.writeText(url);
    toast.success("已复制直播间链接", { description: url });
  } catch (error) {
    toast.error("复制失败", { description: String(error) });
  }
}
