//! 应用内自动更新：检查 xiaofany.com 的 Tauri 升级接口，下载并校验签名，收尾录制后安装、重启。
//!
//! - 接口和公钥在 `tauri.conf.json` 的 `plugins.updater`。公钥还是占位符时（开发构建、没配
//!   公钥的构建）一律报「未配置」，不发请求。
//! - 查接口、下载、换备用线路和核对签名用各软件共用的 [`kit_update`]：先 xiaofany.com，它连不上、
//!   超时或返回错误时再用 GitHub Release 上的静态清单 `latest.json`。xiaofany.com 回答「没有更新」
//!   （204）时就此为止，灰度不会被兜底绕过。下载失败时到 GitHub 找同一个版本；签名不符不换线路。
//! - 发给 xiaofany.com 的请求带 `X-Client-Id`（本机随机生成，存在应用数据目录的 `client-id`），
//!   服务端据此灰度；发给 GitHub 和下载服务器的不带。
//! - 下载在「下载并安装」时进行，早于停止录制（[`install_update`] 只用下载好的安装包），所以
//!   换线路不会发生在录制收尾之后。签名在下载完成时、停止录制前、安装时各核对一次。
//! - 安装前与退出相同地收尾（[`crate::scheduler::tauri_glue::finish_before_update`]）：停止调度和
//!   全部录制、等文件收尾。Windows 的 NSIS 安装器会结束应用，所以必须先收尾。是否有录制由
//!   前端先确认。
//! - Linux 只有 AppImage 能就地更新；deb 等其他安装方式只提示到官网下载。
//! - 调试构建可以用环境变量 `LUBOBAO_UPDATER_ENDPOINT` 换成本地测试服务器（逗号分隔可写多个，
//!   按顺序尝试，用来测兜底）。

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kit_update::{ErrorKind, Found, Options, Package};
use serde::Serialize;
use tauri::{Emitter, Manager};

use super::quit;

/// `tauri.conf.json` 里 `plugins.updater.pubkey` 的占位符。发布前由 release.yml 检查已换成真实公钥。
pub const PUBKEY_PLACEHOLDER: &str = "LUBOBAO_UPDATER_PUBKEY_NOT_SET";
/// 下载进度事件，载荷见 [`Progress`]。
pub const PROGRESS_EVENT: &str = "update-progress";
/// 调试构建中覆盖升级接口的环境变量。
const ENDPOINT_ENV: &str = "LUBOBAO_UPDATER_ENDPOINT";
const CLIENT_ID_FILE: &str = "client-id";
/// 每个接口的检查时限（逐个接口分别计时）。下载不设总时限（安装包可能很大），只看多久收不到数据。
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateErrorKind {
    /// 这个构建没有配置更新公钥。
    NotConfigured,
    /// 连不上更新服务器、下载中断、服务器返回的数据无效。
    Network,
    /// 签名校验失败，已拒绝安装。
    Signature,
    /// 当前系统、架构或安装方式不支持应用内更新。
    Unsupported,
    /// 正在下载、安装或退出。
    Busy,
    /// 还没有检查或下载。
    NotReady,
    /// 安装失败。
    Install,
    /// 用户取消了下载。
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateError {
    pub kind: UpdateErrorKind,
    pub message: String,
}

impl UpdateError {
    fn new(kind: UpdateErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
}

impl From<kit_update::Error> for UpdateError {
    fn from(error: kit_update::Error) -> Self {
        let kind = match error.kind {
            ErrorKind::NotConfigured => UpdateErrorKind::NotConfigured,
            ErrorKind::Network => UpdateErrorKind::Network,
            ErrorKind::Signature => UpdateErrorKind::Signature,
            ErrorKind::Unsupported => UpdateErrorKind::Unsupported,
            ErrorKind::Other => UpdateErrorKind::Install,
        };
        Self::new(kind, error.message)
    }
}

/// 发现的新版本。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    /// 更新说明（纯文本或简单的 Markdown）。
    pub notes: Option<String>,
    /// RFC 3339。
    pub pub_date: Option<String>,
    /// 服务端标记的强制更新（最新版要求强制升级，或当前版本低于最低可用版本）。只用来醒目提示。
    pub mandatory: bool,
}

/// 安装方式：`auto` 可以应用内下载安装；`manual` 只能到官网下载（Linux 的 deb 等）；`renew`
/// 表示这个版本在更新有效期之后发布，续费后才提供下载。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallMode {
    Auto,
    Manual,
    Renew,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum UpdateCheck {
    #[serde(rename_all = "camelCase")]
    UpToDate { current_version: String },
    #[serde(rename_all = "camelCase")]
    Available {
        update: UpdateInfo,
        install: InstallMode,
    },
}

/// 下载进度。`total` 为 `None` 时服务器没给长度。`fallback` 为真时已改从备用线路下载，
/// `downloaded` 从 0 重新计数。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub fallback: bool,
}

