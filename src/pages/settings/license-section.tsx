// 授权：当前状态、激活、购买和解绑本机。规则见 docs/specs/licensing.md，联网和验证都在 Rust。

import { useEffect, useId, useState, type FormEvent } from "react";
import { ExternalLink, Loader2Icon, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type FreeReason, type LicenseStatus } from "@/lib/api";
import { buyLicense, openOldVersions, setLicenseStatus, useLicense } from "@/lib/license";
import { FieldRow, SettingsCard } from "@/pages/settings/fields";

const planLabels: Record<LicenseStatus["plan"], string> = {
  notConfigured: "未启用",
  licensed: "已激活",
  trial: "试用中",
  free: "免费版",
};

const freeReasons: Record<FreeReason, string> = {
  undetermined: "还没有连上授权服务器，联网后可以试用 14 天",
  noLicense: "试用已结束",
  expired: "超过 30 天没有联网核对授权，联网后恢复",
  clockChanged: "系统时间有变动，联网核对后恢复",
  unknownKey: "当前版本认不出这份授权，更新录播宝后恢复",
  updatesExpired: "这个版本在更新有效期之后发布，续费或装回旧版后恢复",
};

/** 服务端和本机的错误码；没列出的显示原来的说明。 */
const errorText: Record<string, string> = {
  invalid_code: "激活码不对，检查后重新输入",
  wrong_product: "这是其他软件的激活码",
  device_limit: "这个激活码的设备数已满，先在其他设备上解绑",
  license_revoked: "这个激活码已作废",
  device_unbound: "本机已经解绑，需要重新激活",
  invalid_license: "本机的授权无效，需要重新激活",
  trial_expired: "试用已结束",
  product_not_found: "授权服务暂时不可用，稍后再试",
  rate_limited: "操作太频繁，稍后再试",
  licensing_unavailable: "授权服务暂时不可用，稍后再试",
  unavailable: "连不上授权服务器，检查网络后重试",
};

function describe(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return (code && errorText[code]) || message || String(error);
}

/** 更新有效期剩这么久（秒）时开始显示「续费」。 */
const RENEW_AHEAD = 30 * 86_400;

function formatDay(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString("zh-CN");
}

function planDescription(status: LicenseStatus): string | undefined {
  switch (status.plan) {
    case "notConfigured":
      return "这个版本不需要激活，不限制数量";
    case "licensed":
      return "至少每 30 天联网一次，否则暂时变为免费版";
    case "trial":
      return status.expiresAt === null ? undefined : `试用到 ${formatDay(status.expiresAt)}，之后变为免费版`;
    case "free":
      return status.freeReason ? freeReasons[status.freeReason] : undefined;
  }
}

interface LicenseSectionProps {
  /** 自动录制的直播间超过免费版数量时才有。 */
  onChooseRooms?: () => void;
}

export function LicenseSection({ onChooseRooms }: LicenseSectionProps) {
  const { status, rooms } = useLicense();
  if (!status) return <p className="m-0 px-1 text-muted-foreground">正在读取授权…</p>;
  const activated = status.codeTail !== null;
  const renewable = status.updatesUntil !== null && status.updatesUntil - Date.now() / 1000 < RENEW_AHEAD;
  return (
    <>
      <SettingsCard title="授权">
        <FieldRow label="状态" description={planDescription(status)}>
          <Badge variant={status.plan === "licensed" ? "default" : "secondary"}>{planLabels[status.plan]}</Badge>
          {status.plan !== "notConfigured" && <RefreshButton />}
        </FieldRow>
        <FieldRow label="自动录制的直播间" description="「仅通知」和已暂停的不占数量">
          <span className="tabular-nums">{status.roomLimit === null ? "不限" : `最多 ${status.roomLimit} 个`}</span>
        </FieldRow>
        {status.plan === "trial" && onChooseRooms && (
          <FieldRow
            label="试用结束后保留的直播间"
            description={rooms.keep.length > 0 ? `已选 ${rooms.keep.length} 个` : "没选时，优先保留正在录制的，其次是添加早的"}
          >
            <Button type="button" variant="outline" size="sm" onClick={onChooseRooms}>
              选择
            </Button>
          </FieldRow>
        )}
        {activated && (
          <>
            <FieldRow label="更新有效期" description="到期后，有效期内发布的版本可以一直用">
              <span className="tabular-nums">
                {status.updatesUntil === null ? "不限" : `到 ${formatDay(status.updatesUntil)}`}
              </span>
              {status.freeReason === "updatesExpired" && (
                <Button type="button" variant="outline" size="sm" onClick={openOldVersions}>
                  下载旧版
                  <ExternalLink aria-hidden />
                </Button>
              )}
              {renewable && (
                <Button type="button" variant="outline" size="sm" onClick={buyLicense}>
                  续费
                  <ExternalLink aria-hidden />
                </Button>
              )}
            </FieldRow>
            <FieldRow label="激活码">
              <span className="tabular-nums select-text">尾号 {status.codeTail}</span>
            </FieldRow>
            {status.maxDevices !== null && (
              <FieldRow label="设备数">
                <span className="tabular-nums">
                  {status.devices === null ? `最多 ${status.maxDevices} 台` : `${status.devices} / ${status.maxDevices} 台`}
                </span>
              </FieldRow>
            )}
            <FieldRow label="解绑本机" description="空出一个设备数，激活码可以用在其他设备上">
              <UnbindButton />
            </FieldRow>
          </>
        )}
      </SettingsCard>
      {status.plan !== "notConfigured" && !activated && <ActivateCard />}
    </>
  );
}

