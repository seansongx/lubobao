// 有设置项的分组：录制、检测、网络、平台账号、托盘与通知。键名与默认值见 src-tauri/src/tasks/settings.rs。

import { useEffect, useMemo, useRef, useState } from "react";
import { Bell, Eye, EyeOff, FolderOpen, FolderSearch, Loader2, Play, Search, Trash2, Wifi, X } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Toggle } from "@/components/ui/toggle";
import { api, isCommandError, type Platform, type ScriptTestResult, type Settings } from "@/lib/api";
import { platform as currentPlatform, withShortcut } from "@/lib/platform";
import { FieldRow, NumberField, SelectField, SettingsCard, SwitchField, TextField, type SelectOption } from "@/pages/settings/fields";
import type { SettingKey, SettingsController } from "@/pages/settings/use-settings";

interface SectionProps {
  ctx: SettingsController;
}

/** 每个分组“恢复默认值”时恢复的键。 */
export const groupKeys = {
  record: [
    "live_save_path",
    "record_quality",
    "video_format",
    "max_concurrent_recordings",
    "segmented_recording_enabled",
    "video_segment_time",
    "recording_space_threshold",
    "convert_to_mp4",
    "delete_original",
    "folder_name_platform",
    "folder_name_author",
    "folder_name_time",
    "folder_name_title",
    "filename_includes_title",
    "remove_emojis",
    "generate_time_subtitle_file",
    "flv_use_direct_download",
    "only_notify_no_record",
  ],
  script: ["execute_custom_script", "custom_script_command"],
  check: ["loop_time_seconds", "platform_max_concurrent_requests", "default_live_source", "force_https_recording"],
  network: ["enable_proxy", "proxy_address", "default_platform_with_proxy"],
  accounts: ["platform_cookies"],
  notify: [
    "close_window_action",
    "start_minimized_to_tray",
    "system_notification_enabled",
    "stream_start_notification_enabled",
    "stream_end_notification_enabled",
  ],
} as const satisfies Record<string, readonly SettingKey[]>;

/** 常用的保存与校验接线。 */
function bind<K extends SettingKey>(ctx: SettingsController, key: K) {
  return {
    error: ctx.errors[key],
    onError: (message: string | null) => ctx.setError(key, message),
    save: (value: Settings[K]) => void ctx.save({ [key]: value } as Partial<Settings>),
  };
}

const qualityOptions: SelectOption[] = [
  { value: "OD", label: "原画" },
  { value: "UHD", label: "超清" },
  { value: "HD", label: "高清" },
  { value: "SD", label: "标清" },
  { value: "LD", label: "流畅" },
];

/** 录制引擎目前只输出 TS，其余格式列出但不可选。 */
const formatOptions = [
  {
    group: "视频",
    options: [
      { value: "TS", label: "TS（推荐，断流不损坏）" },
      ...["MP4", "FLV", "MKV", "MOV", "NUT"].map((value) => ({ value, label: `${value}（即将支持）`, disabled: true })),
    ],
  },
  {
    group: "仅音频",
    options: ["M4A", "AAC", "MP3", "WAV", "WMA"].map((value) => ({ value, label: `${value}（即将支持）`, disabled: true })),
  },
];

function formatDuration(seconds: number) {
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
  if (seconds % 60 === 0) return `${seconds / 60} 分钟`;
  return `${seconds} 秒`;
}