impl From<kit_update::Progress> for Progress {
    fn from(progress: kit_update::Progress) -> Self {
        Self {
            downloaded: progress.downloaded,
            total: progress.total,
            fallback: progress.fallback,
        }
    }
}

/// 检查到的更新和下载好的安装包（已校验签名）。
#[derive(Default)]
pub struct UpdateState {
    pending: Mutex<Option<Found>>,
    downloaded: Mutex<Option<Package>>,
    download_cancel: Mutex<Option<tokio::sync::watch::Sender<bool>>>,
    busy: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

/// 同一时间只做一件事（检查、下载或安装），结束时自动释放。
struct BusyGuard<'a>(&'a AtomicBool);

impl<'a> BusyGuard<'a> {
    fn take(flag: &'a AtomicBool) -> Result<Self, UpdateError> {
        if flag.swap(true, Ordering::SeqCst) {
            return Err(UpdateError::new(
                UpdateErrorKind::Busy,
                "正在检查或下载更新，请稍候",
            ));
        }
        Ok(Self(flag))
    }
}

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// 在 `setup` 中调用。
pub fn init(app: &tauri::AppHandle) {
    app.manage(UpdateState::default());
}

/// 公钥是否已配置：非空，且不是占位符。
pub fn pubkey_configured(pubkey: Option<&str>) -> bool {
    pubkey
        .map(str::trim)
        .is_some_and(|key| !key.is_empty() && key != PUBKEY_PLACEHOLDER)
}

fn configured_pubkey(app: &tauri::AppHandle) -> Option<String> {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(|value| value.as_str())
        .map(str::to_string)
}

/// 这种安装方式能否就地更新。Linux 上只有 AppImage 可以：xiaofany.com 和 GitHub 的 latest.json
/// 对 linux 都只给 AppImage，deb、rpm 用户要到官网下载（[`download_update`] 拒绝下载）。
fn install_mode() -> InstallMode {
    if cfg!(target_os = "linux") {
        let appimage = tauri::utils::platform::bundle_type()
            == Some(tauri::utils::config::BundleType::AppImage)
            && std::env::var_os("APPIMAGE").is_some();
        if !appimage {
            return InstallMode::Manual;
        }
    }
    InstallMode::Auto
}

/// 客户端 ID：16 字节随机数的十六进制，至少 8 位才算有效（服务端的要求）。
fn valid_client_id(text: &str) -> bool {
    text.len() >= 8 && text.len() <= 64 && text.chars().all(|c| c.is_ascii_hexdigit())
}

fn new_client_id() -> Option<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// 读取或生成本机的客户端 ID，只用于灰度分桶。读写失败时返回 `None`（不带这个头，按全量）。
fn client_id(app: &tauri::AppHandle) -> Option<String> {
    let dir = app.path().app_local_data_dir().ok()?;
    let path = dir.join(CLIENT_ID_FILE);
    if let Ok(text) = fs::read_to_string(&path) {
        let text = text.trim();
        if valid_client_id(text) {
            return Some(text.to_string());
        }
    }
    let id = new_client_id()?;
    fs::create_dir_all(&dir).ok()?;
    fs::write(&path, &id).ok()?;
    Some(id)
}

/// 逗号分隔的接口地址（[`ENDPOINT_ENV`] 的格式），空项忽略。
fn parse_endpoints(list: &str) -> Result<Vec<tauri::Url>, String> {
    list.split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(|item| tauri::Url::parse(item).map_err(|error| format!("{item}：{error}")))
        .collect()
}

/// 升级接口，按顺序尝试：`tauri.conf.json` 的 `plugins.updater.endpoints`；调试构建可以用
/// [`ENDPOINT_ENV`] 整个替换。
fn endpoints(app: &tauri::AppHandle) -> Result<Vec<tauri::Url>, UpdateError> {
    let invalid = |source: &str, error: String| {
        UpdateError::new(
            UpdateErrorKind::Network,
            format!("{source} 里的更新地址无效：{error}"),
        )
    };
    let endpoints = if cfg!(debug_assertions)
        && let Ok(list) = std::env::var(ENDPOINT_ENV)
    {
        parse_endpoints(&list).map_err(|error| invalid(ENDPOINT_ENV, error))?
    } else {
        let configured = app
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|config| config.get("endpoints"))
            .and_then(|value| value.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str())
                    .collect::<Vec<_>>()
                    .join(",")
            })
            .unwrap_or_default();
        parse_endpoints(&configured).map_err(|error| invalid("tauri.conf.json", error))?
    };
    if endpoints.is_empty() {
        return Err(invalid("tauri.conf.json", "没有填写".into()));
    }
    Ok(endpoints)
}

