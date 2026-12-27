// 授权状态和数量限制的模块级 store：设置页、任务状态、详情面板和提示共用一份。

import { useSyncExternalStore } from "react";
import { toast } from "sonner";

import { api, BUY_URL, REPO_URL, type LicenseStatus, type RoomLimitState } from "@/lib/api";

interface LicenseStore {
  /** null 表示还没读到。 */
  status: LicenseStatus | null;
  rooms: RoomLimitState;
  /** 从授权页打开了「试用结束后保留的直播间」。 */
  choosing: boolean;
}

/** 免费版最多自动录制几个，与 Rust 的 FREE_ROOMS 一致。 */
export const FREE_ROOMS = 3;

let store: LicenseStore = {
  status: null,
  rooms: { paused: [], pending: [], keep: [], intro: null },
  choosing: false,
};
const listeners = new Set<() => void>();
let started = false;

function patch(next: Partial<LicenseStore>) {
  store = { ...store, ...next };
  for (const listener of listeners) listener();
}

/** 首次使用时订阅一次，之后一直保持。先注册监听再取快照，期间收到的事件更新，不被快照覆盖。 */
function start() {
  if (started) return;
  started = true;
  let sawStatus = false;
  let sawRooms = false;
  const status = api.onLicenseChanged((next) => {
    sawStatus = true;
    patch({ status: next });
  });
  const rooms = api.onRoomLimitChanged((next) => {
    sawRooms = true;
    patch({ rooms: next });
  });
  void Promise.allSettled([status, rooms]).then(() => {
    api.getLicenseStatus().then(
      (next) => !sawStatus && patch({ status: next }),
      () => undefined,
    );
    api.getRoomLimit().then(
      (next) => !sawRooms && patch({ rooms: next }),
      () => undefined,
    );
  });
}

function subscribe(listener: () => void) {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLicense(): LicenseStore {
  return useSyncExternalStore(subscribe, () => store);
}

/** 命令返回的新状态直接写入，不等事件。 */
export function setLicenseStatus(status: LicenseStatus) {
  patch({ status });
}

export function openRoomChoice() {
  patch({ choosing: true });
}

export function closeRoomChoice() {
  patch({ choosing: false });
}

/** 提示里的「输入激活码」要跳到设置，提示不在组件里，由 App 登记跳转。 */
let openLicense: () => void = () => undefined;

export function registerOpenLicense(open: () => void) {
  openLicense = open;
}

function openLink(url: string) {
  api.openUrl(url).catch((error: unknown) => {
    toast.error("无法打开链接", { description: String(error) });
  });
}

/** 购买和续费是同一个页面。 */
export function buyLicense() {
  openLink(BUY_URL);
}

/** 旧版只有 GitHub 会一直留着。 */
export function openOldVersions() {
  openLink(`${REPO_URL}/releases`);
}

/** 超出自动录制数量的提示，带「输入激活码」和「购买」。 */
export function toastRoomLimit(message: string) {
  toast.error("超出自动录制数量", {
    description: message,
    duration: 10_000,
    action: { label: "输入激活码", onClick: () => openLicense() },
    cancel: { label: "购买", onClick: buyLicense },
  });
}