export function RecordSection({ ctx }: SectionProps) {
  const { settings } = ctx;
  const path = bind(ctx, "live_save_path");
  const segment = bind(ctx, "video_segment_time");
  const threshold = bind(ctx, "recording_space_threshold");
  const [pickError, setPickError] = useState<string | null>(null);

  const pick = async () => {
    setPickError(null);
    try {
      const picked = await api.pickDirectory({ title: "选择保存目录", defaultPath: settings.live_save_path });
      if (picked && picked !== settings.live_save_path) path.save(picked);
    } catch (error) {
      setPickError(`无法打开目录选择框：${String(error)}`);
    }
  };
  // 复用录像库的命令：后端打开它自己保存的录像根目录（即保存目录），不给 webview 开放 open-path。
  const openFolder = async () => {
    setPickError(null);
    try {
      await api.openLibraryFolder("");
    } catch (error) {
      const message = isCommandError(error) ? error.message : String(error);
      setPickError(`无法打开保存目录：${message}`);
    }
  };

  // 选择不在列表中的旧格式时也能显示当前值。
  const formatValue = settings.video_format;

  return (
    <SettingsCard title="录制" onReset={() => void ctx.reset(groupKeys.record)}>
      <FieldRow
        label="保存目录"
        description="录像文件保存的位置；修改后仅对新开始的录制生效"
        error={path.error ?? pickError ?? undefined}
        stacked
      >
        <Input
          readOnly
          value={settings.live_save_path}
          aria-label="当前保存目录"
          title={settings.live_save_path}
          className="min-w-0 flex-1"
        />
        <Button type="button" variant="outline" onClick={() => void pick()}>
          <FolderSearch aria-hidden />
          选择文件夹
        </Button>
        <Button type="button" variant="outline" onClick={() => void openFolder()}>
          <FolderOpen aria-hidden />
          打开
        </Button>
      </FieldRow>
      <SelectField
        label="默认画质"
        description="新添加直播间的默认画质，直播间没有该画质时自动降一级"
        value={settings.record_quality}
        options={qualityOptions}
        error={ctx.errors.record_quality}
        onChange={(value) => bind(ctx, "record_quality").save(value as Settings["record_quality"])}
      />
      <SelectField
        label="录制格式"
        description="目前只支持 TS，其他格式即将支持"
        value={formatValue}
        options={formatOptions}
        error={ctx.errors.video_format}
        onChange={(value) => bind(ctx, "video_format").save(value as Settings["video_format"])}
      />
      <SwitchField
        label="分段录制"
        description="按时长切分文件，单个文件损坏时影响更小"
        checked={settings.segmented_recording_enabled}
        error={ctx.errors.segmented_recording_enabled}
        onChange={(value) => bind(ctx, "segmented_recording_enabled").save(value)}
      />
      <NumberField
        label="分段时长"
        description={`每段 ${formatDuration(settings.video_segment_time)}`}
        value={settings.video_segment_time}
        integer
        suffix="秒"
        disabled={!settings.segmented_recording_enabled}
        error={segment.error}
        onError={segment.onError}
        onCommit={segment.save}
      />
      <NumberField
        label="最大同时录制数"
        description="0 表示不限制；达到上限时新开播的直播间会排队等待空位"
        value={settings.max_concurrent_recordings}
        integer
        min={0}
        suffix="个"
        error={ctx.errors.max_concurrent_recordings}
        onError={(message) => ctx.setError("max_concurrent_recordings", message)}
        onCommit={(value) => bind(ctx, "max_concurrent_recordings").save(value)}
      />
      <NumberField
        label="磁盘空间阈值"
        description="保存目录所在磁盘的剩余空间低于该值时停止录制"
        value={settings.recording_space_threshold}
        suffix="GB"
        error={threshold.error}
        onError={threshold.onError}
        onCommit={threshold.save}
      />
      <SwitchField
        label="录制完成后转为 MP4"
        description="录制结束后逐个转成同名 MP4，只换封装不重新编码；转换失败时保留原文件"
        checked={settings.convert_to_mp4}
        error={ctx.errors.convert_to_mp4}
        onChange={(value) => bind(ctx, "convert_to_mp4").save(value)}
      />
      <SwitchField
        label="转换后删除原文件"
        description="只在转换成功后删除原文件"
        checked={settings.delete_original}
        disabled={!settings.convert_to_mp4}
        error={ctx.errors.delete_original}
        onChange={(value) => bind(ctx, "delete_original").save(value)}
      />
      <SwitchField
        label="按平台建子目录"
        description="例如 录播宝/抖音/…"
        checked={settings.folder_name_platform}
        error={ctx.errors.folder_name_platform}
        onChange={(value) => bind(ctx, "folder_name_platform").save(value)}
      />
      <SwitchField
        label="按主播建子目录"
        description="每个主播的录像放在单独的文件夹"
        checked={settings.folder_name_author}
        error={ctx.errors.folder_name_author}
        onChange={(value) => bind(ctx, "folder_name_author").save(value)}
      />
      <SwitchField
        label="按日期建子目录"
        description="主播目录下再按开始录制的日期（如 2026-11-26）分目录"
        checked={settings.folder_name_time}
        error={ctx.errors.folder_name_time}
        onChange={(value) => bind(ctx, "folder_name_time").save(value)}
      />
      <SwitchField
        label="按标题建子目录"
        description="再按「标题_主播名」分目录，直播间没有标题时不建"
        checked={settings.folder_name_title}
        error={ctx.errors.folder_name_title}
        onChange={(value) => bind(ctx, "folder_name_title").save(value)}
      />
      <SwitchField
        label="文件名包含标题"
        description="文件名为「主播名_标题_时间」"
        checked={settings.filename_includes_title}
        error={ctx.errors.filename_includes_title}
        onChange={(value) => bind(ctx, "filename_includes_title").save(value)}
      />
      <SwitchField
        label="去除表情符号"
        description="文件名和目录名里的表情符号换成下划线"
        checked={settings.remove_emojis}
        error={ctx.errors.remove_emojis}
        onChange={(value) => bind(ctx, "remove_emojis").save(value)}
      />
      <FieldRow
        label="路径预览"
        description="按上方目录分组、文件名与封装选项生成的示例保存路径"
        stacked
      >
        <div className="w-full rounded-md bg-muted/50 px-2.5 py-2 font-mono text-xs break-all text-muted-foreground select-text">
          {buildSavePathPreview(settings)}
        </div>
      </FieldRow>
      <SwitchField
        label="生成时间字幕"
        description={
          settings.segmented_recording_enabled
            ? "开启分段录制时不可用；关闭分段后会在录像旁生成同名 .srt"
            : "在录像旁生成同名 .srt，每秒显示当时的时间"
        }
        checked={settings.generate_time_subtitle_file}
        disabled={settings.segmented_recording_enabled}
        error={ctx.errors.generate_time_subtitle_file}
        onChange={(value) => bind(ctx, "generate_time_subtitle_file").save(value)}
      />
      <SwitchField
        label="FLV 直接下载"
        description="直播源是 FLV 时不经 FFmpeg，直接保存为 .flv；此时不分段"
        checked={settings.flv_use_direct_download}
        error={ctx.errors.flv_use_direct_download}
        onChange={(value) => bind(ctx, "flv_use_direct_download").save(value)}
      />
      <SwitchField
        label="新直播间默认仅通知"
        description="添加直播间时默认勾选「仅通知，不录制」，可在添加时修改"
        checked={settings.only_notify_no_record}
        error={ctx.errors.only_notify_no_record}
        onChange={(value) => bind(ctx, "only_notify_no_record").save(value)}
      />
    </SettingsCard>
  );
}

