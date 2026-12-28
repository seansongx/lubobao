// 浏览器假数据（npm run dev，不在 Tauri 里时使用），方便调界面。
// 应用内更新：window.__lubobaoMock.setUpdate("none" | "mandatory" | "manual" | "network" | "fallback" | "signature" | "install")
// 切换检查和安装的结果。
// 桌面外壳：控制台调用 window.__lubobaoMock.requestQuit() 模拟托盘「退出」，requestClose()
// 模拟关闭主窗口（按 close_window_action），requestPauseAll() 模拟托盘「全部暂停监控」。
// 显示状态的推导复刻 src-tauri/src/tasks/model.rs 的 derive_display，只用于假数据。
//
// 数据
//   任务：抖音和快手，覆盖七种显示状态（含两个录制中、一个仅通知）。
//   动态：三天的历史记录，覆盖全部类型（含 warning），id 按时间递增，与 before 分页一致。
//   录像库：按平台 / 主播分目录的录像树，含分段、空目录和 800 个分段的大目录。
//
// 地址参数
//   ?ffmpeg=checking | notInstalled | waiting | downloading | verifying | ready | updating | outdated | failed | fatal
//       缺省时模拟一次下载：下载中 → 校验 → 可用。
//   ?library=missing   录像根目录不存在；把设置 live_save_path 改成其他路径也视为不存在。
//   ?tasks=slow        任务列表延迟 1.5 秒返回（演示加载中）。
//   ?saveDelay=1500    设置保存延迟（毫秒，默认 150），用来复现连续修改的先后顺序。
//   ?tasks=fail        前两次读取任务列表失败（状态栏和直播间各一次，演示失败和重试）。
//   ?tasks=healthy     没有失败、重试和提醒，也不含真实频道名；生成产品截图用（docs/brand/xiaofany/capture.mjs）。
//   ?tasks=empty       没有直播间（演示空状态）；示例动态照旧生成，都显示为已删除的任务。
//
// 添加任务的演示链接（见 resolveMock）
//   live.douyin.com/{数字或抖音号}      识别成功；同一主播或同一链接判为重复
//   v.douyin.com/CeiU5cbX              主页短链，与 live.douyin.com/745964462470 是同一主播
//   v.douyin.com/{其他}                识别为列表中第一个主播（演示重复）
//   www.douyin.com/user/{sec_uid}      主页链接
//   live.kuaishou.com/u/{id}           快手直播间
//   live.bilibili.com/{房间号}          B站直播间
//   www.huya.com/{房间号或字母标识}       虎牙直播间（字母标识演示为房间号 660000）
//   www.douyu.com/{房间号}，topic/…?rid={房间号}  斗鱼直播间
//   www.xiaohongshu.com/livestream/{房间号}  小红书直播间；xhslink.com/… 演示为房间号 570000000000000001，主页链接返回 invalid_url
//   www.yy.com/{频道号}[/{子频道号}]   YY 直播间
//   cc.163.com/{CC号}，ds.163.com/glive/?ccid={CC号}  网易CC直播间
//   weibo.com/l/wblive/p/show/{live_id}  微博直播间；主页 weibo.com/u/{uid} 返回 auth_required（需要登录 Cookie）
//   live.acfun.cn/live/{用户 id}       AcFun 直播间
//   www.huajiao.com/user/{主播ID}       花椒主播；/l/{直播ID} 演示为主播 243575475，README 示例 /l/345096174 返回 invalid_url（直播已结束）
//   www.inke.cn/liveroom/index.html?uid={主播 uid}[&id={直播 id}]  映客直播间（按 uid 识别）
//   fanxing.kugou.com/{房间号}，…?roomId={房间号}  酷狗直播间
//   v.6.cn/{房间号}                    六间房直播间
//   live.baidu.com/…live.html?room_id={房间号}  百度直播间
//   www.zhihu.com/theater/{直播间号}   知乎直播间
//   fm.missevan.com/live/{房间号}       猫耳FM 直播间（音频）
//   www.tiktok.com/@{用户名}[/live]     TikTok 直播间；vt.tiktok.com/… 分享短链演示为 @nbcnews
//   www.twitch.tv/{频道名}             Twitch 频道
//   www.youtube.com/@{名称}/live，watch?v={视频 id}，youtu.be/{视频 id}  YouTube 频道或直播视频；路径含 bot 返回 auth_required
//   play.sooplive.com/{主播ID}[/{场次号}]    SOOP（原 AfreecaTV）主播；路径含 login 返回 auth_required（成人或年龄限制需要 Cookie）
//   chzzk.naver.com/live/{频道ID}       CHZZK 频道（32 位十六进制 ID）；路径含 login 返回 auth_required（成人直播需要 Cookie）
//   twitcasting.tv/{用户名}[/movie/{直播号}]  TwitCasting 用户；路径含 login 返回 auth_required（密码或成员限定直播需要 Cookie）
//   www.showroom-live.com/r/{房间名}，/room/profile?room_id={房间号}  ShowRoom 直播间
//   17.live/{语言}/live/{房间号}        17Live 直播间（数字房间号）
//   路径含 login / timeout / busy / parse  分别返回 auth_required / network / rate_limited / parse
//   其他域名                            unsupported_platform；无法解析的文本为 invalid_url
//   分享文字（如「【xx的直播】 https://v.douyin.com/abc/ 复制此链接…」）先取出其中的链接；没有链接为 invalid_input
//
// 事件推送
//   录制中的任务每秒增长大小；等待开播的任务每隔一段时间模拟一次检测；重试中的任务按 nextRetryAt 重试；
//   调度每 180 秒一轮，推送 scheduler-status。手动停止录制后 recordHeld 为 true，下播或重新启用监控后恢复。
//
// 控制台 window.__lubobaoMock
//   setFfmpeg("failed")、simulateDownload()           FFmpeg 状态
//   setLibraryMissing(true)                          录像根目录是否存在
//   pushActivity("warning")                          推送一条新动态
//   goLive(id)、endLive(id)                          模拟开播（自动录制）与下播
//   setStopSupported(false)                          停止录制返回 not_implemented
//   setEvents(false)                                 暂停进度和检测的模拟推送
//   backend                                          假后端对象

import type { UnlistenFn } from "@tauri-apps/api/event";

import type {
  ActivityEntry,
  ActivityKind,
  ActivityPage,
  AddTaskInput,
  Backend,
  CommandError,
  DisplayStatus,
  FfmpegStatus,
  LibraryEntry,
  LibraryError,
  LibraryListing,
  DiskSpace,
  UsageSnapshot,
  LicenseStatus,
  LiveState,
  Monitoring,
  PauseAllPrompt,
  Platform,
  QuitState,
  RecordState,
  ResolvedRoom,
  RoomLimitState,
  SchedulerStatus,
  Settings,
  TaskId,
  TaskMutation,
  TaskSnapshot,
  UpdateError,
  UpdateInfo,
  UpdateProgress,
} from "@/lib/api";

type MockUpdateMode = "available" | "mandatory" | "manual" | "none" | "network" | "fallback" | "signature" | "install";

const TOTAL_BYTES = 39_636_992;

const ffmpegPresets: Record<string, FfmpegStatus> = {
  checking: { state: "checking" },
  notInstalled: { state: "notInstalled" },
  waiting: { state: "waiting" },
  downloading: {
    state: "downloading",
    downloaded: Math.round(TOTAL_BYTES * 0.42),
    total: TOTAL_BYTES,
    source: "registry.npmmirror.com",
  },
  verifying: { state: "verifying" },
  ready: {
    state: "ready",
    path: "C:\\Users\\me\\AppData\\Local\\com.lubobao.app\\components\\ffmpeg\\9.0.2\\ffmpeg.exe",
    ffmpegVersion: "9.0.2",
    packageVersion: "9.0.2",
    outdated: false,
    installError: null,
  },
  updating: {
    state: "ready",
    path: "C:\\Users\\me\\AppData\\Local\\com.lubobao.app\\components\\ffmpeg\\9.0.1\\ffmpeg.exe",
    ffmpegVersion: "9.0.1",
    packageVersion: "9.0.1",
    outdated: true,
    installError: null,
  },
  outdated: {
    state: "ready",
    path: "C:\\Users\\me\\AppData\\Local\\com.lubobao.app\\components\\ffmpeg\\9.0.1\\ffmpeg.exe",
    ffmpegVersion: "9.0.1",
    packageVersion: "9.0.1",
    outdated: true,
    installError: "两个下载源都无法连接",
  },
  failed: { state: "failed", reason: "两个下载源都无法连接，请检查网络后重试", retryable: true },
  fatal: { state: "failed", reason: "当前系统架构没有可用的 FFmpeg 包", retryable: false },
};

const retryableKinds = new Set(["network", "rate_limited", "parse", "preparing"]);

function deriveDisplay(
  monitoring: Monitoring,
  live: LiveState,
  record: RecordState,
  notifyOnly: boolean,
): DisplayStatus {
  if (record.state === "recording" || record.state === "finishing") return "recording";
  if (monitoring === "paused") return "paused";
  if (record.state === "failed") return "needsAction";
  switch (live.state) {
    case "checkFailed":
      return retryableKinds.has(live.kind) ? "retrying" : "needsAction";
    case "checking":
      return "checking";
    case "live":
      return notifyOnly ? "notify" : "checking";
    default:
      return "waiting";
  }
}

function displayReason(status: DisplayStatus, live: LiveState, record: RecordState): string | null {
  if (status !== "needsAction" && status !== "retrying") return null;
  if (record.state === "failed") return record.reason;
  if (live.state === "checkFailed") return live.message;
  return null;
}

type MockSeed = Pick<TaskSnapshot, "anchorName" | "roomId" | "monitoring" | "live" | "record"> &
  Partial<Pick<TaskSnapshot, "notifyOnly" | "quality" | "note" | "platform" | "anchorId" | "url" | "liveUrl" | "recordHeld">>;

const HELD_REASON = "已手动停止录制，下次开播时自动录制";

/** 与 Rust 的 EndCause 一致。 */
type MockEndCause = "manual" | "paused" | "shutdown" | "streamEnded" | "networkError" | "stopped";
const endCauseLabel: Record<MockEndCause, string> = {
  manual: "手动停止",
  paused: "暂停监控",
  shutdown: "应用退出",
  streamEnded: "直播结束或断流",
  networkError: "网络错误",
  stopped: "已停止",
};

const mockPlatforms: Record<Platform, { name: string; roomUrl: (roomId: string) => string }> = {
  douyin: { name: "抖音", roomUrl: (roomId) => `https://live.douyin.com/${roomId}` },
  kuaishou: { name: "快手直播", roomUrl: (roomId) => `https://live.kuaishou.com/u/${roomId}` },
  bilibili: { name: "哔哩哔哩", roomUrl: (roomId) => `https://live.bilibili.com/${roomId}` },
  huya: { name: "虎牙直播", roomUrl: (roomId) => `https://www.huya.com/${roomId}` },
  douyu: { name: "斗鱼直播", roomUrl: (roomId) => `https://www.douyu.com/${roomId}` },
  xiaohongshu: { name: "小红书", roomUrl: (roomId) => `https://www.xiaohongshu.com/livestream/${roomId}` },
  yy: { name: "YY直播", roomUrl: (roomId) => `https://www.yy.com/${roomId}/${roomId}` },
  netease: { name: "网易CC直播", roomUrl: (roomId) => `https://cc.163.com/${roomId}/` },
  weibo: { name: "微博直播", roomUrl: (roomId) => `https://weibo.com/l/wblive/p/show/${roomId}` },
  acfun: { name: "Acfun", roomUrl: (roomId) => `https://live.acfun.cn/live/${roomId}` },
  huajiao: { name: "花椒直播", roomUrl: (roomId) => `https://www.huajiao.com/user/${roomId}` },
  inke: { name: "映客直播", roomUrl: (roomId) => `https://www.inke.cn/liveroom/index.html?uid=${roomId}` },
  kugou: { name: "酷狗直播", roomUrl: (roomId) => `https://fanxing.kugou.com/${roomId}` },
  "6room": { name: "六间房直播", roomUrl: (roomId) => `https://v.6.cn/${roomId}` },
  baidu: { name: "百度直播", roomUrl: (roomId) => `https://live.baidu.com/m/media/pclive/pchome/live.html?room_id=${roomId}` },
  zhihu: { name: "知乎直播", roomUrl: (roomId) => `https://www.zhihu.com/theater/${roomId}` },
  maoerfm: { name: "猫耳FM直播", roomUrl: (roomId) => `https://fm.missevan.com/live/${roomId}` },
  tiktok: { name: "TikTok", roomUrl: (roomId) => `https://www.tiktok.com/@${roomId}/live` },
  twitch: { name: "Twitch", roomUrl: (roomId) => `https://www.twitch.tv/${roomId}` },
  youtube: {
    name: "YouTube",
    roomUrl: (roomId) =>
      roomId.startsWith("@") ? `https://www.youtube.com/${roomId}/live` : `https://www.youtube.com/watch?v=${roomId}`,
  },
  sooplive: { name: "SOOP", roomUrl: (roomId) => `https://play.sooplive.com/${roomId}` },
  chzzk: { name: "CHZZK", roomUrl: (roomId) => `https://chzzk.naver.com/live/${roomId}` },
  twitcasting: { name: "TwitCasting", roomUrl: (roomId) => `https://twitcasting.tv/${roomId}` },
  showroom: { name: "ShowRoom", roomUrl: (roomId) => /^[0-9]+$/.test(roomId) ? `https://www.showroom-live.com/room/profile?room_id=${roomId}` : `https://www.showroom-live.com/r/${roomId}` },
  "17live": { name: "17Live", roomUrl: (roomId) => `https://17.live/en/live/${roomId}` },
};