fn ensure_pubkey(app: &tauri::AppHandle) -> Result<(), UpdateError> {
    if pubkey_configured(configured_pubkey(app).as_deref()) {
        return Ok(());
    }
    Err(UpdateError::new(
        UpdateErrorKind::NotConfigured,
        "这个版本没有配置更新签名公钥，无法应用内更新，请到官网下载新版本",
    ))
}

/// 到哪查、怎么装。调试构建为了本地测试服务器也接受 http，本机地址也收到客户端 ID。
fn options(app: &tauri::AppHandle) -> Result<Options, UpdateError> {
    ensure_pubkey(app)?;
    let mut options = Options::new(endpoints(app)?);
    options.check_timeout = CHECK_TIMEOUT;
    options.allow_http = cfg!(debug_assertions);
    options.client_id = client_id(app);
    // Windows 上安装器启动后插件直接结束进程，不经过 RunEvent::Exit：先保存窗口大小和位置，
    // 再清掉托盘图标，免得任务栏留下残影。
    if cfg!(windows) {
        let handle = app.clone();
        options.customize = Some(Arc::new(move |builder| {
            let handle = handle.clone();
            builder.on_before_exit(move || {
                use tauri_plugin_window_state::AppHandleExt;
                if let Err(error) = handle.save_window_state(super::window::SAVED_STATE) {
                    log::warn!("录播宝无法保存窗口位置：{error}");
                }
                handle.cleanup_before_exit();
            })
        }));
    }
    Ok(options)
}

fn info_of(app: &tauri::AppHandle, found: &Found) -> UpdateInfo {
    let text = |text: &str| Some(text.to_string()).filter(|text| !text.is_empty());
    UpdateInfo {
        version: found.version().to_string(),
        current_version: app.package_info().version.to_string(),
        notes: text(found.notes()),
        pub_date: text(found.published_at()),
        mandatory: found.mandatory(),
    }
}

fn state(app: &tauri::AppHandle) -> Result<tauri::State<'_, UpdateState>, UpdateError> {
    app.try_state::<UpdateState>()
        .ok_or_else(|| UpdateError::new(UpdateErrorKind::NotReady, "更新模块还没有初始化"))
}

/// 这个更新是否要续费才能用。服务端没给发布时间时无法判断，照常提供。
async fn needs_renewal(app: &tauri::AppHandle, found: &Found) -> bool {
    match found.published_unix() {
        Some(time) => crate::licensing::tauri_glue::needs_renewal(app, time).await,
        None => false,
    }
}

/// 检查更新。发现新版本时记下，供 [`download_update`] 使用。
#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) -> Result<UpdateCheck, UpdateError> {
    let state = state(&app)?;
    let _busy = BusyGuard::take(&state.busy)?;
    let current_version = app.package_info().version.to_string();
    match kit_update::check(&app, &options(&app)?).await? {
        Some(found) => {
            let info = info_of(&app, &found);
            {
                let mut downloaded = lock(&state.downloaded);
                if downloaded
                    .as_ref()
                    .is_some_and(|package| package.version != found.version())
                {
                    *downloaded = None;
                }
            }
            // 要续费的不记下来，[`download_update`] 就没有可下载的。
            if needs_renewal(&app, &found).await {
                *lock(&state.pending) = None;
                *lock(&state.downloaded) = None;
                return Ok(UpdateCheck::Available {
                    update: info,
                    install: InstallMode::Renew,
                });
            }
            *lock(&state.pending) = Some(found);
            Ok(UpdateCheck::Available {
                update: info,
                install: install_mode(),
            })
        }
        None => {
            *lock(&state.pending) = None;
            *lock(&state.downloaded) = None;
            Ok(UpdateCheck::UpToDate { current_version })
        }
    }
}

/// 至少间隔这么久才发一次进度事件。
const PROGRESS_INTERVAL: Duration = Duration::from_millis(150);

