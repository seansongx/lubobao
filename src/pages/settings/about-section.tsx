// 关于：应用名、版本号、检查更新、许可证、仓库链接、问题反馈和第三方声明。

import { useEffect, useId, useRef, useState } from "react";
import { Download, ExternalLink, FolderOpen, Loader2Icon, RefreshCw, Upload } from "lucide-react";
import { toast } from "sonner";

import { checkForUpdates, installReadyUpdate, openUpdateDialog, updateBusy, useUpdateFlow } from "@/components/update-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { announceSettingsChanged, api, FEEDBACK_URL, REPO_URL, WEBSITE_URL, type BackupPayload } from "@/lib/api";
import { FeedbackForm } from "@/pages/settings/feedback-form";
import { FieldRow, SettingsCard, SwitchField } from "@/pages/settings/fields";
import { Markdown } from "@/pages/settings/markdown";
import type { SettingsController } from "@/pages/settings/use-settings";

import notices from "../../../THIRD_PARTY_NOTICES.md?raw";

const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;

/** ctx 为 null 时设置还没读到，「自动检查更新」开关暂不可用。 */
export function AboutSection({ ctx }: { ctx: SettingsController | null }) {
  const flow = useUpdateFlow();
  const busy = updateBusy(flow);
  const [version, setVersion] = useState<string | null>(null);
  const [includeCookies, setIncludeCookies] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cookieCheckId = useId();
  useEffect(() => {
    let active = true;
    api.getAppVersion().then(
      (value) => active && setVersion(value),
      () => active && setVersion("未知"),
    );
    return () => {
      active = false;
    };
  }, []);

  const revealLog = () => {
    api.revealLogFile().catch((error: unknown) => {
      toast.error("无法打开日志位置", { description: String(error) });
    });
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const payload = await api.exportBackup(includeCookies);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const date = new Date().toISOString().slice(0, 10);
      const link = document.createElement("a");
      link.href = url;
      link.download = `lubobao-backup-${date}.json`;
      link.click();
      URL.revokeObjectURL(url);
      toast.success(`已导出配置和 ${payload.tasks.length} 个直播间`, {
        description: includeCookies ? "包含平台 Cookie，请妥善保管备份文件" : "已自动脱敏，不包含平台 Cookie",
      });
    } catch (error) {
      toast.error("导出备份失败", { description: String((error as { message?: unknown })?.message ?? error) });
    } finally {
      setExporting(false);
    }
  };

  const handleImportFile = async (file: File) => {
    if (importing) return;
    setImporting(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BackupPayload;
      if (!parsed || typeof parsed !== "object" || (!parsed.settings && !Array.isArray(parsed.tasks))) {
        throw new Error("备份文件格式不正确");
      }
      const result = await api.importBackup(parsed, true, true);
      if (result.settingsUpdated > 0) announceSettingsChanged();
      const summary = [
        result.settingsUpdated > 0 && `恢复 ${result.settingsUpdated} 项设置`,
        result.tasksAdded > 0 && `新增 ${result.tasksAdded} 个直播间`,
        result.tasksLimited > 0 && `其中 ${result.tasksLimited} 个超出数量，改为仅通知`,
        result.tasksSkipped > 0 && `跳过 ${result.tasksSkipped} 个重复项`,
        result.tasksFailed.length > 0 && `${result.tasksFailed.length} 个解析失败`,
      ]
        .filter(Boolean)
        .join("，");
      if (result.tasksFailed.length > 0) {
        toast.warning(summary || "导入完成（部分失败）", {
          description: result.tasksFailed.slice(0, 3).join("\n"),
        });
      } else {
        toast.success(summary || "导入完成，无需更改");
      }
    } catch (error) {
      toast.error("导入备份失败", { description: String((error as { message?: unknown })?.message ?? error) });
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <>
      <SettingsCard title="关于录播宝">
        <FieldRow label="应用">
          <span>录播宝 LuBoBao</span>
        </FieldRow>
        <FieldRow label="版本" description="新版本从 xiaofany.com 下载，安装前校验签名">
          <span className="tabular-nums">{version ?? "读取中…"}</span>
          {flow.step === "ready" ? (
            <Button type="button" size="sm" onClick={() => void installReadyUpdate()}>
              安装 v{flow.update.version}
            </Button>
          ) : flow.step === "downloading" ? (
            <Button type="button" variant="outline" size="sm" onClick={openUpdateDialog}>
              <Loader2Icon className="animate-spin" aria-hidden />
              查看下载进度
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void checkForUpdates({ manual: true })}>
              {flow.step === "checking" ? <Loader2Icon className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
              {flow.step === "checking" ? "正在检查…" : "检查更新"}
            </Button>
          )}
        </FieldRow>
        <SwitchField
          label="自动检查更新"
          description="启动后和之后每天检查一次，有新版本时提示，不会自动安装。检查更新时会发送一个随机设备标识，用于分批推送"
          checked={ctx?.settings.auto_check_update ?? true}
          disabled={!ctx}
          error={ctx?.errors.auto_check_update}
          onChange={(value) => void ctx?.save({ auto_check_update: value })}
        />
        <FieldRow label="官网">
          <Button type="button" variant="link" onClick={() => void api.openUrl(WEBSITE_URL)}>
            lubobao.xiaofany.com
            <ExternalLink aria-hidden />
          </Button>
        </FieldRow>
        <FieldRow label="许可证" description="可自由使用、修改和分发，分发时须以同一许可证提供源代码">
          <Button type="button" variant="link" onClick={() => void api.openUrl(LICENSE_URL)}>
            GPLv3
            <ExternalLink aria-hidden />
          </Button>
        </FieldRow>
        <FieldRow label="源代码">
          <Button type="button" variant="link" onClick={() => void api.openUrl(REPO_URL)}>
            github.com/seansongx/lubobao
            <ExternalLink aria-hidden />
          </Button>
        </FieldRow>
      </SettingsCard>
      <SettingsCard title="数据备份与迁移" description="导出或导入应用设置与直播间列表，方便换机迁移。">
        <FieldRow
          label="导出备份"
          description="保存为 JSON 文件；默认不包含平台 Cookie 以防凭据泄露"
          footer={
            <div className="flex items-center gap-2 pt-1">
              <Checkbox
                id={cookieCheckId}
                checked={includeCookies}
                onCheckedChange={(value) => setIncludeCookies(value === true)}
              />
              <Label htmlFor={cookieCheckId} className="text-xs font-normal text-muted-foreground">
                包含平台 Cookie（含敏感登录凭据）
              </Label>
            </div>
          }
        >
          <Button type="button" variant="outline" size="sm" disabled={exporting} onClick={() => void handleExport()}>
            {exporting ? <Loader2Icon className="animate-spin" aria-hidden /> : <Download aria-hidden />}
            {exporting ? "正在导出…" : "导出 JSON"}
          </Button>
        </FieldRow>
        <FieldRow label="导入备份" description="恢复设置项并逐条解析导入不重复的直播间（未含 Cookie 时保留现有凭据）">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleImportFile(file);
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
          >
            {importing ? <Loader2Icon className="animate-spin" aria-hidden /> : <Upload aria-hidden />}
            {importing ? "正在导入…" : "选择文件导入"}
          </Button>
        </FieldRow>
      </SettingsCard>
      <SettingsCard title="问题反馈">
        <FeedbackForm />
        <FieldRow label="GitHub 反馈" description="给开发者用，需要 GitHub 账号，内容公开">
          <Button type="button" variant="outline" size="sm" onClick={() => void api.openUrl(FEEDBACK_URL)}>
            打开 GitHub
            <ExternalLink aria-hidden />
          </Button>
        </FieldRow>
        <FieldRow label="应用日志" description="在 GitHub 反馈时附上 lubobao.log，便于排查；日志里可能有直播间链接，上传前可自行检查">
          <Button type="button" variant="outline" size="sm" onClick={revealLog}>
            <FolderOpen aria-hidden />
            打开日志位置
          </Button>
        </FieldRow>
      </SettingsCard>
      <SettingsCard title="第三方声明">
        <div className="px-4 py-3">
          <Markdown source={notices} />
        </div>
      </SettingsCard>
    </>
  );
}