const scriptVariables = [
  ["LUBOBAO_FILE", "第一个文件"],
  ["LUBOBAO_FILES", "全部文件，每行一个"],
  ["LUBOBAO_DIR", "所在目录"],
  ["LUBOBAO_ANCHOR", "主播名"],
  ["LUBOBAO_PLATFORM", "平台"],
  ["LUBOBAO_TITLE", "标题"],
  ["LUBOBAO_ROOM_URL", "直播间链接"],
] as const;

export function ScriptSection({ ctx }: SectionProps) {
  const { settings } = ctx;
  const command = bind(ctx, "custom_script_command");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<
    | { ok: true; data: ScriptTestResult }
    | { ok: false; message: string }
    | null
  >(null);
  const example =
    currentPlatform === "windows"
      ? `echo %LUBOBAO_ANCHOR% - %LUBOBAO_FILE%`
      : `echo "$LUBOBAO_ANCHOR - $LUBOBAO_FILE"`;

  const runTest = async () => {
    const cmd = (settings.custom_script_command ?? "").trim();
    if (!cmd || testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const data = await api.testPostScript(cmd);
      setTestResult({ ok: true, data });
    } catch (error) {
      setTestResult({
        ok: false,
        message: isCommandError(error) ? error.message : String(error),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <SettingsCard
      title="录后脚本"
      description="命令会直接通过系统命令行执行，请仅填写可信脚本；单次执行超时为 10 分钟。"
      onReset={() => void ctx.reset(groupKeys.script)}
    >
      <SwitchField
        label="录制结束后执行脚本"
        description="录制和转换完成后运行下方的命令"
        checked={settings.execute_custom_script}
        error={ctx.errors.execute_custom_script}
        onChange={(value) => bind(ctx, "execute_custom_script").save(value)}
      />
      <TextField
        label="脚本命令"
        description={
          <>
            录制和转换完成后通过系统命令行执行（当前平台示例：<code>{example}</code>）。录像信息通过环境变量传入：
            {scriptVariables.map(([name, meaning], index) => (
              <span key={name}>
                {index > 0 ? "；" : ""}
                <code>{name}</code>（{meaning}）
              </span>
            ))}
          </>
        }
        value={settings.custom_script_command ?? ""}
        placeholder={example}
        disabled={!settings.execute_custom_script}
        error={command.error}
        stacked
        onError={command.onError}
        onCommit={command.save}
        footer={
          <div className="space-y-2 pt-1">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!settings.execute_custom_script || !(settings.custom_script_command ?? "").trim() || testing}
                onClick={() => void runTest()}
              >
                {testing ? <Loader2 className="animate-spin" aria-hidden /> : <Play aria-hidden />}
                {testing ? "正在测试运行…" : "测试运行"}
              </Button>
              <span className="text-xs text-muted-foreground">使用示例环境变量执行一次（附带 LUBOBAO_TEST=1，超时 15 秒）</span>
            </div>
            {testResult && (
              <div className="rounded-md border bg-muted/40 p-2.5 text-xs select-text">
                {testResult.ok ? (
                  <div className="space-y-1.5">
                    <div className={testResult.data.timedOut || testResult.data.exitCode !== 0 ? "text-destructive" : "text-primary"}>
                      {testResult.data.timedOut
                        ? "测试超时（超过 15 秒已中止）"
                        : `退出码：${testResult.data.exitCode ?? "未知"}`}
                    </div>
                    {testResult.data.stdout.trim() && (
                      <pre className="m-0 max-h-28 overflow-auto font-mono text-[11px] whitespace-pre-wrap break-all">
                        {testResult.data.stdout.trim()}
                      </pre>
                    )}
                    {testResult.data.stderr.trim() && (
                      <pre className="m-0 max-h-28 overflow-auto font-mono text-[11px] whitespace-pre-wrap break-all text-destructive">
                        {testResult.data.stderr.trim()}
                      </pre>
                    )}
                  </div>
                ) : (
                  <div className="text-destructive">{testResult.message}</div>
                )}
              </div>
            )}
          </div>
        }
      />
    </SettingsCard>
  );
}

export function CheckSection({ ctx }: SectionProps) {
  const { settings } = ctx;
  const loop = bind(ctx, "loop_time_seconds");
  const concurrency = bind(ctx, "platform_max_concurrent_requests");
  return (
    <SettingsCard title="检测" onReset={() => void ctx.reset(groupKeys.check)}>
      <NumberField
        label="检测间隔"
        description="每隔多久检查一次是否开播"
        value={settings.loop_time_seconds}
        integer
        min={1}
        suffix="秒"
        error={loop.error}
        onError={loop.onError}
        onCommit={loop.save}
      />
      <NumberField
        label="每平台并发数"
        description="同一平台同时检测的直播间数量，过高可能触发平台风控"
        value={settings.platform_max_concurrent_requests}
        integer
        min={1}
        error={concurrency.error}
        onError={concurrency.onError}
        onCommit={concurrency.save}
      />
      <SelectField
        label="默认直播源"
        description="平台同时提供两种流时优先使用"
        value={settings.default_live_source}
        options={[
          { value: "FLV", label: "FLV" },
          { value: "HLS", label: "HLS（m3u8）" },
        ]}
        error={ctx.errors.default_live_source}
        onChange={(value) => bind(ctx, "default_live_source").save(value as Settings["default_live_source"])}
      />
      <SwitchField
        label="强制 HTTPS"
        description="把直播流地址中的 http 改为 https"
        checked={settings.force_https_recording}
        error={ctx.errors.force_https_recording}
        onChange={(value) => bind(ctx, "force_https_recording").save(value)}
      />
    </SettingsCard>
  );
}

const PROXY_SCHEMES = new Set(["http:", "https:", "socks5:", "socks5h:", "socks4:", "socks4a:"]);

/** 用 URL 解析校验代理地址，没写协议时按 http:// 处理。允许账号密码和 IPv6。 */
function validateProxy(value: string) {
  if (value === "") return null;
  if (/\s/.test(value)) return "代理地址不能包含空格";
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return "格式应为 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080";
  }
  if (!PROXY_SCHEMES.has(url.protocol)) return "只支持 http、https、socks4、socks5 代理";
  if (!url.hostname) return "缺少主机名";
  return null;
}

function splitPlatforms(value: string | undefined) {
  return (value ?? "")
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 去掉空项和重复项，统一为「, 」分隔。 */
function normalizePlatforms(value: string) {
  return [...new Set(splitPlatforms(value))].join(", ");
}

const domesticPlatforms: { key: Platform; name: string }[] = [
  { key: "douyin", name: "抖音" },
  { key: "kuaishou", name: "快手" },
  { key: "bilibili", name: "B站" },
  { key: "huya", name: "虎牙" },
  { key: "douyu", name: "斗鱼" },
  { key: "xiaohongshu", name: "小红书" },
  { key: "yy", name: "YY" },
  { key: "netease", name: "网易CC" },
  { key: "weibo", name: "微博" },
  { key: "acfun", name: "AcFun" },
  { key: "huajiao", name: "花椒" },
  { key: "inke", name: "映客" },
  { key: "kugou", name: "酷狗" },
  { key: "6room", name: "六间房" },
  { key: "baidu", name: "百度" },
  { key: "zhihu", name: "知乎" },
  { key: "maoerfm", name: "猫耳FM" },
];

const overseasPlatforms: { key: Platform; name: string }[] = [
  { key: "tiktok", name: "TikTok" },
  { key: "twitch", name: "Twitch" },
  { key: "youtube", name: "YouTube" },
  { key: "sooplive", name: "SOOP" },
  { key: "chzzk", name: "CHZZK" },
  { key: "twitcasting", name: "TwitCasting" },
  { key: "showroom", name: "ShowRoom" },
  { key: "17live", name: "17Live" },
];

const supportedPlatforms: { key: Platform; name: string }[] = [...domesticPlatforms, ...overseasPlatforms];

export function NetworkSection({ ctx }: SectionProps) {
  const { settings } = ctx;
  const address = bind(ctx, "proxy_address");
  const platforms = bind(ctx, "default_platform_with_proxy");
  const platformList = settings.default_platform_with_proxy ?? "";
  const listed = splitPlatforms(platformList);
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTest, setProxyTest] = useState<{ ok: boolean; message: string } | null>(null);

  const runProxyTest = async () => {
    const raw = (settings.proxy_address ?? "").trim();
    if (!raw || testingProxy) return;
    setTestingProxy(true);
    setProxyTest(null);
    try {
      const ms = await api.testProxyConnection(raw);
      setProxyTest({ ok: true, message: `代理连接正常（${ms} ms）` });
    } catch (error) {
      setProxyTest({
        ok: false,
        message: isCommandError(error) ? error.message : String(error),
      });
    } finally {
      setTestingProxy(false);
    }
  };

  // 用排队执行时的最新列表计算，前面还没保存完的修改（例如文本框失焦）不会被覆盖。
  const toggle = (key: Platform) => {
    void ctx.save((latest) => {
      const current = splitPlatforms(latest.default_platform_with_proxy);
      const next = current.includes(key) ? current.filter((item) => item !== key) : [...current, key];
      return { default_platform_with_proxy: next.join(", ") };
    });
  };

  const applyPreset = (keys: readonly Platform[]) => {
    void ctx.save({ default_platform_with_proxy: keys.join(", ") });
  };

  const renderGroup = (title: string, items: readonly { key: Platform; name: string }[]) => (
    <div className="space-y-1.5">
      <div className="text-xs text-muted-foreground">{title}</div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((platform) => {
          const on = listed.includes(platform.key);
          return (
            <Toggle
              key={platform.key}
              variant="outline"
              size="sm"
              pressed={on}
              disabled={!settings.enable_proxy}
              onPressedChange={() => toggle(platform.key)}
            >
              {platform.name}
            </Toggle>
          );
        })}
      </div>
    </div>
  );

  return (
    <SettingsCard
      title="网络"
      description="FFmpeg 录制只支持 HTTP 代理；SOCKS 代理只对检测和 FLV 直接下载生效"
      onReset={() => void ctx.reset(groupKeys.network)}
    >
      <SwitchField
        label="启用代理"
        description="只对下方列出的平台生效"
        checked={settings.enable_proxy}
        error={ctx.errors.enable_proxy}
        onChange={(value) => bind(ctx, "enable_proxy").save(value)}
      />
      <TextField
        label="代理地址"
        description={
          /^socks/i.test(settings.proxy_address ?? "")
            ? "当前是 SOCKS 代理：只用于检测开播和 FLV 直接下载，FFmpeg 录制时不走代理，海外平台在中国大陆会录制失败。Clash 等代理软件的混合端口也支持 HTTP，可改填 http:// 地址"
            : "例如 http://127.0.0.1:7890"
        }
        placeholder="http://127.0.0.1:7890"
        value={settings.proxy_address ?? ""}
        disabled={!settings.enable_proxy}
        error={address.error}
        validate={validateProxy}
        onError={address.onError}
        onCommit={(value) => {
          setProxyTest(null);
          address.save(value);
        }}
        footer={
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!settings.enable_proxy || !(settings.proxy_address ?? "").trim() || testingProxy}
              onClick={() => void runProxyTest()}
            >
              {testingProxy ? <Loader2 className="animate-spin" aria-hidden /> : <Wifi aria-hidden />}
              {testingProxy ? "正在测试…" : "测试连接"}
            </Button>
            {proxyTest && (
              <span className={proxyTest.ok ? "text-xs text-primary" : "text-xs text-destructive"}>
                {proxyTest.message}
              </span>
            )}
          </div>
        }
      />
      <TextField
        label="走代理的平台"
        description="用逗号分隔的平台标识，也可直接点选下方平台切换。按下状态表示走代理，未按下表示直连。"
        value={platformList}
        disabled={!settings.enable_proxy}
        error={platforms.error}
        stacked
        multiline
        normalize={normalizePlatforms}
        onError={platforms.onError}
        onCommit={platforms.save}
        footer={
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!settings.enable_proxy}
                onClick={() => applyPreset(overseasPlatforms.map((item) => item.key))}
              >
                仅海外平台（推荐）
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!settings.enable_proxy}
                onClick={() => applyPreset(supportedPlatforms.map((item) => item.key))}
              >
                全选
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!settings.enable_proxy}
                onClick={() => applyPreset([])}
              >
                清空
              </Button>
            </div>
            {renderGroup("海外平台", overseasPlatforms)}
            {renderGroup("国内平台", domesticPlatforms)}
          </div>
        }
      />
    </SettingsCard>
  );
}