/// 下载 [`check_update`] 发现的新版本并校验签名（主线路失败时改走备用线路）。
/// 进度经 [`PROGRESS_EVENT`] 推送。签名不符时丢弃安装包，返回 `signature` 错误。
#[tauri::command]
pub async fn download_update(app: tauri::AppHandle) -> Result<(), UpdateError> {
    if install_mode() == InstallMode::Manual {
        return Err(UpdateError::new(
            UpdateErrorKind::Unsupported,
            "当前安装方式不支持应用内更新，请到官网下载新版本",
        ));
    }
    let state = state(&app)?;
    let _busy = BusyGuard::take(&state.busy)?;
    let found = lock(&state.pending)
        .clone()
        .ok_or_else(|| UpdateError::new(UpdateErrorKind::NotReady, "请先检查更新"))?;
    if lock(&state.downloaded)
        .as_ref()
        .is_some_and(|package| package.version == found.version())
    {
        return Ok(());
    }
    let (cancel_tx, mut cancel_rx) = tokio::sync::watch::channel(false);
    *lock(&state.download_cancel) = Some(cancel_tx);
    struct CancelGuard<'a>(&'a Mutex<Option<tokio::sync::watch::Sender<bool>>>);
    impl Drop for CancelGuard<'_> {
        fn drop(&mut self) {
            *lock(self.0) = None;
        }
    }
    let _cancel_guard = CancelGuard(&state.download_cancel);
    let mut last = Instant::now() - PROGRESS_INTERVAL;
    let handle = app.clone();
    let options = options(&app)?;
    let download = kit_update::download(&app, &options, &found, move |progress| {
        let progress = Progress::from(progress);
        let done = progress
            .total
            .is_some_and(|total| progress.downloaded >= total);
        // 换线路的那一下总是发出，界面立即显示提示。
        let switched = progress.fallback && progress.downloaded == 0;
        if done || switched || last.elapsed() >= PROGRESS_INTERVAL {
            last = Instant::now();
            let _ = handle.emit(PROGRESS_EVENT, progress);
        }
    });
    // 取消时丢掉下载，连接随即断开。
    let package = tokio::select! {
        result = download => result?,
        _ = cancel_rx.changed() => {
            return Err(UpdateError::new(UpdateErrorKind::Cancelled, "已取消下载"));
        }
    };
    *lock(&state.downloaded) = Some(package);
    Ok(())
}

/// 取消正在进行的更新包下载。
#[tauri::command]
pub fn cancel_update_download(app: tauri::AppHandle) {
    if let Ok(state) = state(&app)
        && let Some(tx) = lock(&state.download_cancel).as_ref()
    {
        let _ = tx.send(true);
    }
}

/// 安装下载好的更新：与退出相同地停止调度和全部录制、等文件收尾，再安装并重启。Windows 上
/// 安装器启动后进程随即结束，安装器装完再打开新版本。
///
/// 前端在有录制时先确认。正在退出时拒绝。安装失败时录制已经停止，返回 `install` 错误，由前端
/// 提示重启。
#[tauri::command]
pub async fn install_update(app: tauri::AppHandle) -> Result<(), UpdateError> {
    let state = state(&app)?;
    let _busy = BusyGuard::take(&state.busy)?;
    let found = lock(&state.pending)
        .clone()
        .ok_or_else(|| UpdateError::new(UpdateErrorKind::NotReady, "请先检查更新"))?;
    let package = match lock(&state.downloaded).take() {
        Some(package) if package.version == found.version() => package,
        _ => {
            return Err(UpdateError::new(UpdateErrorKind::NotReady, "请先下载更新"));
        }
    };
    // 安装前再校验一次（install 内部也会校验）：签名不符时还没停止录制。
    found.verify(&package)?;
    // 在主线程上判断并进入收尾，与退出入口（也都在主线程）不会交错。
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let idle = quit::phase(&handle) == quit::QuitPhase::Idle;
        if idle {
            quit::begin_update(&handle);
        }
        let _ = sender.send(idle);
    });
    if !receiver.await.unwrap_or(false) {
        *lock(&state.downloaded) = Some(package);
        return Err(UpdateError::new(
            UpdateErrorKind::Busy,
            "正在退出录播宝，暂时不能安装更新",
        ));
    }
    if let Some(code) = crate::scheduler::tauri_glue::finish_before_update(&app).await {
        // 收尾期间有退出请求（注销、关机等）：放弃安装，照常退出。
        app.exit(code);
        return Err(UpdateError::new(
            UpdateErrorKind::Busy,
            "录播宝正在退出，已取消安装更新",
        ));
    }
    // Windows：启动安装器后插件调用 `std::process::exit`，不会返回。
    let installed = tauri::async_runtime::spawn_blocking(move || found.install(&package)).await;
    let reason = match installed {
        Ok(Ok(())) => {
            app.request_restart();
            return Ok(());
        }
        Ok(Err(error)) => error.message,
        Err(error) => format!("安装失败：{error}"),
    };
    // 调度已经停止、无法恢复：显示窗口，前端只给「重启录播宝」。
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        quit::end_update(&handle);
        super::show_main_window(&handle);
    });
    // 前端的标题已经说明「已停止录制，重启后恢复监控」，这里只给原因。
    Err(UpdateError::new(UpdateErrorKind::Install, reason))
}