function snapshot(id: TaskId, seed: MockSeed, createdAt: number): TaskSnapshot {
  const notifyOnly = seed.notifyOnly ?? false;
  const recordHeld = seed.recordHeld ?? false;
  const display = deriveDisplay(seed.monitoring, seed.live, seed.record, notifyOnly || recordHeld);
  const platform = seed.platform ?? "douyin";
  const roomUrl = mockPlatforms[platform].roomUrl(seed.roomId);
  return {
    id,
    url: seed.url ?? roomUrl,
    platform,
    platformName: mockPlatforms[platform].name,
    roomId: seed.roomId,
    anchorId:
      seed.anchorId ??
      (platform === "douyin" ? `MS4wLjABAAAA-mock-${id}` : String((platform === "douyu" ? 10_000_000 : 100_000_000) + id)),
    anchorName: seed.anchorName,
    liveUrl: seed.liveUrl === undefined ? roomUrl : seed.liveUrl,
    quality: seed.quality ?? "OD",
    notifyOnly,
    note: seed.note ?? "",
    createdAt,
    monitoring: seed.monitoring,
    live: seed.live,
    record: seed.record,
    recordHeld,
    display,
    displayReason:
      display === "notify" && recordHeld && !notifyOnly ? HELD_REASON : displayReason(display, seed.live, seed.record),
  };
}

/** ?tasks=healthy 里去掉的平台：示例主播用的是真实频道名，不能出现在产品截图里。 */
const realNamePlatforms = new Set<Platform>([
  "baidu", "zhihu", "maoerfm", "tiktok", "twitch", "youtube", "sooplive", "chzzk", "twitcasting", "showroom", "17live",
]);

/** 去掉失败、重试和手动停止：失败的录制改为正在录制，检测失败的改为等待开播。 */
function healthySeeds(seeds: MockSeed[], now: number): MockSeed[] {
  const minute = 60_000;
  const offline: LiveState = { state: "offline", checkedAt: now - 2 * minute };
  return seeds
    .filter((seed) => !(seed.platform && realNamePlatforms.has(seed.platform)) && seed.anchorName !== "私密直播间")
    .map((seed) => {
      if (seed.record.state === "failed") {
        return {
          ...seed,
          live: { state: "live", checkedAt: now - 30_000, title: "新图首通" },
          record: {
            state: "recording",
            filePath: `D:\\Records\\抖音\\${seed.anchorName}\\${seed.anchorName}_2026-11-22_21-15-08_000.ts`,
            startedAt: now - 22 * minute,
            bytesWritten: 858_000_000,
            bitrateKbps: 5200,
          },
        };
      }
      if (seed.live.state === "checkFailed" || seed.recordHeld) return { ...seed, live: offline, recordHeld: false };
      return seed;
    });
}