/** 剥离从浏览器开发者工具复制时带上的 Cookie: 前缀。 */
function cleanCookieInput(raw: string): string {
  return raw.trim().replace(/^cookie\s*:\s*/i, "").trim();
}

function buildSavePathPreview(settings: Settings): string {
  const root = settings.live_save_path.trim() || "录播宝";
  const sep = root.includes("\\") || (!root.includes("/") && currentPlatform === "windows") ? "\\" : "/";
  const parts = [root.replace(/[\\/]+$/, "")];
  const anchor = settings.remove_emojis ? "示例主播" : "示例主播✨";
  const title = "深夜杂谈";
  if (settings.folder_name_platform) parts.push("抖音");
  if (settings.folder_name_author) parts.push(anchor);
  if (settings.folder_name_time) parts.push("2026-12-04");
  if (settings.folder_name_title) parts.push(`${title}_${anchor}`);
  const ext = settings.convert_to_mp4 ? "mp4" : settings.flv_use_direct_download ? "flv" : "ts";
  const seg = settings.segmented_recording_enabled && !settings.flv_use_direct_download ? "_000" : "";
  const stem = settings.filename_includes_title
    ? `${anchor}_${title}_2026-12-04_20-00-00${seg}`
    : `${anchor}_2026-12-04_20-00-00${seg}`;
  parts.push(`${stem}.${ext}`);
  return parts.join(sep);
}