function RefreshButton() {
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    try {
      setLicenseStatus(await api.refreshLicense());
      toast.success("授权已刷新");
    } catch (error) {
      toast.error("刷新失败", { description: describe(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>
      {busy ? <Loader2Icon className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
      刷新
    </Button>
  );
}

function UnbindButton() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const unbind = async () => {
    setBusy(true);
    try {
      setLicenseStatus(await api.deactivateLicense());
      toast.success("已解绑本机");
      setOpen(false);
    } catch (error) {
      toast.error("解绑失败", { description: describe(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          解绑本机
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>解绑本机？</AlertDialogTitle>
          <AlertDialogDescription>
            解绑后变为免费版，最多自动录制 3 个直播间，超出的会暂停；正在录制的录完这场再暂停。试用还没到期的，继续试用。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(event) => {
              // 等服务端确认后再关闭。
              event.preventDefault();
              void unbind();
            }}
          >
            {busy && <Loader2Icon className="animate-spin" aria-hidden />}
            解绑
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ActivateCard() {
  const id = useId();
  const [code, setCode] = useState("");
  /** null 表示用户没改过，显示系统里的设备名。 */
  const [name, setName] = useState<string | null>(null);
  const [systemName, setSystemName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let active = true;
    api.getDeviceName().then(
      (value) => active && setSystemName(value),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!code.trim()) {
      setError("输入激活码");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const status = await api.activateLicense(code.trim(), (name ?? systemName).trim());
      toast.success("激活成功");
      setLicenseStatus(status);
    } catch (reason) {
      setError(describe(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsCard title="激活" description="一次付款，含一年更新，不限自动录制的数量">
      <form onSubmit={(event) => void submit(event)} className="contents">
        <FieldRow label="激活码" htmlFor={`${id}-code`} error={error} errorId={`${id}-error`}>
          <Input
            id={`${id}-code`}
            className="w-72"
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
              setError(undefined);
            }}
            readOnly={busy}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
          />
        </FieldRow>
        <FieldRow label="设备名" description="激活时上传，用来在「我的授权」里认出这台设备" htmlFor={`${id}-name`}>
          <Input
            id={`${id}-name`}
            className="w-72"
            value={name ?? systemName}
            onChange={(event) => setName(event.target.value)}
            readOnly={busy}
            maxLength={50}
            autoComplete="off"
            spellCheck={false}
          />
        </FieldRow>
        <div className="flex justify-end gap-2 px-3 py-2.5">
          <Button type="button" variant="outline" size="sm" onClick={buyLicense}>
            购买
            <ExternalLink aria-hidden />
          </Button>
          <Button type="submit" size="sm" disabled={busy}>
            {busy && <Loader2Icon className="animate-spin" aria-hidden />}
            激活
          </Button>
        </div>
      </form>
    </SettingsCard>
  );
}