function seedTasks(now: number, healthy = false): TaskSnapshot[] {
  const minute = 60_000;
  const seeds: MockSeed[] = [
    {
      anchorName: "一只小羊驼",
      roomId: "7381920045",
      monitoring: "enabled",
      live: { state: "live", checkedAt: now - 20_000, title: "晚间闲聊" },
      record: {
        state: "recording",
        filePath: "D:\\Records\\抖音\\一只小羊驼\\一只小羊驼_2026-11-22_20-14-03_000.ts",
        startedAt: now - 83 * minute,
        bytesWritten: 3_661_000_000,
        bitrateKbps: 6200,
      },
    },
    {
      anchorName: "山野徒步",
      roomId: "21993840",
      monitoring: "enabled",
      quality: "HD",
      live: { state: "checking", since: now - 1_000 },
      record: { state: "idle" },
    },
    {
      anchorName: "峡谷练习生",
      roomId: "canyon_trainee",
      platform: "kuaishou",
      monitoring: "enabled",
      live: { state: "live", checkedAt: now - 40_000, title: null },
      record: {
        state: "recording",
        filePath: "D:\\Records\\快手直播\\峡谷练习生\\峡谷练习生_2026-11-22_21-02-10_000.ts",
        startedAt: now - 26 * minute,
        bytesWritten: 1_634_000_000,
        bitrateKbps: 8400,
      },
    },
    {
      anchorName: "乡村厨房",
      roomId: "3xcountrykitchen",
      platform: "kuaishou",
      monitoring: "enabled",
      quality: "HD",
      live: { state: "offline", checkedAt: now - 3 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "星海电台",
      roomId: "21452505",
      platform: "bilibili",
      monitoring: "enabled",
      live: { state: "live", checkedAt: now - 50_000, title: "深夜歌回" },
      record: {
        state: "recording",
        filePath: "D:\\Records\\哔哩哔哩\\星海电台\\星海电台_2026-11-22_22-30-41_000.ts",
        startedAt: now - 12 * minute,
        bytesWritten: 412_000_000,
        bitrateKbps: 4600,
      },
    },
    {
      anchorName: "像素工坊",
      roomId: "7734200",
      platform: "bilibili",
      monitoring: "enabled",
      quality: "UHD",
      live: { state: "offline", checkedAt: now - 4 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "绝地老炮",
      roomId: "520520",
      platform: "douyu",
      monitoring: "enabled",
      live: { state: "live", checkedAt: now - 30_000, title: "四排上分" },
      record: {
        state: "recording",
        filePath: "D:\\Records\\斗鱼直播\\绝地老炮\\绝地老炮_2026-11-22_20-40-12_000.ts",
        startedAt: now - 47 * minute,
        bytesWritten: 1_052_000_000,
        bitrateKbps: 3100,
      },
    },
    {
      anchorName: "赛事回放站",
      roomId: "288016",
      platform: "douyu",
      monitoring: "enabled",
      quality: "UHD",
      live: { state: "offline", checkedAt: now - 4 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "山野手作",
      roomId: "570555131224313846",
      anchorId: "5f0000000000000000000001",
      platform: "xiaohongshu",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 3 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "晚风舞蹈",
      roomId: "22490906",
      platform: "yy",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 3 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "足球联赛官方",
      roomId: "367592480",
      platform: "netease",
      monitoring: "enabled",
      quality: "HD",
      live: { state: "offline", checkedAt: now - 3 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "纺织时装周",
      roomId: "1022:2321325368700659433556",
      anchorId: "5509110125",
      platform: "weibo",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 3 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "绘画小站",
      roomId: "179922",
      anchorId: "179922",
      platform: "acfun",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "夜听电台",
      roomId: "243575475",
      anchorId: "243575475",
      platform: "huajiao",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "晚风小酒馆",
      roomId: "22954469",
      anchorId: "22954469",
      platform: "inke",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "晚风唱片行",
      roomId: "50428671",
      anchorId: "1533092999",
      platform: "kugou",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "夜聊电台",
      roomId: "58018",
      anchorId: "58282317",
      platform: "6room",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "面部提升祝东升",
      roomId: "11690716886",
      platform: "baidu",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "中国新闻网",
      roomId: "55785",
      platform: "zhihu",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "李晚星_全能主播",
      roomId: "869138407",
      anchorId: "34312404",
      platform: "maoerfm",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "nbcnews",
      roomId: "nbcnews",
      anchorId: "6652774777768427525",
      platform: "tiktok",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "shroud",
      roomId: "shroud",
      anchorId: "37402112",
      platform: "twitch",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "Lofi Girl",
      roomId: "@lofigirl",
      anchorId: "UCSJ4gkVC6NrvII8umztf0Ow",
      platform: "youtube",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "조새TV",
      roomId: "superbsw123",
      anchorId: "9205794",
      platform: "sooplive",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "울프",
      roomId: "0b33823ac81de48d5b78a38cdbc0ab94",
      anchorId: "0b33823ac81de48d5b78a38cdbc0ab94",
      platform: "chzzk",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "ツイキャス公式",
      roomId: "twitcasting_jp",
      anchorId: "twitcasting_jp",
      platform: "twitcasting",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "Award超ガチ一ノ瀬結衣",
      roomId: "yuo0503",
      anchorId: "520315",
      platform: "showroom",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "沐辰Apo",
      roomId: "321847",
      anchorId: "3d006202-8c67-4524-6007-7fef16a0f9d8",
      platform: "17live",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "甜品研究所",
      roomId: "7210334511",
      monitoring: "enabled",
      live: { state: "offline", checkedAt: now - 2 * minute },
      record: { state: "idle" },
    },
    {
      anchorName: "老王说车",
      roomId: "992817",
      platform: "huya",
      monitoring: "enabled",
      live: {
        state: "checkFailed",
        kind: "network",
        message: "连接超时，30 秒后重试",
        failedAt: now - 12_000,
        nextRetryAt: now + 18_000,
        attempt: 2,
      },
      record: { state: "idle" },
    },
    {
      anchorName: "夜跑日记",
      roomId: "6620418",
      monitoring: "enabled",
      live: { state: "live", checkedAt: now - 2 * minute, title: "江边十公里" },
      record: { state: "idle" },
      recordHeld: true,
    },
    {
      anchorName: "晚八点读书会",
      roomId: "883021",
      monitoring: "enabled",
      notifyOnly: true,
      quality: "UHD",
      live: { state: "live", checkedAt: now - 30_000, title: "共读《活着》" },
      record: { state: "idle" },
    },
    {
      anchorName: "阿星游戏",
      roomId: "5521",
      monitoring: "enabled",
      live: { state: "live", checkedAt: now - minute, title: null },
      record: {
        state: "failed",
        reason: "磁盘空间不足：D:\\Records 剩余 1.2 GB，低于阈值 2 GB",
        filePath: null,
        failedAt: now - minute,
      },
    },
    {
      anchorName: "私密直播间",
      roomId: "44021",
      monitoring: "enabled",
      live: {
        state: "checkFailed",
        kind: "auth_required",
        message: "该直播间需要登录后观看，请在设置中填写 Cookie",
        failedAt: now - 3 * minute,
        nextRetryAt: null,
        attempt: 1,
      },
      record: { state: "idle" },
    },
    {
      anchorName: "街头篮球",
      roomId: "110293",
      platform: "huya",
      monitoring: "paused",
      live: { state: "unknown" },
      record: { state: "idle" },
      note: "周末再开",
    },
  ];
  const shown = healthy ? healthySeeds(seeds, now) : seeds;
  return shown.map((seed, index) => snapshot(index + 1, seed, now - (shown.length - index) * 86_400_000));
}

const defaultSettings: Settings = {
  live_save_path: "C:\\Users\\me\\Videos\\录播宝",
  loop_time_seconds: 180,
  platform_max_concurrent_requests: 3,
  max_concurrent_recordings: 0,
  video_format: "TS",
  record_quality: "OD",
  segmented_recording_enabled: true,
  video_segment_time: 1800,
  recording_space_threshold: 2.0,
  default_live_source: "FLV",
  force_https_recording: true,
  flv_use_direct_download: false,
  convert_to_mp4: true,
  delete_original: false,
  generate_time_subtitle_file: false,
  only_notify_no_record: false,
  filename_includes_title: false,
  remove_emojis: true,
  folder_name_platform: true,
  folder_name_author: true,
  folder_name_time: false,
  folder_name_title: false,
  enable_proxy: true,
  proxy_address: "",
  default_platform_with_proxy:
    "tiktok, twitch, youtube, sooplive, chzzk, twitcasting, showroom, 17live",
  execute_custom_script: false,
  custom_script_command: "",
  platform_cookies: {},
  system_notification_enabled: true,
  stream_start_notification_enabled: true,
  stream_end_notification_enabled: false,
  close_window_action: "ask",
  start_minimized_to_tray: false,
  custom_ffmpeg_path: "",
  auto_check_update: true,
};

/** 与 src-tauri/src/tasks/settings.rs 的 ENUM_SETTINGS 一致。 */
const enumSettings: Partial<Record<keyof Settings, readonly string[]>> = {
  record_quality: ["OD", "UHD", "HD", "SD", "LD"],
  video_format: ["TS", "MP4", "FLV", "MKV", "MOV", "NUT", "WAV", "MP3", "WMA", "M4A", "AAC"],
  default_live_source: ["FLV", "HLS"],
  close_window_action: ["ask", "tray", "quit"],
};

/** 复刻 settings.rs 的 validate：类型一致、数值为正、整数项必须为整数、枚举项取合法值。 */
function validateSetting(key: string, value: unknown): string | null {
  if (!(key in defaultSettings)) return `未知的设置项：${key}`;
  const fallback = defaultSettings[key as keyof Settings];
  const shown = JSON.stringify(value);
  if (typeof fallback === "number") {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      return `设置项 ${key} 的值无效：${shown}`;
    }
    if (Number.isInteger(fallback) && key !== "recording_space_threshold" && !Number.isInteger(value)) {
      return `设置项 ${key} 需要正整数：${shown}`;
    }
  } else if (typeof fallback === "object") {
    const valid =
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.values(value).every((item) => typeof item === "string");
    if (!valid) return `设置项 ${key} 的值无效：${shown}`;
  } else if (typeof value !== typeof fallback) {
    return `设置项 ${key} 的值无效：${shown}`;
  }
  const allowed = enumSettings[key as keyof Settings];
  if (allowed && !allowed.includes(value as string)) {
    return `设置项 ${key} 只能是 ${allowed.join("、")} 之一：${shown}`;
  }
  return null;
}

// ---- 录像库 ----

/** 目录：子项名称 → 子目录或文件。文件为 [字节数, 距今分钟数]。 */
interface MockDir {
  [name: string]: MockDir | MockFile;
}
type MockFile = [number, number];

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function segments(prefix: string, count: number, ageMinutes: number, bytes: number): MockDir {
  const dir: MockDir = {};
  for (let i = 0; i < count; i++) {
    dir[`${prefix}_${String(i).padStart(3, "0")}.ts`] = [bytes, ageMinutes - i * 30];
  }
  return dir;
}

function mockLibraryTree(): MockDir {
  return {
    抖音: {
      一只小羊驼: {
        // 正在录制的一次，最后一段仍在写入。
        ...segments("一只小羊驼_2026-11-22_20-14-03", 3, 83, 1.3 * GB),
        ...segments("一只小羊驼_2026-11-21_20-01-47", 5, 1_500, 1.4 * GB),
        "一只小羊驼_2026-11-20_19-58-12.mp4": [5.62 * GB, 2_900],
      },
      甜品研究所: {
        "甜品研究所_2026-11-19_14-00-05_000.ts": [820 * MB, 4_600],
        "甜品研究所_2026-11-18_14-02-44_000.ts": [1.1 * GB, 6_100],
      },
      晚八点读书会: {},
      // 大目录：800 个分段，用来检查虚拟滚动。
      长时间主播: {
        ...segments("长时间主播_2026-11-10_08-00-00", 500, 20_000, 1.2 * GB),
        ...segments("长时间主播_2026-11-01_08-00-00", 300, 40_000, 1.2 * GB),
      },
      阿星游戏: {
        "阿星游戏_2026-11-22_21-01-30_000.ts": [312 * MB, 22],
      },
    },
    快手: {
      夜听电台: {
        "夜听电台 第 12 期_2026-11-21_23-40-00_000.ts": [2.2 * GB, 1_300],
        "夜听电台 第 12 期_2026-11-21_23-40-00_001.ts": [640 * MB, 1_270],
      },
    },
    斗鱼直播: {
      绝地老炮: {
        ...segments("绝地老炮_2026-11-22_20-40-12", 2, 47, 760 * MB),
      },
    },
    空目录: {},
    "手动转存 (旧).mp4": [3.4 * GB, 20_000],
  };
}

function isMockDir(node: MockDir | MockFile): node is MockDir {
  return !Array.isArray(node);
}

function splitSegment(name: string): [string, number | null] {
  const match = /^(.+)_(\d{3,})(\.[^.]+)$/.exec(name);
  return match ? [match[1] + match[3], Number(match[2])] : [name, null];
}

/** 与 src-tauri/src/library 的排序一致：目录按名称；文件按同次录制分组，组按最新时间倒序，组内按序号。 */
function sortEntries(entries: LibraryEntry[]): LibraryEntry[] {
  const dirs = entries
    .filter((entry) => entry.kind === "dir")
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  const files = entries.filter((entry) => entry.kind === "file");
  const latest = new Map<string, number>();
  for (const file of files) {
    const key = file.group ?? file.name;
    latest.set(key, Math.max(latest.get(key) ?? -Infinity, file.modifiedAt ?? -Infinity));
  }
  const groupOf = (entry: LibraryEntry) => entry.group ?? entry.name;
  files.sort(
    (a, b) =>
      (latest.get(groupOf(b)) ?? 0) - (latest.get(groupOf(a)) ?? 0) ||
      groupOf(b).localeCompare(groupOf(a)) ||
      (a.segment ?? 0) - (b.segment ?? 0) ||
      a.name.localeCompare(b.name),
  );
  return [...dirs, ...files];
}

function walkMock(dir: MockDir): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  for (const node of Object.values(dir)) {
    if (isMockDir(node)) {
      const child = walkMock(node);
      bytes += child.bytes;
      files += child.files;
    } else {
      bytes += node[0];
      files += 1;
    }
  }
  return { bytes, files };
}

// ---- 动态历史 ----

interface ActivitySeed {
  task: TaskSnapshot | null;
  kind: ActivityKind;
  message: string;
  detail?: Record<string, unknown>;
}

/** 三天的历史动态，按时间从旧到新返回。条数超过一页（50），方便检查分页。 */
function seedActivity(tasks: TaskSnapshot[], now: number, healthy = false): { at: number; seed: ActivitySeed }[] {
  const byName = (name: string) => tasks.find((task) => task.anchorName === name) ?? null;
  const minute = 60_000;
  const result: { at: number; seed: ActivitySeed }[] = [];
  const push = (minutesAgo: number, seed: ActivitySeed) =>
    result.push({ at: now - minutesAgo * minute, seed });

  for (const task of tasks) push(4_400 - task.id * 3, { task, kind: "user_action", message: "添加任务" });
  // 已删除的任务：动态保留，taskId 为空。
  push(4_300, { task: null, kind: "user_action", message: "删除任务" });

  // 前两天：每个录制任务每天开播、录制、重试、下播各一轮。
  for (const day of [2, 1]) {
    const base = day * 1_440;
    for (const [offset, name] of [
      [120, "一只小羊驼"],
      [260, "甜品研究所"],
      [300, "阿星游戏"],
      [330, "山野徒步"],
    ] as const) {
      const task = byName(name);
      const start = base + offset;
      const filePath = `C:\\Users\\me\\Videos\\录播宝\\抖音\\${name}\\${name}_000.ts`;
      push(start, { task, kind: "live_start", message: "检测到开播", detail: { title: "今晚见" } });
      push(start - 1, { task, kind: "record_start", message: "开始录制", detail: { filePath, quality: "OD" } });
      for (const retry of [0, 1]) {
        push(start - 20 - retry * 15, {
          task,
          kind: "failure",
          message: "检测失败：连接超时",
          detail: { kind: "network" },
        });
      }
      push(start - 110, { task, kind: "live_end", message: "已下播" });
      push(start - 111, {
        task,
        kind: "record_end",
        message: "录制结束：直播结束或断流，共 4 个分段",
        detail: { filePath, segments: 4, endCause: "streamEnded", durationMs: 110 * minute },
      });
      const mp4 = filePath.replace(/\.ts$/, ".mp4");
      push(start - 112, { task, kind: "convert", message: "开始转为 MP4", detail: { filePath, targetPath: mp4 } });
      push(start - 113, {
        task,
        kind: "convert",
        message: "已转为 MP4",
        detail: { filePath: mp4, sourcePath: filePath, durationSecs: 110 * 60, originalDeleted: false },
      });
    }
    push(base + 30, { task: byName("街头篮球"), kind: "user_action", message: "暂停监控" });
    push(base + 5, { task: byName("晚八点读书会"), kind: "live_start", message: "检测到开播" });
  }

  // 今天。
  push(200, {
    task: byName("晚八点读书会"),
    kind: "live_start",
    message: "检测到开播",
    detail: { title: "共读《活着》" },
  });
  push(84, { task: byName("一只小羊驼"), kind: "live_start", message: "检测到开播", detail: { title: "晚间闲聊" } });
  push(83, {
    task: byName("一只小羊驼"),
    kind: "record_start",
    message: "开始录制",
    detail: { filePath: "C:\\Users\\me\\Videos\\录播宝\\抖音\\一只小羊驼\\一只小羊驼_2026-11-22_20-14-03_000.ts", quality: "OD" },
  });
  push(40, {
    task: byName("私密直播间"),
    kind: "failure",
    message: "检测失败：该直播间需要登录后观看，请在设置中填写 Cookie",
    detail: { kind: "auth_required" },
  });
  push(22, { task: byName("阿星游戏"), kind: "record_start", message: "开始录制", detail: { quality: "OD" } });
  push(1, {
    task: byName("阿星游戏"),
    kind: "failure",
    message: "录制失败：磁盘空间不足：D:\\Records 剩余 1.2 GB，低于阈值 2 GB",
    detail: { filePath: null },
  });
  push(15, {
    task: byName("峡谷练习生"),
    kind: "warning",
    message: "代理是 SOCKS，录制不支持，本次直连录制",
    detail: { proxy: "socks5://127.0.0.1:1080" },
  });
  push(0.2, {
    task: byName("老王说车"),
    kind: "failure",
    message: "检测失败：连接超时，30 秒后重试",
    detail: { kind: "network" },
  });

  if (healthy) {
    push(23, { task: byName("阿星游戏"), kind: "live_start", message: "检测到开播", detail: { title: "新图首通" } });
    for (const [minutes, name, title] of [
      [47, "绝地老炮", "四排上分"],
      [26, "峡谷练习生", null],
      [12, "星海电台", "深夜歌回"],
    ] as const) {
      const task = byName(name);
      push(minutes + 1, { task, kind: "live_start", message: "检测到开播", detail: title ? { title } : {} });
      push(minutes, { task, kind: "record_start", message: "开始录制", detail: { quality: "OD" } });
    }
  }

  return result
    .filter(({ seed }) => !healthy || (seed.kind !== "failure" && seed.kind !== "warning"))
    .sort((a, b) => a.at - b.at);
}

type Handler<T> = (payload: T) => void;

class Channel<T> {
  private handlers = new Set<Handler<T>>();

  subscribe(handler: Handler<T>): Promise<UnlistenFn> {
    this.handlers.add(handler);
    return Promise.resolve(() => {
      this.handlers.delete(handler);
    });
  }

  emit(payload: T) {
    for (const handler of this.handlers) handler(payload);
  }
}

function reject(kind: CommandError["kind"], message: string): Promise<never> {
  const error: CommandError = { kind, message };
  return Promise.reject(error);
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeUrl(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** 短链 CeiU5cbX 与 745964462470 是同一主播（对应真实验证用的链接）。 */
const DEMO_ROOM = "745964462470";
const DEMO_ANCHOR = `MS4wLjABAAAA-mock-anchor-${DEMO_ROOM}`;

const URL_CHARS = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/;

/** 去掉链接末尾的句末标点；链接自己带的右括号保留。 */
function trimLinkEnd(link: string): string {
  let end = link;
  for (;;) {
    const last = end.at(-1);
    const count = (c: string) => end.split(c).length - 1;
    const strip =
      last !== undefined &&
      (".,;:!?'\"".includes(last) ||
        (last === ")" && count("(") < count(")")) ||
        (last === "]" && count("[") < count("]")));
    if (!strip) return end;
    end = end.slice(0, -1);
  }
}

/** 与 platforms::extract_link 一致：取分享文字里第一个 http(s):// 链接，没有协议时取第一个像「域名/路径」的片段；找不到返回 null。 */
export function extractLink(input: string): string | null {
  const text = input.trim();
  for (const match of text.matchAll(/([A-Za-z0-9+.-]*?)(https?):\/\//gi)) {
    const prefix = match[1];
    const start = prefix.includes("+") && prefix.endsWith("+") ? match.index : match.index + prefix.length;
    let end = match.index + match[0].length;
    while (end < text.length && URL_CHARS.test(text[end])) end += 1;
    const link = trimLinkEnd(text.slice(start, end));
    if (link.length > match[0].length - (start - match.index)) return link;
  }
  // 在空白、控制字符和非 ASCII 字符（中文、全角标点）处断开。
  for (const raw of text.split(/[^\x21-\x7e]/)) {
    const token = trimLinkEnd(raw);
    const host = token.split(/[/?#]/)[0];
    if (
      token &&
      [...token].every((c) => URL_CHARS.test(c)) &&
      host.includes(".") &&
      !host.startsWith(".") &&
      !host.endsWith(".") &&
      /[A-Za-z]/.test(host)
    ) {
      return token;
    }
  }
  return null;
}

/** 模拟 platforms::resolve：认抖音、快手和B站、虎牙、斗鱼、小红书、YY、网易CC、微博、AcFun、花椒、映客、酷狗、六间房、百度、知乎、猫耳FM、TikTok、Twitch、YouTube、SOOP、CHZZK、TwitCasting、ShowRoom、17Live，按链接内容返回各类错误。 */
function resolveMock(input: string, tasks: TaskSnapshot[]): ResolvedRoom | CommandError {
  if (!input.trim()) return { kind: "invalid_input", message: "请输入直播间链接" };
  const url = extractLink(input);
  if (!url) return { kind: "invalid_input", message: "没有在输入中找到链接，请粘贴直播间链接或包含链接的分享文字" };
  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
  } catch {
    return { kind: "invalid_url", message: `无法识别的链接：${url}` };
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  if (!host.includes(".")) return { kind: "invalid_url", message: `无法识别的链接：${url}` };
  const platform: Platform | null = host.endsWith("douyin.com")
    ? "douyin"
    : host.endsWith("kuaishou.com")
      ? "kuaishou"
      : host === "live.bilibili.com"
        ? "bilibili"
      : host === "huya.com" || host.endsWith(".huya.com")
        ? "huya"
        : host.endsWith("douyu.com")
          ? "douyu"
          : host === "xiaohongshu.com" || host === "www.xiaohongshu.com" || host === "xhslink.com"
            ? "xiaohongshu"
            : host === "yy.com" || host === "www.yy.com"
              ? "yy"
              : host.endsWith("cc.163.com") || host === "ds.163.com"
                ? "netease"
                : host === "weibo.com" || host === "www.weibo.com"
                  ? "weibo"
                  : host === "live.acfun.cn"
                    ? "acfun"
                    : host === "huajiao.com" || host.endsWith(".huajiao.com")
                      ? "huajiao"
                      : host === "inke.cn" || host.endsWith(".inke.cn")
                        ? "inke"
                        : host.endsWith(".kugou.com")
                          ? "kugou"
                          : host === "v.6.cn" || host === "m.v.6.cn"
                            ? "6room"
                            : host === "live.baidu.com"
                              ? "baidu"
                              : host === "zhihu.com" || host === "www.zhihu.com"
                                ? "zhihu"
                                : host === "fm.missevan.com"
                                  ? "maoerfm"
                                  : host === "tiktok.com" || host.endsWith(".tiktok.com")
                                    ? "tiktok"
                                    : host === "twitch.tv" || host.endsWith(".twitch.tv")
                                      ? "twitch"
                                      : host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be"
                                        ? "youtube"
                                        : host === "sooplive.com" || host.endsWith(".sooplive.com") || host === "sooplive.co.kr" || host.endsWith(".sooplive.co.kr")
                                          ? "sooplive"
                                          : host === "chzzk.naver.com" || host === "m.chzzk.naver.com"
                                            ? "chzzk"
                                            : host === "twitcasting.tv" || host.endsWith(".twitcasting.tv")
                                              ? "twitcasting"
                                              : host === "showroom-live.com" || host.endsWith(".showroom-live.com")
                                                ? "showroom"
                                                : host === "17.live" || host === "www.17.live"
                                                  ? "17live"
                                                  : null;
  if (!platform) return { kind: "unsupported_platform", message: `暂不支持 ${host} 的直播间` };
  if (platform === "youtube" && /bot/i.test(path)) {
    return { kind: "auth_required", message: "YouTube 要求登录确认不是机器人（代理节点的 IP 被 YouTube 风控）：请在设置里填写登录后的 YouTube Cookie，或换一个代理节点" };
  }
  if (/login/i.test(path)) return { kind: "auth_required", message: "该直播间需要登录后观看，请填写 Cookie" };
  if (/timeout|network/i.test(path)) return { kind: "network", message: `连接 ${host} 超时` };
  if (/busy/i.test(path)) return { kind: "rate_limited", message: "当前服务繁忙（10011），请稍后再试" };
  if (/parse/i.test(path)) return { kind: "parse", message: "直播间页面缺少 roomStore 数据" };

  const base = { url, platform, platformName: mockPlatforms[platform].name, isLive: false, title: null };
  const known = (roomId: string) => tasks.find((task) => task.platform === platform && task.roomId === roomId);

  if (platform === "huya") {
    const match = /^\/([\w-]+)\/?$/.exec(path);
    if (!match) return { kind: "invalid_url", message: `不是可识别的虎牙直播链接: ${url}` };
    const roomId = /^\d+$/.test(match[1]) ? match[1] : "660000";
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? `huya-${roomId}`,
      anchorName: task?.anchorName ?? `虎牙主播 ${roomId}`,
      liveUrl: mockPlatforms.huya.roomUrl(roomId),
    };
  }
  if (platform === "kuaishou") {
    const match = /^\/u\/([\w.-]+)\/?$/.exec(path);
    if (!match) return { kind: "invalid_url", message: `无法从链接中找到快手直播间：${url}` };
    const roomId = match[1];
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? `ks-${roomId}`,
      anchorName: task?.anchorName ?? `快手主播 ${roomId}`,
      liveUrl: mockPlatforms.kuaishou.roomUrl(roomId),
    };
  }
  if (platform === "bilibili") {
    const match = /^\/(?:h5\/|blanc\/)?0*([1-9]\d*)\/?$/.exec(path);
    if (!match) return { kind: "invalid_url", message: `不是可识别的 B站直播间链接: ${url}` };
    const roomId = match[1];
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? `uid-${roomId}`,
      anchorName: task?.anchorName ?? `B站主播 ${roomId}`,
      liveUrl: mockPlatforms.bilibili.roomUrl(roomId),
    };
  }
  if (platform === "douyu") {
    const match = /^\/(\d+)\/?$/.exec(path);
    const roomId = match?.[1] ?? parsed.searchParams.get("rid");
    if (!roomId || !/^\d+$/.test(roomId)) return { kind: "invalid_url", message: `无法从链接中找到斗鱼房间号：${url}` };
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? `dy-${roomId}`,
      anchorName: task?.anchorName ?? `斗鱼主播 ${roomId}`,
      liveUrl: mockPlatforms.douyu.roomUrl(roomId),
    };
  }
  if (platform === "xiaohongshu") {
    if (/^\/user\/profile\//.test(path)) {
      return { kind: "invalid_url", message: "小红书主页链接无法判断是否开播，请在直播间里复制直播间链接或分享链接（每场直播的链接不同）" };
    }
    const match = /^\/livestream\/(?:[^/]+\/)*(\d+)\/?$/.exec(path);
    const roomId = host === "xhslink.com" && path.length > 1 ? "570000000000000001" : match?.[1];
    if (!roomId) return { kind: "invalid_url", message: `不是可识别的小红书直播链接: ${url}` };
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? "5f0000000000000000000002",
      anchorName: task?.anchorName ?? `小红书主播 ${roomId.slice(-4)}`,
      liveUrl: mockPlatforms.xiaohongshu.roomUrl(roomId),
    };
  }
  if (platform === "yy") {
    const match = /^\/(\d+)(?:\/(\d+))?\/?$/.exec(path);
    if (!match) return { kind: "invalid_url", message: `不是可识别的 YY 直播链接: ${url}` };
    const roomId = match[1];
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? `yy-${roomId}`,
      anchorName: task?.anchorName ?? `YY 主播 ${roomId}`,
      liveUrl: `https://www.yy.com/${roomId}${match[2] ? `/${match[2]}` : ""}`,
    };
  }
  if (platform === "netease") {
    const match = /^\/(?:cc\/)?(\d+)\/?$/.exec(path);
    const roomId = match?.[1] ?? parsed.searchParams.get("ccid");
    if (!roomId || !/^\d+$/.test(roomId)) return { kind: "invalid_url", message: `不是可识别的网易CC直播链接: ${url}` };
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? `cc-${roomId}`,
      anchorName: task?.anchorName ?? `网易CC主播 ${roomId}`,
      liveUrl: mockPlatforms.netease.roomUrl(roomId),
    };
  }
  if (platform === "weibo") {
    if (/^\/u\/\d+\/?$/.test(path)) {
      return { kind: "auth_required", message: "微博主页链接需要登录：请在设置里填写微博 Cookie，或改用直播间链接" };
    }
    const match = /^\/l\/wblive\/p\/show\/(\d+(?::|%3A)\d+)\/?$/i.exec(path);
    if (!match) return { kind: "invalid_url", message: `不是可识别的微博直播链接: ${url}` };
    const roomId = match[1].replace(/%3A/i, ":");
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? `weibo-${roomId.slice(-6)}`,
      anchorName: task?.anchorName ?? `微博主播 ${roomId.slice(-4)}`,
      liveUrl: mockPlatforms.weibo.roomUrl(roomId),
    };
  }
  if (platform === "acfun") {
    const match = /^\/live\/(\d+)\/?$/.exec(path);
    if (!match) return { kind: "invalid_url", message: `不是可识别的 AcFun 直播链接: ${url}` };
    const roomId = match[1];
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? roomId,
      anchorName: task?.anchorName ?? `AcFun 主播 ${roomId}`,
      liveUrl: mockPlatforms.acfun.roomUrl(roomId),
    };
  }
  if (platform === "huajiao") {
    const userMatch = /^\/user\/(\d+)\/?$/.exec(path);
    const liveMatch = /^\/l\/(\d+)\/?$/.exec(path);
    if (liveMatch?.[1] === "345096174") {
      return {
        kind: "invalid_url",
        message: "花椒没有找到直播 345096174，可能已经结束。花椒的 /l/ 链接只对应一场直播，请改用主播主页链接 www.huajiao.com/user/{主播ID}",
      };
    }
    const roomId = parsed.searchParams.get("author") ?? userMatch?.[1] ?? (liveMatch ? "243575475" : null);
    if (!roomId || !/^\d+$/.test(roomId)) return { kind: "invalid_url", message: `不是可识别的花椒直播链接: ${url}` };
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: roomId,
      anchorName: task?.anchorName ?? `花椒主播 ${roomId}`,
      liveUrl: mockPlatforms.huajiao.roomUrl(roomId),
    };
  }
  if (platform === "inke") {
    const roomId = parsed.searchParams.get("uid")?.trim() ?? "";
    if (!/^\d+$/.test(roomId) || roomId === "0") {
      return { kind: "invalid_url", message: `映客链接里没有主播 uid，请复制直播间页面的完整链接: ${url}` };
    }
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? roomId,
      anchorName: task?.anchorName ?? `映客 ${roomId}`,
      liveUrl: mockPlatforms.inke.roomUrl(roomId),
    };
  }
  if (platform === "kugou") {
    const match = /[?&#]roomId=(\d+)/.exec(url) ?? /^\/(\d+)\/?$/.exec(path);
    if (!match) return { kind: "invalid_url", message: `不是可识别的酷狗直播链接: ${url}` };
    const roomId = match[1];
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? `kugou-${roomId}`,
      anchorName: task?.anchorName ?? `酷狗主播 ${roomId}`,
      liveUrl: mockPlatforms.kugou.roomUrl(roomId),
    };
  }
  if (platform === "6room") {
    const match = /^\/(\d+)\/?$/.exec(path);
    if (!match) return { kind: "invalid_url", message: `不是可识别的六间房直播链接: ${url}` };
    const roomId = match[1];
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? `6room-${roomId}`,
      anchorName: task?.anchorName ?? `六间房主播 ${roomId}`,
      liveUrl: mockPlatforms["6room"].roomUrl(roomId),
    };
  }
  if (platform === "baidu") {
    const roomId = parsed.searchParams.get("room_id") ?? "";
    if (!/^\d+$/.test(roomId)) return { kind: "invalid_url", message: `不是可识别的百度直播链接: ${url}` };
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? null,
      anchorName: task?.anchorName ?? `百度主播 ${roomId.slice(-4)}`,
      liveUrl: mockPlatforms.baidu.roomUrl(roomId),
    };
  }
  if (platform === "zhihu") {
    const match = /^[/]theater[/]([0-9]+)[/]?$/.exec(path);
    if (!match) return { kind: "invalid_url", message: `不是可识别的知乎直播链接: ${url}` };
    const roomId = match[1];
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? null,
      anchorName: task?.anchorName ?? `知乎主播 ${roomId}`,
      liveUrl: mockPlatforms.zhihu.roomUrl(roomId),
    };
  }
  if (platform === "maoerfm") {
    const match = /^[/]live[/]([0-9]+)[/]?$/.exec(path);
    if (!match) return { kind: "invalid_url", message: `不是可识别的猫耳FM直播链接: ${url}` };
    const roomId = match[1];
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? null,
      anchorName: task?.anchorName ?? `猫耳FM 主播 ${roomId.slice(-4)}`,
      liveUrl: mockPlatforms.maoerfm.roomUrl(roomId),
    };
  }
  if (platform === "tiktok") {
    const shortLink = host === "vt.tiktok.com" || host === "vm.tiktok.com";
    const match = /^[/]@([A-Za-z0-9_.]{1,24})(?:[/]|$)/.exec(path);
    if (!shortLink && !match) {
      return { kind: "invalid_url", message: `TikTok 链接里没有主播用户名，请复制形如 tiktok.com/@用户名/live 的链接: ${url}` };
    }
    const roomId = shortLink ? "nbcnews" : match![1].toLowerCase();
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? null,
      anchorName: task?.anchorName ?? roomId,
      liveUrl: mockPlatforms.tiktok.roomUrl(roomId),
    };
  }
  if (platform === "twitch") {
    const login = path.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
    if (!/^[a-z0-9_]{1,25}$/.test(login) || login === "directory" || login === "videos") {
      return { kind: "invalid_url", message: `Twitch 链接里没有频道名，请复制形如 twitch.tv/频道名 的链接: ${url}` };
    }
    const task = known(login);
    return {
      ...base,
      roomId: login,
      anchorId: task?.anchorId ?? null,
      anchorName: task?.anchorName ?? login,
      liveUrl: mockPlatforms.twitch.roomUrl(login),
    };
  }
  if (platform === "youtube") {
    const segments = path.split("/").filter(Boolean);
    const videoId =
      host === "youtu.be"
        ? segments[0]
        : segments[0] === "watch"
          ? parsed.searchParams.get("v")
          : segments[0] === "live"
            ? segments[1]
            : null;
    const handle = segments[0]?.startsWith("@") && segments[0].length > 1 ? segments[0].toLowerCase() : null;
    const roomId = videoId && /^[\w-]{11}$/.test(videoId) ? videoId : handle;
    if (!roomId) {
      return { kind: "invalid_url", message: `YouTube 链接里没有频道或直播视频，请复制频道的 /@名称/live 链接或直播视频链接: ${url}` };
    }
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? null,
      anchorName: task?.anchorName ?? roomId,
      liveUrl: mockPlatforms.youtube.roomUrl(roomId),
    };
  }
  if (platform === "sooplive") {
    const id = path.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
    if (!/^[a-z0-9_]{2,20}$/.test(id) || ["directory", "player", "vod", "search"].includes(id)) {
      return { kind: "invalid_url", message: `SOOP 链接里没有主播 ID，请复制形如 play.sooplive.com/主播ID 的链接: ${url}` };
    }
    const task = known(id);
    return {
      ...base,
      roomId: id,
      anchorId: task?.anchorId ?? null,
      anchorName: task?.anchorName ?? id,
      liveUrl: mockPlatforms.sooplive.roomUrl(id),
    };
  }
  if (platform === "chzzk") {
    const segments = path.split("/").filter(Boolean);
    const id = (segments[0] === "live" ? segments[1] : segments[0])?.toLowerCase() ?? "";
    if (!/^[0-9a-f]{32}$/.test(id)) {
      return { kind: "invalid_url", message: `CHZZK 链接里没有频道 ID，请复制形如 chzzk.naver.com/live/频道ID 的链接: ${url}` };
    }
    const task = known(id);
    return {
      ...base,
      roomId: id,
      anchorId: task?.anchorId ?? id,
      anchorName: task?.anchorName ?? id,
      liveUrl: mockPlatforms.chzzk.roomUrl(id),
    };
  }
  if (platform === "twitcasting") {
    const id = decodeURIComponent(path.split("/").filter(Boolean)[0] ?? "").toLowerCase();
    if (!/^[a-z0-9_][a-z0-9_:]{1,39}$/.test(id) || ["search", "ranking", "rankingindex", "login", "signup", "about"].includes(id)) {
      return { kind: "invalid_url", message: `TwitCasting 链接里没有用户名，请复制形如 twitcasting.tv/用户名 的链接: ${url}` };
    }
    const task = known(id);
    return {
      ...base,
      roomId: id,
      anchorId: task?.anchorId ?? id,
      anchorName: task?.anchorName ?? id,
      liveUrl: mockPlatforms.twitcasting.roomUrl(id),
    };
  }
  if (platform === "showroom") {
    const segments = path.split("/").filter(Boolean);
    const idParam = parsed.searchParams.get("room_id");
    const key =
      segments[0] === "room" && segments[1] === "profile"
        ? idParam
        : segments[0] === "r"
          ? segments[1]
          : segments.length === 1 && !["onlive", "room", "api", "event", "ranking"].includes(segments[0])
            ? segments[0]
            : null;
    const id = key?.toLowerCase() ?? "";
    if (!/^[a-z0-9_-]{1,64}$/.test(id)) {
      return { kind: "invalid_url", message: `ShowRoom 链接里没有直播间，请复制形如 showroom-live.com/r/房间名 的链接: ${url}` };
    }
    const task = known(id);
    return {
      ...base,
      roomId: id,
      anchorId: task?.anchorId ?? null,
      anchorName: task?.anchorName ?? id,
      liveUrl: mockPlatforms.showroom.roomUrl(id),
    };
  }
  if (platform === "17live") {
    const segments = path.split("/").filter(Boolean);
    const id =
      segments[segments.length - 2] === "live" || (segments[segments.length - 3] === "profile" && segments[segments.length - 2] === "r")
        ? segments[segments.length - 1]
        : "";
    if (!/^[0-9]{1,12}$/.test(id)) {
      return { kind: "invalid_url", message: `17Live 链接里没有直播间号，请复制形如 17.live/zh-Hant/live/房间号 的链接: ${url}` };
    }
    const task = known(id);
    return {
      ...base,
      roomId: id,
      anchorId: task?.anchorId ?? null,
      anchorName: task?.anchorName ?? id,
      liveUrl: mockPlatforms["17live"].roomUrl(id),
    };
  }
  if (host === "v.douyin.com") {
    const code = path.split("/").filter(Boolean)[0];
    if (!code) return { kind: "invalid_url", message: "短链缺少短码" };
    if (code === "CeiU5cbX") {
      return {
        ...base,
        roomId: DEMO_ROOM,
        anchorId: DEMO_ANCHOR,
        anchorName: `主播 ${DEMO_ROOM}`,
        liveUrl: mockPlatforms.douyin.roomUrl(DEMO_ROOM),
      };
    }
    const first = tasks.find((task) => task.platform === "douyin");
    if (!first) return { kind: "invalid_url", message: "短链已失效" };
    return { ...base, roomId: first.roomId, anchorId: first.anchorId, anchorName: first.anchorName, liveUrl: first.liveUrl };
  }
  const user = /^\/user\/([\w-]+)/.exec(path);
  if (user) {
    return { ...base, roomId: user[1].slice(0, 12), anchorId: user[1], anchorName: `主播 ${user[1].slice(0, 6)}`, liveUrl: null };
  }
  const room = /^\/([\w.-]+)\/?$/.exec(path);
  // 分类页进入的链接没有路径，房间号在 live_web_rid 参数里（与 Rust 一致，相对 StreamCap 的有意扩展）。
  const queryRid = host === "live.douyin.com" && path.replace(/\//g, "") === "" ? parsed.searchParams.get("live_web_rid") : null;
  const douyinRoomId = room ? room[1] : queryRid && /^\d+$/.test(queryRid) ? queryRid : null;
  if (host === "live.douyin.com" && douyinRoomId) {
    const roomId = douyinRoomId;
    const task = known(roomId);
    return {
      ...base,
      roomId,
      anchorId: task?.anchorId ?? (roomId === DEMO_ROOM ? DEMO_ANCHOR : `MS4wLjABAAAA-mock-anchor-${roomId}`),
      anchorName: task?.anchorName ?? `主播 ${roomId}`,
      liveUrl: mockPlatforms.douyin.roomUrl(roomId),
    };
  }
  return { kind: "invalid_url", message: `无法从链接中找到直播间：${url}` };
}