function CookieField({
  platform,
  value,
  error,
  onCommit,
}: {
  platform: { key: Platform; name: string };
  value: string;
  error?: string;
  /** 值有变化时传新值；没变化时传 null，用于清除之前的错误。 */
  onCommit: (value: string | null) => void;
}) {
  const [visible, setVisible] = useState(false);
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  // 最近一次提交的值，避免 Enter 后紧接着失焦把同一个值再提交一次。
  const submitted = useRef(value);
  if (value !== synced) {
    setSynced(value);
    setDraft(value);
  }
  useEffect(() => {
    submitted.current = value;
  }, [value]);
  const id = `cookie-${platform.key}`;
  const commit = () => {
    const next = cleanCookieInput(draft);
    if (next !== draft) setDraft(next);
    if (next === submitted.current) {
      if (next === value) onCommit(null);
      return;
    }
    submitted.current = next;
    onCommit(next);
  };
  const clear = () => {
    setDraft("");
    submitted.current = "";
    onCommit("");
  };
  return (
    <FieldRow
      label={
        <span className="inline-flex items-center gap-2">
          {platform.name} Cookie
          {value && <Badge variant="secondary">已填写</Badge>}
        </span>
      }
      description={value ? "已保存在本机，修改后失焦或按 Enter 自动保存" : "未填写，部分直播间可能需要登录后才能检测"}
      htmlFor={id}
      error={error}
      errorId={`${id}-error`}
      stacked
    >
      <Input
        id={id}
        type={visible ? "text" : "password"}
        value={draft}
        placeholder="从浏览器开发者工具复制整段 Cookie（自动去除 Cookie: 前缀）"
        className="min-w-0 flex-1"
        spellCheck={false}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            setDraft(value);
            submitted.current = value;
            onCommit(null);
          }
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={visible ? `遮挡${platform.name} Cookie` : `显示${platform.name} Cookie`}
        aria-pressed={visible}
        onClick={() => setVisible((current) => !current)}
      >
        {visible ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
      </Button>
      {value && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={`清除${platform.name} Cookie`}
          title={`清除${platform.name} Cookie`}
          onClick={clear}
        >
          <Trash2 aria-hidden />
        </Button>
      )}
    </FieldRow>
  );
}

