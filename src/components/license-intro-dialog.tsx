// 老用户升级到带授权的版本后显示一次：有什么变化、试用到哪天、怎么购买，以及试用结束后保留哪几个
// 直播间。之后可以从 设置 → 授权 再打开。关掉它不会暂停任何直播间，规则见 docs/specs/licensing.md。

import { useId, useState } from "react";
import { ExternalLink, Loader2Icon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, type TaskId, type TaskSnapshot } from "@/lib/api";
import { buyLicense, closeRoomChoice, FREE_ROOMS, useLicense } from "@/lib/license";

/** 会自动录制的直播间，添加早的在前。 */
export function autoRecordingRooms(tasks: TaskSnapshot[]): TaskSnapshot[] {
  return tasks
    .filter((task) => task.monitoring === "enabled" && !task.notifyOnly)
    .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
}

export function LicenseIntroDialog({ tasks }: { tasks: TaskSnapshot[] | null }) {
  const { status, rooms, choosing } = useLicense();
  // 试用到期时间确定后才显示；还没联网时留到联网后。
  const open = tasks !== null && status?.plan === "trial" && (choosing || rooms.intro === true);
  const close = () => {
    closeRoomChoice();
    // 只在第一次说明时要记下「看过了」。
    if (rooms.intro) void api.finishLicenseIntro(null).catch(() => undefined);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      {open && (
        <IntroContent
          first={rooms.intro === true}
          expiresAt={status.expiresAt}
          rooms={autoRecordingRooms(tasks)}
          keep={rooms.keep}
        />
      )}
    </Dialog>
  );
}

interface IntroContentProps {
  first: boolean;
  expiresAt: number | null;
  rooms: TaskSnapshot[];
  keep: TaskId[];
}

function IntroContent({ first, expiresAt, rooms, keep }: IntroContentProps) {
  const id = useId();
  const [selected, setSelected] = useState<TaskId[]>(() => {
    const saved = rooms.filter((room) => keep.includes(room.id));
    return (saved.length > 0 ? saved : rooms.slice(0, FREE_ROOMS)).map((room) => room.id);
  });
  const [saving, setSaving] = useState(false);
  // 对话框打开期间被删除或暂停的不算。
  const chosen = selected.filter((value) => rooms.some((room) => room.id === value));
  const full = chosen.length >= FREE_ROOMS;
  const day = expiresAt === null ? null : new Date(expiresAt * 1000).toLocaleDateString("zh-CN");

  const save = async () => {
    setSaving(true);
    try {
      await api.finishLicenseIntro(chosen);
      closeRoomChoice();
      toast.success("已保存");
    } catch (error) {
      toast.error("没保存上，稍后再试", { description: String(error) });
      setSaving(false);
    }
  };

  return (
    <DialogContent className="sm:max-w-(--dialog-width)" onInteractOutside={(event) => event.preventDefault()}>
      <DialogHeader>
        <DialogTitle>{first ? "录播宝有付费版了" : "试用结束后保留的直播间"}</DialogTitle>
        <DialogDescription>
          {day ? `试用到 ${day}，` : ""}期间不限数量。之后变为免费版，最多自动录制 {FREE_ROOMS} 个直播间，其他功能不变。
        </DialogDescription>
      </DialogHeader>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-(length:--text-dense) text-muted-foreground">
        <li>超出的会暂停，正在录制的录完这场再暂停；直播间、设置和录像都不会删除</li>
        <li>购买激活码后不限数量，一次付款，含一年更新</li>
      </ul>
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1.5 flex w-full items-baseline justify-between p-0 font-medium">
          <span>到期后保留哪些</span>
          <span className="text-xs font-normal text-muted-foreground tabular-nums">
            已选 {chosen.length} / {FREE_ROOMS}
          </span>
        </legend>
        <div className="max-h-56 overflow-y-auto rounded-md border">
          {rooms.map((room) => {
            const checked = chosen.includes(room.id);
            return (
              <label
                key={room.id}
                htmlFor={`${id}-${room.id}`}
                className="flex items-center gap-2.5 px-3 py-2 not-last:border-b"
              >
                <Checkbox
                  id={`${id}-${room.id}`}
                  checked={checked}
                  disabled={saving || (!checked && full)}
                  onCheckedChange={(next) =>
                    setSelected(next === true ? [...chosen, room.id] : chosen.filter((value) => value !== room.id))
                  }
                />
                <span className="min-w-0 flex-1 truncate">{room.anchorName}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{room.platformName}</span>
              </label>
            );
          })}
        </div>
        <p className="m-0 text-xs text-muted-foreground">没选满时，优先保留正在录制的，其次是添加早的。之后随时可以换。</p>
      </fieldset>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={buyLicense}>
          购买
          <ExternalLink aria-hidden />
        </Button>
        <Button type="button" disabled={saving} onClick={() => void save()}>
          {saving && <Loader2Icon className="animate-spin" aria-hidden />}
          保存
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