/** 与 src-tauri/src/tasks/dedup.rs 一致：同平台 anchor_id 相同，或 url/live_url 归一化后相同。 */
function findDuplicates(candidate: ResolvedRoom, tasks: TaskSnapshot[], exclude?: TaskId): TaskSnapshot[] {
  const urls = [candidate.url, candidate.liveUrl].filter((value): value is string => !!value).map(normalizeUrl);
  return tasks.filter((task) => {
    if (task.id === exclude || task.platform !== candidate.platform) return false;
    if (candidate.anchorId && task.anchorId === candidate.anchorId) return true;
    const own = [task.url, task.liveUrl].filter((value): value is string => !!value).map(normalizeUrl);
    return own.some((value) => urls.includes(value));
  });
}

const qualityNames: Record<TaskSnapshot["quality"], string> = { OD: "原画", UHD: "超清", HD: "高清", SD: "标清", LD: "流畅" };

function isActive(record: RecordState) {
  return record.state === "recording" || record.state === "finishing";
}

/** 示例授权状态，与 src/dev/overrides.ts 的 licenseNames 对应。 */
function mockLicense(name: string | null, now: number): LicenseStatus {
  const day = 86_400;
  const seconds = Math.floor(now / 1000);
  const base: LicenseStatus = {
    plan: "notConfigured",
    freeReason: null,
    expiresAt: null,
    updatesUntil: null,
    roomLimit: null,
    codeTail: null,
    devices: null,
    maxDevices: null,
  };
  const activated = { codeTail: "S4EY5", devices: 1, maxDevices: 3, updatesUntil: seconds + 300 * day };
  switch (name) {
    case "licensed":
      return { ...base, ...activated, plan: "licensed", expiresAt: seconds + 30 * day };
    case "free":
      return { ...base, plan: "free", freeReason: "noLicense", roomLimit: 3 };
    case "offline":
      return { ...base, plan: "free", freeReason: "undetermined", roomLimit: 3 };
    case "expired":
      return { ...base, ...activated, plan: "free", freeReason: "expired", expiresAt: seconds - day, roomLimit: 3 };
    case "clock":
      return { ...base, ...activated, plan: "free", freeReason: "clockChanged", expiresAt: seconds + 9 * day, roomLimit: 3 };
    case "outdated":
      return {
        ...base,
        ...activated,
        plan: "free",
        freeReason: "updatesExpired",
        expiresAt: seconds + 30 * day,
        updatesUntil: seconds - 10 * day,
        roomLimit: 3,
      };
    case "none":
      return base;
    default:
      return { ...base, plan: "trial", expiresAt: seconds + 30 * day };
  }
}