/** 与后端一致：除 tab 以外的控制字符（含换行）都不允许出现在 Cookie 里。 */
const COOKIE_CONTROL_CHARS = /[\u0000-\u0008\u000A-\u001F\u007F]/;

export function AccountsSection({ ctx }: SectionProps) {
  const cookies = ctx.settings.platform_cookies ?? {};
  // 错误按平台分别记录，一个平台出错不会显示到另一个平台下面。
  const [errors, setErrors] = useState<Partial<Record<Platform, string>>>({});
  const [query, setQuery] = useState("");
  const [onlyFilled, setOnlyFilled] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const setError = (key: Platform, message: string | null) =>
    setErrors((current) => {
      const next = { ...current };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });

  const configuredCount = useMemo(
    () => supportedPlatforms.filter((platform) => Boolean(cookies[platform.key])).length,
    [cookies],
  );

  const visiblePlatforms = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return supportedPlatforms.filter((platform) => {
      if (onlyFilled && !cookies[platform.key]) return false;
      if (!needle) return true;
      return platform.name.toLowerCase().includes(needle) || platform.key.toLowerCase().includes(needle);
    });
  }, [cookies, onlyFilled, query]);

  const save = async (key: Platform, value: string) => {
    if (COOKIE_CONTROL_CHARS.test(value)) {
      setError(key, "Cookie 不能包含换行或其他控制字符");
      return;
    }
    setError(key, null);
    // 用排队执行时的最新 Cookie 合并，另一个平台还在保存中的修改不会丢。
    const result = await ctx.save(
      (latest) => {
        const next = { ...(latest.platform_cookies ?? {}) };
        if (value) next[key] = value;
        else delete next[key];
        return { platform_cookies: next };
      },
      { attachErrors: false },
    );
    if (!result.ok) setError(key, result.message);
  };

  return (
    <>
      <SettingsCard
        title="平台账号"
        description="Cookie 只保存在本机，只发送给对应平台的接口。粘贴时会自动去除开头的 Cookie: 前缀。"
        headerAction={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={configuredCount === 0}
            onClick={() => setConfirmClearAll(true)}
          >
            <Trash2 aria-hidden />
            清空全部 Cookie
          </Button>
        }
      >
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <InputGroup className="w-[220px] min-w-[160px] shrink">
            <InputGroupAddon>
              <Search aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              data-search-input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  if (query) setQuery("");
                  else event.currentTarget.blur();
                }
              }}
              placeholder="搜索平台名称或标识"
              aria-label="搜索平台"
              title={withShortcut("搜索平台", "F")}
              spellCheck={false}
              autoComplete="off"
            />
            {query && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton size="icon-xs" aria-label="清除搜索" onClick={() => setQuery("")}>
                  <X aria-hidden />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
          <Toggle
            variant="outline"
            size="sm"
            pressed={onlyFilled}
            onPressedChange={setOnlyFilled}
            aria-label="仅看已填写 Cookie 的平台"
          >
            仅看已填写（{configuredCount}）
          </Toggle>
        </div>

        {visiblePlatforms.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-xs text-muted-foreground">
            {onlyFilled && configuredCount === 0 ? "还没有填写任何平台的 Cookie" : "没有匹配的平台"}
            {(query || onlyFilled) && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  setQuery("");
                  setOnlyFilled(false);
                }}
              >
                清除筛选
              </Button>
            )}
          </div>
        ) : (
          visiblePlatforms.map((platform) => (
            <CookieField
              key={platform.key}
              platform={platform}
              value={cookies[platform.key] ?? ""}
              error={errors[platform.key]}
              onCommit={(value) => {
                if (value === null) setError(platform.key, null);
                else void save(platform.key, value);
              }}
            />
          ))
        )}
      </SettingsCard>

      <AlertDialog open={confirmClearAll} onOpenChange={setConfirmClearAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>清空全部 {configuredCount} 个平台的 Cookie？</AlertDialogTitle>
            <AlertDialogDescription>
              清空后所有已保存的平台登录凭据都会从本机移除，需要登录才能检测的直播间将无法继续获取直播流。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmClearAll(false);
                setErrors({});
                void ctx.reset(groupKeys.accounts);
              }}
            >
              <Trash2 aria-hidden />
              清空全部
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