/// 安装更新失败后重启录播宝。只在录制已经收尾（调度已停止）后允许：重启不经过退出确认和
/// 收尾，不能拿来绕过它们。
#[tauri::command]
pub fn restart_after_failed_update(app: tauri::AppHandle) -> Result<(), UpdateError> {
    if !crate::scheduler::tauri_glue::finished() {
        return Err(UpdateError::new(
            UpdateErrorKind::NotReady,
            "录制还没有收尾，不能直接重启",
        ));
    }
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholder_or_empty_pubkey_is_not_configured() {
        assert!(!pubkey_configured(None));
        assert!(!pubkey_configured(Some("")));
        assert!(!pubkey_configured(Some("  ")));
        assert!(!pubkey_configured(Some(PUBKEY_PLACEHOLDER)));
        assert!(pubkey_configured(Some(
            "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWdu"
        )));
    }

    #[test]
    fn endpoint_lists_keep_their_order_and_skip_empty_items() {
        let list = parse_endpoints(" http://127.0.0.1:1/a , ,https://github.com/o/r/latest.json,")
            .unwrap();
        let list: Vec<_> = list.iter().map(|url| url.as_str()).collect();
        assert_eq!(
            list,
            ["http://127.0.0.1:1/a", "https://github.com/o/r/latest.json"]
        );
        assert!(parse_endpoints("").unwrap().is_empty());
        assert!(parse_endpoints("not a url").is_err());
    }

    #[test]
    fn configured_endpoints_try_xiaofany_before_github() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let endpoints: Vec<_> = conf["plugins"]["updater"]["endpoints"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| tauri::Url::parse(item.as_str().unwrap()).unwrap())
            .collect();
        assert_eq!(endpoints.len(), 2);
        assert_eq!(endpoints[0].host_str(), Some("xiaofany.com"));
        assert_eq!(endpoints[1].host_str(), Some("github.com"));
        assert!(
            endpoints[1]
                .path()
                .ends_with("/releases/latest/download/latest.json")
        );
        assert_eq!(conf["plugins"]["updater"]["requireSignedVersion"], true);
    }

    #[test]
    fn client_ids_are_random_hex_of_at_least_eight_characters() {
        let a = new_client_id().unwrap();
        let b = new_client_id().unwrap();
        assert_eq!(a.len(), 32);
        assert!(valid_client_id(&a));
        assert_ne!(a, b);
        assert!(!valid_client_id("abc"));
        assert!(!valid_client_id("not-hex-at-all"));
        assert!(!valid_client_id(""));
    }

    #[test]
    fn shared_errors_keep_their_kind_and_message() {
        for (kind, expected) in [
            (ErrorKind::NotConfigured, UpdateErrorKind::NotConfigured),
            (ErrorKind::Network, UpdateErrorKind::Network),
            (ErrorKind::Signature, UpdateErrorKind::Signature),
            (ErrorKind::Unsupported, UpdateErrorKind::Unsupported),
            (ErrorKind::Other, UpdateErrorKind::Install),
        ] {
            let message = "原因".to_string();
            let error = UpdateError::from(kit_update::Error { kind, message });
            assert_eq!((error.kind, error.message.as_str()), (expected, "原因"));
        }
    }

    #[test]
    fn check_results_serialize_for_the_frontend() {
        let check = UpdateCheck::Available {
            update: UpdateInfo {
                version: "0.1.1".into(),
                current_version: "0.1.0".into(),
                notes: Some("- 修复".into()),
                pub_date: None,
                mandatory: true,
            },
            install: InstallMode::Manual,
        };
        let json = serde_json::to_value(&check).unwrap();
        assert_eq!(json["status"], "available");
        assert_eq!(json["install"], "manual");
        assert_eq!(json["update"]["currentVersion"], "0.1.0");
        assert_eq!(json["update"]["mandatory"], true);
        let json = serde_json::to_value(UpdateCheck::UpToDate {
            current_version: "0.1.0".into(),
        })
        .unwrap();
        assert_eq!(json["status"], "upToDate");
        assert_eq!(json["currentVersion"], "0.1.0");
        let error =
            serde_json::to_value(UpdateError::new(UpdateErrorKind::NotConfigured, "x")).unwrap();
        assert_eq!(error["kind"], "not_configured");
    }
}