export function createMockBackend(): Backend {
  const now = Date.now();
  const tasksMode = new URLSearchParams(window.location.search).get("tasks");
  let tasks = tasksMode === "empty" ? [] : seedTasks(now, tasksMode === "healthy");
  let nextId = tasks.length + 1;
  let settings = { ...defaultSettings };
  const saveDelay = Number(new URLSearchParams(window.location.search).get("saveDelay") ?? 150) || 150;
  const activity: ActivityEntry[] = [];
  let nextActivityId = 1;
  // 与 Rust 一致，停止录制默认可用；setStopSupported(false) 演示 not_implemented。
  let stopSupported = true;
  let eventsEnabled = true;
  // 状态栏和直播间各订阅一次，两次都失败才能稳定演示。
  let failuresLeft = tasksMode === "fail" ? 2 : 0;

  const ffmpegChannel = new Channel<FfmpegStatus>();
  const updatedChannel = new Channel<TaskSnapshot>();
  const removedChannel = new Channel<{ ids: TaskId[] }>();
  const activityChannel = new Channel<ActivityEntry>();
  const schedulerChannel = new Channel<SchedulerStatus>();
  const quitChannel = new Channel<QuitState>();
  const closeChannel = new Channel<void>();
  const pauseAllChannel = new Channel<PauseAllPrompt>();

  // 假调度：每 180 秒一轮检测。
  const MOCK_INTERVAL_MS = 180_000;
  let nextCheckAt = now + 42_000;
  function schedulerStatus(): SchedulerStatus {
    return {
      nextCheckAt: tasks.some((task) => task.monitoring === "enabled") ? nextCheckAt : null,
      checking: 0,
      recording: tasks.filter((task) => task.display === "recording").length,
    };
  }
  setInterval(() => {
    if (Date.now() < nextCheckAt) return;
    nextCheckAt += MOCK_INTERVAL_MS;
    schedulerChannel.emit(schedulerStatus());
  }, 1000);

  // 假授权：?license= 选择状态（调试面板可切换）。只有免费版等有上限的状态会拦截操作。
  const licenseScenario = new URLSearchParams(window.location.search).get("license");
  let license: LicenseStatus = mockLicense(licenseScenario, now);
  const licenseChannel = new Channel<LicenseStatus>();
  const roomLimitChannel = new Channel<RoomLimitState>();
  let roomLimit: RoomLimitState = { paused: [], pending: [], keep: [], intro: licenseScenario === "upgrade" };
  const recordsAutomatically = (task: TaskSnapshot) => task.monitoring === "enabled" && !task.notifyOnly;
  function setLicense(next: LicenseStatus) {
    license = next;
    licenseChannel.emit(next);
    applyRoomLimit();
  }
  /** 与 Rust 的 licensing/rooms.rs 一致：超额的暂停，正在录的等录完；放开后恢复。 */
  function applyRoomLimit() {
    const max = license.roomLimit ?? Infinity;
    const setMonitoringState = (id: TaskId, monitoring: Monitoring) => patchTask(id, { monitoring, live: { state: "unknown" } });
    if (license.plan !== "free") {
      for (const id of roomLimit.paused) setMonitoringState(id, "enabled");
      roomLimit = { ...roomLimit, paused: [], pending: [] };
    } else if (license.freeReason !== "undetermined") {
      const rank = (task: TaskSnapshot) => (roomLimit.keep.includes(task.id) ? 0 : isActive(task.record) ? 1 : 2);
      const ranked = tasks.filter(recordsAutomatically).sort((a, b) => rank(a) - rank(b) || a.id - b.id);
      const excess = ranked.slice(max);
      const idle = excess.filter((task) => !isActive(task.record)).map((task) => task.id);
      for (const id of idle) setMonitoringState(id, "paused");
      roomLimit = {
        ...roomLimit,
        paused: [...roomLimit.paused, ...idle],
        pending: excess.filter((task) => isActive(task.record)).map((task) => task.id),
      };
    }
    roomLimitChannel.emit(roomLimit);
  }
  /** 超出上限时返回说明文字。 */
  function overRoomLimit(wanted: number): string | null {
    if (license.roomLimit === null || wanted === 0) return null;
    const used = tasks.filter((task) => recordsAutomatically(task) && !roomLimit.pending.includes(task.id)).length;
    const left = Math.max(0, license.roomLimit - used);
    if (wanted <= left) return null;
    const state = left === 0 ? "现在已满" : `还能开 ${left} 个，这次要开 ${wanted} 个`;
    return `${license.plan === "free" ? "免费版" : "当前授权"}最多自动录制 ${license.roomLimit} 个直播间，${state}`;
  }

  // 假退出：有录制时先确认；确认后收尾 3 秒，浏览器里无法退出，回到 idle。
  let quit: QuitState = { phase: "idle", recording: 0, purpose: "quit" };
  function setQuit(phase: QuitState["phase"], purpose: QuitState["purpose"] = "quit") {
    quit = { phase, recording: schedulerStatus().recording, purpose };
    quitChannel.emit(quit);
  }

  // 假更新：window.__lubobaoMock.setUpdate(mode) 切换检查结果。
  // available（默认）、mandatory、manual（deb）、none、network、signature（下载完校验失败）、install（安装失败）。
  let updateMode: MockUpdateMode = "available";
  let updateDownloaded = false;
  const updateProgressChannel = new Channel<UpdateProgress>();
  function mockUpdateInfo(): UpdateInfo {
    return {
      version: "0.1.1",
      currentVersion: "0.1.0",
      notes: ["## 新功能", "", "- 录像库支持按主播筛选", "- 断流后自动续录", "", "## 修复", "", "- 修复 **抖音** 部分直播间检测失败"].join("\n"),
      pubDate: new Date().toISOString(),
      mandatory: updateMode === "mandatory",
    };
  }
  function requestQuit() {
    if (quit.phase === "finishing") return;
    if (schedulerStatus().recording > 0) {
      setQuit("confirming");
    } else {
      console.info("[mock] 没有录制，直接退出");
    }
  }

  function performClose(action: "tray" | "quit") {
    if (action === "tray") console.info("[mock] 隐藏到托盘");
    else requestQuit();
  }
  function requestClose() {
    const action = settings.close_window_action;
    if (action === "ask") closeChannel.emit();
    else performClose(action);
  }
  function pauseAll() {
    const ids = tasks.filter((task) => task.monitoring === "enabled").map((task) => task.id);
    void backend.setMonitoring(ids, false);
  }
  function requestPauseAll() {
    const recording = schedulerStatus().recording;
    if (recording > 0) pauseAllChannel.emit({ recording });
    else pauseAll();
  }

  let ffmpeg: FfmpegStatus = { state: "checking" };
  let simulation: ReturnType<typeof setInterval> | undefined;

  function setFfmpeg(status: FfmpegStatus) {
    ffmpeg = status;
    ffmpegChannel.emit(status);
  }

  function simulateDownload() {
    clearInterval(simulation);
    let downloaded = 0;
    setFfmpeg({ state: "checking" });
    simulation = setInterval(() => {
      downloaded += TOTAL_BYTES / 20;
      if (downloaded < TOTAL_BYTES) {
        setFfmpeg({
          state: "downloading",
          downloaded: Math.round(downloaded),
          total: TOTAL_BYTES,
          source: "registry.npmmirror.com",
        });
        return;
      }
      clearInterval(simulation);
      setFfmpeg({ state: "verifying" });
      setTimeout(() => setFfmpeg(ffmpegPresets.ready), 1200);
    }, 400);
  }

  const preset = new URLSearchParams(window.location.search).get("ffmpeg");
  if (preset && preset in ffmpegPresets) {
    ffmpeg = ffmpegPresets[preset];
  } else {
    setTimeout(simulateDownload, 800);
  }

  function log(
    task: TaskSnapshot | null,
    kind: ActivityEntry["kind"],
    message: string,
    detail: ActivityEntry["detail"] = null,
  ) {
    const entry: ActivityEntry = {
      id: nextActivityId++,
      at: Date.now(),
      taskId: task?.id ?? null,
      anchorName: task?.anchorName ?? "",
      kind,
      message,
      detail,
    };
    activity.unshift(entry);
    activityChannel.emit(entry);
  }

  function replace(task: TaskSnapshot) {
    tasks = tasks.map((item) => (item.id === task.id ? task : item));
    updatedChannel.emit(task);
  }

  function rederive(task: TaskSnapshot, patch: Partial<TaskSnapshot>): TaskSnapshot {
    const next = { ...task, ...patch };
    // 与 Rust 一致：手动停止后仍在直播时按仅通知显示。
    next.display = deriveDisplay(
      next.monitoring,
      next.live,
      next.record,
      next.notifyOnly || next.recordHeld,
    );
    next.displayReason =
      next.display === "notify" && next.recordHeld && !next.notifyOnly
        ? "已手动停止录制，下次开播时自动录制"
        : displayReason(next.display, next.live, next.record);
    return next;
  }

  for (const { at, seed } of seedActivity(tasks, now, tasksMode === "healthy")) {
    activity.unshift({
      id: nextActivityId++,
      at,
      taskId: seed.task?.id ?? null,
      anchorName: seed.task?.anchorName ?? "旧任务",
      kind: seed.kind,
      message: seed.message,
      detail: seed.detail ?? null,
    });
  }

  function patchTask(id: TaskId, patch: Partial<TaskSnapshot>): TaskSnapshot | null {
    const task = tasks.find((item) => item.id === id);
    if (!task) return null;
    const next = rederive(task, patch);
    replace(next);
    return next;
  }

  /** 与 Rust 一致：分段录制时显示第一个分段 `_000.ts`。 */
  function recordingPath(task: TaskSnapshot, stamp: string) {
    const suffix = settings.segmented_recording_enabled ? "_000.ts" : ".ts";
    return `${settings.live_save_path}\\${task.platformName}\\${task.anchorName}\\${task.anchorName}_${stamp}${suffix}`;
  }

  function startRecording(task: TaskSnapshot) {
    const started = Date.now();
    const stamp = new Date(started).toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "-");
    return patchTask(task.id, {
      record: {
        state: "recording",
        filePath: recordingPath(task, stamp),
        startedAt: started,
        bytesWritten: 0,
        bitrateKbps: 4000 + Math.round(Math.random() * 3000),
      },
    });
  }

  /** 收尾 1.5 秒后回到空闲，写一条 record_end。 */
  function finishRecording(id: TaskId, cause: MockEndCause, patch: Partial<TaskSnapshot> = {}) {
    const task = tasks.find((item) => item.id === id);
    if (!task || task.record.state !== "recording") return task ?? null;
    const { filePath, startedAt } = task.record;
    const finishing = patchTask(id, { ...patch, record: { state: "finishing", filePath, startedAt } });
    setTimeout(() => {
      const current = tasks.find((item) => item.id === id);
      if (current?.record.state !== "finishing") return;
      const idle = patchTask(id, { record: { state: "idle" } });
      if (idle) {
        log(idle, "record_end", `录制结束：${endCauseLabel[cause]}`, {
          filePath,
          files: [filePath],
          segments: 1,
          endCause: cause,
          durationMs: Date.now() - startedAt,
        });
        if (settings.convert_to_mp4) {
          log(idle, "convert", "开始转为 MP4");
          setTimeout(() => log(idle, "convert", "已转为 MP4"), 1000);
        }
      }
      schedulerChannel.emit(schedulerStatus());
    }, 1500);
    schedulerChannel.emit(schedulerStatus());
    return finishing;
  }

  function goLive(id: TaskId) {
    const task = tasks.find((item) => item.id === id);
    if (!task || task.monitoring === "paused") return;
    const next = patchTask(id, { live: { state: "live", checkedAt: Date.now(), title: "演示直播" } });
    if (!next) return;
    log(next, "live_start", "检测到开播：演示直播");
    if (!next.notifyOnly && !next.recordHeld && !isActive(next.record)) {
      const recording = startRecording(next);
      if (recording) log(recording, "record_start", `开始录制 · ${qualityNames[recording.quality]}`);
      schedulerChannel.emit(schedulerStatus());
    }
  }

  function endLive(id: TaskId) {
    const task = tasks.find((item) => item.id === id);
    if (!task) return;
    finishRecording(id, "streamEnded");
    // 与 Rust 一致：下播后清除手动停止。
    const next = patchTask(id, { live: { state: "offline", checkedAt: Date.now() }, recordHeld: false });
    if (next && task.live.state === "live") log(next, "live_end", "已下播");
  }

  // 事件推送：录制进度每秒更新；等待开播的任务定期检测；重试中的任务到点重试。
  let tick = 0;
  setInterval(() => {
    if (!eventsEnabled) return;
    tick += 1;
    const at = Date.now();
    for (const task of tasks) {
      const { record, live } = task;
      if (record.state === "recording") {
        const kbps = Math.round(record.bitrateKbps * (0.97 + Math.random() * 0.06));
        patchTask(task.id, {
          record: { ...record, bytesWritten: record.bytesWritten + Math.round((kbps * 1000) / 8), bitrateKbps: kbps },
        });
        continue;
      }
      if (task.monitoring === "paused") continue;
      if (live.state === "offline" && tick % 12 === task.id % 12) {
        patchTask(task.id, { live: { state: "checking", since: at } });
        setTimeout(() => {
          const current = tasks.find((item) => item.id === task.id);
          if (current?.live.state === "checking") {
            patchTask(task.id, { live: { state: "offline", checkedAt: Date.now() } });
          }
        }, 1500);
      } else if (live.state === "checkFailed" && live.nextRetryAt !== null && live.nextRetryAt <= at) {
        patchTask(task.id, { live: { ...live, attempt: live.attempt + 1, failedAt: at, nextRetryAt: at + 30_000 } });
      }
    }
  }, 1000);

  const libraryTree = mockLibraryTree();
  let usageCache: { usage: { usedBytes: number; fileCount: number }; computedAt: number } | null = null;
  let usageRunning = false;
  let libraryForcedMissing = new URLSearchParams(window.location.search).get("library") === "missing";

  const libraryExists = () =>
    !libraryForcedMissing && settings.live_save_path === defaultSettings.live_save_path;

  function libraryFailure(kind: LibraryError["kind"], message: string): LibraryError {
    return { kind, message, root: settings.live_save_path };
  }

  /** 解析相对路径，规则与 Rust 一致：拒绝 ..、绝对路径和带 : 的片段。 */
  function libraryLookup(path: string): { parts: string[]; node: MockDir | MockFile } {
    const root = settings.live_save_path;
    if (!libraryExists()) throw libraryFailure("root_missing", `录像目录不存在：${root}`);
    if (/^[\\/]/.test(path)) throw libraryFailure("invalid_path", "路径必须相对于录像目录");
    const parts = path.split(/[\\/]/).filter((part) => part !== "" && part !== ".");
    let node: MockDir | MockFile = libraryTree;
    for (const part of parts) {
      if (part === ".." || part.includes(":")) throw libraryFailure("invalid_path", `路径片段无效：${part}`);
      const next: MockDir | MockFile | undefined = isMockDir(node) ? node[part] : undefined;
      if (!next) {
        throw libraryFailure("not_found", `找不到 ${root}\\${parts.join("\\")}，可能已被移动或删除`);
      }
      node = next;
    }
    return { parts, node };
  }

  const backend: Backend = {
    getFfmpegStatus: () => Promise.resolve(ffmpeg),
    retryFfmpegInstall: () => {
      simulateDownload();
      return Promise.resolve(ffmpeg);
    },
    reverifyFfmpeg: () => {
      const before = ffmpeg;
      if (before.state === "failed") {
        simulateDownload();
      } else if (before.state === "ready") {
        // 与后端一致：校验中 → 可用；旧版本加安装失败时重新安装仍失败，回到原状态。
        clearInterval(simulation);
        setFfmpeg({ state: "verifying" });
        setTimeout(() => setFfmpeg(before), 1500);
      }
      return Promise.resolve(before);
    },
    async listTasks() {
      if (tasksMode === "slow") await delay(1500);
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        await delay(600);
        return reject("storage", "无法打开本地数据库（演示）");
      }
      return tasks;
    },

    async addTask(input: AddTaskInput): Promise<TaskMutation> {
      const over = overRoomLimit((input.notifyOnly ?? settings.only_notify_no_record) ? 0 : 1);
      if (over) return reject("room_limit", over);
      await delay(700);
      const candidate = resolveMock(input.url, tasks);
      if ("kind" in candidate) return reject(candidate.kind, candidate.message);
      const existing = findDuplicates(candidate, tasks);
      if (existing.length > 0 && !input.force) {
        return { result: "duplicate", existing, candidate };
      }
      const task = snapshot(
        nextId++,
        {
          anchorName: candidate.anchorName,
          anchorId: candidate.anchorId ?? undefined,
          roomId: candidate.roomId,
          platform: candidate.platform,
          url: candidate.url,
          liveUrl: candidate.liveUrl,
          monitoring: "enabled",
          live: { state: "offline", checkedAt: Date.now() },
          record: { state: "idle" },
          quality: input.quality ?? settings.record_quality,
          notifyOnly: input.notifyOnly ?? settings.only_notify_no_record,
          note: input.note ?? "",
        },
        Date.now(),
      );
      tasks = [...tasks, task];
      updatedChannel.emit(task);
      log(task, "user_action", "添加任务");
      schedulerChannel.emit(schedulerStatus());
      return { result: "added", task };
    },

    async updateTask(input) {
      const task = tasks.find((item) => item.id === input.id);
      if (!task) return reject("not_found", `任务 ${input.id} 不存在`);
      const over = overRoomLimit(input.notifyOnly === false && task.notifyOnly && task.monitoring === "enabled" ? 1 : 0);
      if (over) return reject("room_limit", over);
      const patch: Partial<TaskSnapshot> = {};
      if (input.url !== undefined && (extractLink(input.url) ?? input.url.trim()) !== task.url) {
        // 与 Rust 一致：正在录制时不能改链接。
        if (isActive(task.record)) {
          return reject("recording_active", `${task.anchorName} 正在录制，停止录制后才能修改链接`);
        }
        await delay(500);
        const candidate = resolveMock(input.url, tasks);
        if ("kind" in candidate) return reject(candidate.kind, candidate.message);
        const existing = findDuplicates(candidate, tasks, task.id);
        if (existing.length > 0 && !input.force) return { result: "duplicate", existing, candidate };
        Object.assign(patch, {
          url: candidate.url,
          platform: candidate.platform,
          platformName: candidate.platformName,
          roomId: candidate.roomId,
          anchorId: candidate.anchorId,
          anchorName: candidate.anchorName,
          liveUrl: candidate.liveUrl,
          live: { state: "unknown" },
        });
      }
      if (input.quality !== undefined) patch.quality = input.quality;
      if (input.notifyOnly !== undefined) patch.notifyOnly = input.notifyOnly;
      if (input.note !== undefined) patch.note = input.note;
      const next = rederive(task, patch);
      replace(next);
      log(next, "user_action", "修改任务");
      return { result: "updated", task: next };
    },

    async deleteTasks(ids) {
      const busy = tasks.find(
        (task) =>
          ids.includes(task.id) &&
          (task.record.state === "recording" || task.record.state === "finishing"),
      );
      if (busy) return reject("recording_active", `${busy.anchorName} 正在录制，停止录制后才能删除`);
      const removed = tasks.filter((task) => ids.includes(task.id));
      tasks = tasks.filter((task) => !ids.includes(task.id));
      if (removed.length > 0) removedChannel.emit({ ids: removed.map((task) => task.id) });
      for (const task of removed) log(task, "user_action", "删除任务");
      return removed.map((task) => task.id);
    },

    async setMonitoring(ids, enabled) {
      const monitoring: Monitoring = enabled ? "enabled" : "paused";
      if (enabled) {
        const over = overRoomLimit(
          tasks.filter((task) => ids.includes(task.id) && task.monitoring === "paused" && !task.notifyOnly).length,
        );
        if (over) return reject("room_limit", over);
        roomLimit = { ...roomLimit, paused: roomLimit.paused.filter((id) => !ids.includes(id)) };
        roomLimitChannel.emit(roomLimit);
      }
      const result: TaskSnapshot[] = [];
      for (const task of tasks.filter((item) => ids.includes(item.id))) {
        if (task.monitoring === monitoring) {
          result.push(task);
          continue;
        }
        // 与 Rust 一致：暂停监控时停止录制（假数据直接结束）；重新启用时清除录制失败和手动停止。
        const recording = task.record.state === "recording" || task.record.state === "finishing";
        const record: RecordState =
          (!enabled && recording) || (enabled && task.record.state === "failed")
            ? { state: "idle" }
            : task.record;
        const next = rederive(task, {
          monitoring,
          live: enabled ? { state: "checking", since: Date.now() } : { state: "unknown" },
          record,
          recordHeld: enabled ? false : task.recordHeld,
        });
        replace(next);
        log(next, "user_action", enabled ? "开始监控" : "暂停监控");
        if (!enabled && recording) log(next, "record_end", "录制结束：暂停监控", { endCause: "paused" });
        result.push(next);
        if (enabled) {
          // 模拟一次检测：1.5 秒后回到未开播。
          setTimeout(() => {
            const current = tasks.find((item) => item.id === task.id);
            if (current?.live.state === "checking") patchTask(task.id, { live: { state: "offline", checkedAt: Date.now() } });
          }, 1500);
        }
      }
      schedulerChannel.emit(schedulerStatus());
      return result;
    },

    async stopRecording(ids) {
      if (!stopSupported) return reject("not_implemented", "录制功能尚未接入");
      const result: TaskSnapshot[] = [];
      for (const id of ids) {
        const task = tasks.find((item) => item.id === id);
        if (!task) continue;
        if (task.record.state !== "recording") {
          result.push(task);
          continue;
        }
        // 与 Rust 一致：先进入收尾中，ffmpeg 写完文件尾后回到空闲；本场直播不再自动录制。
        // 「录制结束：手动停止」写明是用户停止的。
        const finishing = finishRecording(id, "manual", { recordHeld: true });
        if (finishing) result.push(finishing);
      }
      return result;
    },

    async checkTasksNow(ids) {
      const result: TaskSnapshot[] = [];
      for (const task of tasks.filter((item) => ids.includes(item.id))) {
        if (task.monitoring !== "enabled" || isActive(task.record)) continue;
        const next = rederive(task, {
          live: { state: "checking", since: Date.now() },
        });
        replace(next);
        result.push(next);
      }
      return result;
    },

    async startRecording(ids) {
      if (!stopSupported) return reject("not_implemented", "录制功能尚未接入");
      const result: TaskSnapshot[] = [];
      for (const task of tasks.filter((item) => ids.includes(item.id))) {
        // 与 Rust 一致：只对监控中、会录制、当前没有录制的任务生效。
        if (task.monitoring !== "enabled" || task.notifyOnly || isActive(task.record)) continue;
        const next = rederive(task, {
          recordHeld: false,
          record: task.record.state === "failed" ? { state: "idle" } : task.record,
          live: { state: "checking", since: Date.now() },
        });
        replace(next);
        log(next, "user_action", "重新开始录制");
        result.push(next);
        // 模拟立即检测：之前在播的仍在播，开始录制；其余回到未开播。
        const wasLive = task.live.state === "live";
        setTimeout(() => {
          const current = tasks.find((item) => item.id === task.id);
          if (current?.live.state !== "checking") return;
          if (wasLive) goLive(task.id);
          else patchTask(task.id, { live: { state: "offline", checkedAt: Date.now() } });
        }, 1200);
      }
      schedulerChannel.emit(schedulerStatus());
      return result;
    },

    getLicenseStatus: () => Promise.resolve(license),
    getRoomLimit: () => Promise.resolve(roomLimit),
    async finishLicenseIntro(keep) {
      await delay(200);
      roomLimit = { ...roomLimit, intro: false, keep: keep ?? roomLimit.keep };
      roomLimitChannel.emit(roomLimit);
    },
    getDeviceName: () => Promise.resolve("书房的电脑"),
    // 演示：输入错误码（例如 device_limit）得到对应的失败，其他内容都能激活。
    async activateLicense(code) {
      await delay(700);
      if (/^[a-z]+(_[a-z]+)*$/.test(code)) return Promise.reject({ code, message: `演示错误：${code}` });
      setLicense(mockLicense("licensed", Date.now()));
      return license;
    },
    async refreshLicense() {
      await delay(500);
      return license;
    },
    async deactivateLicense() {
      await delay(500);
      setLicense(mockLicense("free", Date.now()));
      return license;
    },
    // 演示：内容填错误码（例如 rate_limited）得到对应的失败。
    async submitFeedback(content) {
      await delay(700);
      if (/^[a-z]+(_[a-z]+)*$/.test(content)) return Promise.reject({ code: content, message: `演示错误：${content}` });
      console.info("[mock] 反馈", content);
    },
    onLicenseChanged: (handler) => licenseChannel.subscribe(handler),
    onRoomLimitChanged: (handler) => roomLimitChannel.subscribe(handler),
    onRoomLimitPrompt: () => Promise.resolve(() => undefined),

    getSettings: () => Promise.resolve(settings),
    getSettingDefaults: () => Promise.resolve({ ...defaultSettings }),
    async updateSettings(values) {
      await delay(saveDelay);
      for (const [key, value] of Object.entries(values)) {
        const message = validateSetting(key, value);
        if (message) return reject("config", message);
      }
      // 与 Rust 一致：Cookie 不能含换行等控制字符（制表符除外）。
      for (const [platform, cookie] of Object.entries(values.platform_cookies ?? {})) {
        // eslint-disable-next-line no-control-regex
        if (typeof cookie !== "string" || /[\x00-\x08\x0a-\x1f\x7f]/.test(cookie)) {
          return reject("config", `${platform} 的 Cookie 含有换行等无法放进请求头的字符`);
        }
      }
      settings = { ...settings, ...values };
      return settings;
    },

    async listActivity(query = {}): Promise<ActivityPage> {
      const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
      const matching = activity.filter(
        (entry) =>
          (query.taskId === undefined || entry.taskId === query.taskId) &&
          (query.before === undefined || entry.id < query.before) &&
          (!query.kinds?.length ||
            query.kinds.includes(entry.kind) ||
            // 与 Rust 一致：「转为 MP4」「录后脚本」也包括它们的失败和提醒。
            (query.kinds.includes("convert") && entry.detail?.kind === "convert") ||
            (query.kinds.includes("script") && entry.detail?.kind === "script")),
      );
      const items = matching.slice(0, limit);
      return {
        items,
        nextBefore: matching.length > limit ? items[items.length - 1].id : null,
      };
    },

    async listLibrary(path = ""): Promise<LibraryListing> {
      await delay(150);
      const found = libraryLookup(path);
      if (!isMockDir(found.node)) throw libraryFailure("invalid_target", `${path} 不是文件夹`);
      const prefix = found.parts.length ? `${found.parts.join("/")}/` : "";
      const entries = Object.entries(found.node).map(([name, node]): LibraryEntry => {
        if (isMockDir(node)) {
          return {
            name,
            path: prefix + name,
            kind: "dir",
            size: null,
            modifiedAt: now - 30 * 60_000,
            childCount: Object.keys(node).length,
            segment: null,
            group: null,
          };
        }
        const [group, segment] = splitSegment(name);
        return {
          name,
          path: prefix + name,
          kind: "file",
          size: Math.round(node[0]),
          modifiedAt: now - node[1] * 60_000,
          childCount: null,
          segment,
          group,
        };
      });
      return { root: settings.live_save_path, path: found.parts.join("/"), entries: sortEntries(entries) };
    },

    async getDiskSpace(): Promise<DiskSpace> {
      await delay(80);
      return {
        root: settings.live_save_path,
        rootExists: libraryExists(),
        availableBytes: Math.round(186.4 * GB),
        totalBytes: Math.round(931.5 * GB),
      };
    },

    async getLibraryUsage(refresh = false): Promise<UsageSnapshot> {
      await delay(80);
      const exists = libraryExists();
      if (!exists) {
        return { root: settings.live_save_path, rootExists: false, usage: null, computedAt: null, computing: false };
      }
      // 模拟 Rust 的缓存：过期或刷新时启动一次 1.5 秒的「遍历」，期间返回上次结果并标明统计中。
      const stale = !usageCache || Date.now() - usageCache.computedAt > 30_000;
      if (!usageRunning && (refresh || stale)) {
        usageRunning = true;
        setTimeout(() => {
          const walked = walkMock(libraryTree);
          usageCache = {
            usage: { usedBytes: Math.round(walked.bytes), fileCount: walked.files },
            computedAt: Date.now(),
          };
          usageRunning = false;
        }, 1500);
      }
      return {
        root: settings.live_save_path,
        rootExists: true,
        usage: usageCache?.usage ?? null,
        computedAt: usageCache?.computedAt ?? null,
        computing: usageRunning,
      };
    },

    async openLibraryFile(path) {
      const found = libraryLookup(path);
      if (isMockDir(found.node)) throw libraryFailure("invalid_target", `${path} 不是录像文件`);
      console.info("[mock] 用系统播放器打开", path);
    },

    async openLibraryFolder(path) {
      const found = libraryLookup(path);
      if (!isMockDir(found.node)) throw libraryFailure("invalid_target", `${path} 不是文件夹`);
      console.info("[mock] 打开文件夹", path || "（根目录）");
    },
    async createLibraryRoot() {
      console.info("[mock] 创建录像目录");
    },
    async deleteLibraryItems(paths) {
      console.info("[mock] 删除录像项", paths);
      return paths;
    },

    async revealLibraryItem(path) {
      libraryLookup(path);
      console.info("[mock] 在文件夹中显示", path || "（根目录）");
    },

    async checkUpdate() {
      await delay(800);
      if (updateMode === "network") throw { kind: "network", message: "无法连接更新服务器：连接超时" } satisfies UpdateError;
      if (updateMode === "none") return { status: "upToDate", currentVersion: "0.1.0" };
      const ended = license.updatesUntil !== null && license.updatesUntil < Date.now() / 1000;
      const install = ended ? "renew" : updateMode === "manual" ? "manual" : "auto";
      return { status: "available", update: mockUpdateInfo(), install };
    },
    async downloadUpdate() {
      if (updateDownloaded) return;
      const total = 4_200_000;
      // fallback：主线路下到一半中断，改从备用线路重新下载。
      let fallback = false;
      for (let downloaded = 0; downloaded < total; ) {
        await delay(120);
        downloaded = Math.min(total, downloaded + 180_000);
        if (updateMode === "fallback" && !fallback && downloaded > total / 2) {
          fallback = true;
          downloaded = 0;
          updateProgressChannel.emit({ downloaded, total: null, fallback });
          await delay(800);
          continue;
        }
        updateProgressChannel.emit({ downloaded, total, fallback });
      }
      if (updateMode === "signature") {
        throw { kind: "signature", message: "更新包签名校验失败，已拒绝安装：Invalid signature" } satisfies UpdateError;
      }
      updateDownloaded = true;
    },
    async installUpdate() {
      if (!updateDownloaded) throw { kind: "not_ready", message: "请先下载更新" } satisfies UpdateError;
      updateDownloaded = false;
      setQuit("finishing", "update");
      await delay(2500);
      setQuit("idle");
      if (updateMode === "install") {
        throw { kind: "install", message: "安装失败：拒绝访问。 (os error 5)" } satisfies UpdateError;
      }
      console.info("[mock] 已安装更新并重启（浏览器里回到 idle）");
    },
    restartAfterFailedUpdate: async () => window.location.reload(),
    onUpdateProgress: (handler) => updateProgressChannel.subscribe(handler),

    getAppVersion: () => Promise.resolve("0.1.0"),
    pickDirectory: async (options) => {
      // 浏览器里没有系统目录选择框，用输入框代替。
      const picked = window.prompt(options?.title ?? "选择文件夹", options?.defaultPath ?? "");
      return picked && picked.trim() ? picked.trim() : null;
    },
    openUrl: async (url) => {
      window.open(url, "_blank", "noopener");
    },
    revealLogFile: async () => {
      console.info("[mock] 在文件夹中显示 lubobao.log");
    },

    onFfmpegStatus: (handler) => ffmpegChannel.subscribe(handler),
    onTaskUpdated: (handler) => updatedChannel.subscribe(handler),
    onTaskRemoved: (handler) => removedChannel.subscribe(handler),
    onActivity: (handler) => activityChannel.subscribe(handler),
    getSchedulerStatus: () => Promise.resolve(schedulerStatus()),
    onSchedulerStatus: (handler) => schedulerChannel.subscribe(handler),
    getQuitState: () => Promise.resolve({ ...quit, recording: schedulerStatus().recording }),
    async confirmQuit() {
      setQuit("finishing");
      await delay(3000);
      console.info("[mock] 收尾完成，应用退出（浏览器里回到 idle）");
      setQuit("idle");
    },
    async cancelQuit() {
      if (quit.phase !== "finishing") setQuit("idle");
      return quit;
    },
    onQuitState: (handler) => quitChannel.subscribe(handler),
    async resolveClose(choice, remember) {
      if (remember) settings = { ...settings, close_window_action: choice };
      performClose(choice);
    },
    async confirmPauseAll() {
      pauseAll();
    },
    onClosePrompt: (handler) => closeChannel.subscribe(handler),
    onPauseAllPrompt: (handler) => pauseAllChannel.subscribe(handler),
    async renameLibraryItem(path, newName) {
      await delay(120);
      const trimmed = newName.trim();
      if (!trimmed || /[\\/:]/.test(trimmed)) {
        throw { kind: "invalid_path", message: `文件名无效：${newName}`, root: settings.live_save_path };
      }
      const idx = path.lastIndexOf("/");
      return idx < 0 ? trimmed : `${path.slice(0, idx)}/${trimmed}`;
    },
    async convertLibraryFile(path) {
      await delay(500);
      const name = path.split("/").pop() ?? path;
      return name.replace(/\.(ts|flv)$/i, ".mp4");
    },
    async clearActivity(taskId) {
      await delay(120);
      const before = activity.length;
      if (taskId === undefined) activity.length = 0;
      else {
        for (let i = activity.length - 1; i >= 0; i--) {
          if (activity[i].taskId === taskId) activity.splice(i, 1);
        }
      }
      return before - activity.length;
    },
    async testProxyConnection(address) {
      await delay(250);
      if (!address.trim()) {
        throw { kind: "invalid_input", message: "代理地址不能为空" };
      }
      return 128;
    },
    async testPostScript(command) {
      await delay(250);
      if (!command.trim()) {
        throw { kind: "config", message: "脚本命令不能为空" };
      }
      return {
        exitCode: 0,
        timedOut: false,
        stdout: `[mock] 已执行：${command}\nLUBOBAO_TEST=1`,
        stderr: "",
      };
    },
    async exportBackup(includeCookies) {
      await delay(100);
      const copy = { ...settings };
      if (!includeCookies) copy.platform_cookies = {};
      return {
        version: 1,
        exportedAt: Date.now(),
        settings: copy,
        tasks: tasks.map((task) => ({
          url: task.url,
          quality: task.quality,
          notifyOnly: task.notifyOnly,
          note: task.note,
        })),
      };
    },
    async importBackup(payload, importSettings, importTasks) {
      await delay(200);
      let settingsUpdated = 0;
      if (importSettings && payload.settings) {
        const entries = Object.entries(payload.settings).filter(([key]) => key in defaultSettings);
        settingsUpdated = entries.length;
        settings = { ...settings, ...Object.fromEntries(entries) } as Settings;
      }
      let tasksAdded = 0;
      let tasksSkipped = 0;
      if (importTasks && Array.isArray(payload.tasks)) {
        for (const item of payload.tasks) {
          if (tasks.some((task) => task.url === item.url)) tasksSkipped += 1;
          else tasksAdded += 1;
        }
      }
      return { settingsUpdated, tasksAdded, tasksSkipped, tasksFailed: [], tasksLimited: 0 };
    },
    async getYoutubeToolsStatus() {
      return {
        status: { state: "idle" },
        installed: false,
        ytdlpVersion: "2026.03.17",
        denoVersion: "2.3.3",
        ytdlpPath: null,
        denoPath: null,
      };
    },
    async sendTestNotification() {
      await delay(100);
    },
    async getAutostartEnabled() {
      return false;
    },
    async setAutostartEnabled(enabled) {
      await delay(100);
      return enabled;
    },
    async cancelUpdateDownload() {
      // mock 预览下无真实下载流
    },
    async pickFile() {
      return null;
    },
    async batchUpdateTasks(ids, options) {
      await delay(120);
      if (options.notifyOnly === false) {
        const over = overRoomLimit(
          tasks.filter((task) => ids.includes(task.id) && task.monitoring === "enabled" && task.notifyOnly).length,
        );
        if (over) return reject("room_limit", over);
      }
      const updated: TaskSnapshot[] = [];
      for (const task of tasks) {
        if (!ids.includes(task.id)) continue;
        if (options.quality !== undefined) task.quality = options.quality;
        if (options.notifyOnly !== undefined) task.notifyOnly = options.notifyOnly;
        updated.push({ ...task });
        updatedChannel.emit({ ...task });
      }
      return updated;
    },
  };

  if (license.plan === "free") applyRoomLimit();

  (window as unknown as { __lubobaoMock: unknown }).__lubobaoMock = {
    setFfmpeg: (name: string) => {
      clearInterval(simulation);
      const status = ffmpegPresets[name];
      if (status) setFfmpeg(status);
    },
    simulateDownload,
    requestQuit,
    requestClose,
    setUpdate: (mode: MockUpdateMode) => {
      updateMode = mode;
      updateDownloaded = false;
    },
    requestPauseAll,
    goLive,
    endLive,
    setStopSupported: (value: boolean) => {
      stopSupported = value;
    },
    setEvents: (value: boolean) => {
      eventsEnabled = value;
    },
    /** 切换录像根目录是否存在。 */
    setLibraryMissing: (missing: boolean) => {
      libraryForcedMissing = missing;
    },
    /** 模拟一条新动态，检查实时插入。 */
    pushActivity: (kind: ActivityKind = "live_start") => {
      const task = tasks[Math.floor(Math.random() * tasks.length)] ?? null;
      const messages: Record<ActivityKind, string> = {
        live_start: "检测到开播",
        live_end: "已下播",
        record_start: "开始录制",
        record_end: "录制结束",
        failure: "检测失败：连接超时",
        warning: "代理是 SOCKS，录制不支持，本次直连录制",
        user_action: "修改任务",
        convert: "已转为 MP4",
        script: "录后脚本已执行",
      };
      log(task, kind, messages[kind]);
    },
    backend,
  };

  return backend;
}