const closeWindowOptions: SelectOption[] = [
  { value: "ask", label: "每次询问" },
  { value: "tray", label: "最小化到托盘" },
  { value: "quit", label: "退出录播宝" },
];

export function NotifySection({ ctx }: SectionProps) {
  const { settings } = ctx;
  const off = !settings.system_notification_enabled;
  const [testingNotify, setTestingNotify] = useState(false);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | undefined>();

  useEffect(() => {
    let alive = true;
    api
      .getAutostartEnabled()
      .then((value) => {
        if (alive) setAutostart(value);
      })
      .catch(() => {
        if (alive) setAutostart(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const toggleAutostart = async (next: boolean) => {
    setAutostartError(undefined);
    setAutostart(next);
    try {
      const actual = await api.setAutostartEnabled(next);
      setAutostart(actual);
    } catch (error) {
      setAutostart(!next);
      setAutostartError(String(error));
    }
  };

  const sendTest = async () => {
    if (testingNotify) return;
    setTestingNotify(true);
    try {
      await api.sendTestNotification();
      toast.success("已发送测试通知");
    } catch (error) {
      toast.error("发送测试通知失败", { description: String(error) });
    } finally {
      setTestingNotify(false);
    }
  };

  return (
    <SettingsCard
      title="托盘与通知"
      description="开播时如果窗口在后台就发系统通知；「仅通知」的直播间总会提醒；需要处理的问题也会提醒"
      onReset={() => void ctx.reset(groupKeys.notify)}
    >
      <SelectField
        label="关闭窗口时"
        description="最小化到托盘后继续在后台检测和录制；托盘不可用时直接退出"
        value={closeWindowOptions.some((option) => option.value === settings.close_window_action) ? settings.close_window_action : "ask"}
        options={closeWindowOptions}
        error={ctx.errors.close_window_action}
        onChange={(value) => bind(ctx, "close_window_action").save(value as Settings["close_window_action"])}
      />
      <SwitchField
        label="开机自动启动"
        description="登录系统后自动启动录播宝"
        checked={autostart ?? false}
        disabled={autostart === null}
        error={autostartError}
        onChange={(value) => void toggleAutostart(value)}
      />
      <SwitchField
        label="启动时最小化到托盘"
        description="启动录播宝后直接静默在系统托盘运行（托盘不可用时自动显示主窗口）"
        checked={settings.start_minimized_to_tray}
        error={ctx.errors.start_minimized_to_tray}
        onChange={(value) => bind(ctx, "start_minimized_to_tray").save(value)}
      />
      <SwitchField
        label="系统通知"
        description="关闭后不发送任何系统通知"
        checked={settings.system_notification_enabled}
        error={ctx.errors.system_notification_enabled}
        onChange={(value) => bind(ctx, "system_notification_enabled").save(value)}
      />
      <SwitchField
        label="开播通知"
        description="普通直播间开播时通知（窗口在后台时）；「仅通知」的直播间总会提醒"
        checked={settings.stream_start_notification_enabled}
        disabled={off}
        error={ctx.errors.stream_start_notification_enabled}
        onChange={(value) => bind(ctx, "stream_start_notification_enabled").save(value)}
      />
      <SwitchField
        label="下播通知"
        description="窗口在后台时，主播下播发系统通知"
        checked={settings.stream_end_notification_enabled}
        disabled={off}
        error={ctx.errors.stream_end_notification_enabled}
        onChange={(value) => bind(ctx, "stream_end_notification_enabled").save(value)}
      />
      <FieldRow label="通知测试" description="检查系统是否已允许录播宝发送桌面通知">
        <Button type="button" variant="outline" size="sm" disabled={off || testingNotify} onClick={() => void sendTest()}>
          {testingNotify ? <Loader2 className="animate-spin" aria-hidden /> : <Bell aria-hidden />}
          发送测试通知
        </Button>
      </FieldRow>
    </SettingsCard>
  );
}
