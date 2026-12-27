//! 应用内自动更新：检查 xiaofany.com 的 Tauri 升级接口，下载并校验签名，收尾录制后安装、重启。
//!
//! - 接口和公钥在 `tauri.conf.json` 的 `plugins.updater`。公钥还是占位符时（开发构建、没配
//!   公钥的构建）一律报「未配置」，不发请求。
//! - 接口按顺序逐个尝试（[`check_endpoints`]）：先 xiaofany.com，它连不上、超时或返回错误时再用
//!   GitHub Release 上的静态清单 `latest.json`。xiaofany.com 回答「没有更新」（204）时就此为止，
//!   灰度不会被兜底绕过。每个接口单独构建 updater：插件的请求头对全部接口生效，没法按接口区分。
//! - 发给 xiaofany.com 的请求带 `X-Client-Id`（本机随机生成，存在应用数据目录的 `client-id`），
//!   服务端据此灰度；发给 GitHub 的不带（[`sends_client_id`]）。
//! - 下载也有兜底（[`download_with_fallback`]）：从 xiaofany.com 拿到的下载地址（dl.xiaofany.cn）
//!   连不上、返回错误状态、超时或中断时，再查排在它后面的接口（GitHub 的 `latest.json`），只有
//!   版本号完全相同才改从那里下载；版本不同就照常报下载失败，不装别的版本。签名不符不换线路。
//!   下载在「下载并安装」时进行，早于停止录制（[`install_update`] 只用下载好的安装包），所以
//!   兜底不会发生在录制收尾之后。
//! - 签名在下载完成时由插件校验（[`tauri_plugin_updater::Update::download`]），安装前再校验
//!   一次；不通过时拒绝安装。
//! - 安装前与退出相同地收尾（[`crate::scheduler::tauri_glue::finish_before_update`]）：停止调度和
//!   全部录制、等文件收尾。Windows 的 NSIS 安装器会结束应用，所以必须先收尾。是否有录制由
//!   前端先确认。
//! - Linux 只有 AppImage 能就地更新；deb 等其他安装方式只提示到官网下载。
//! - 调试构建可以用环境变量 `LUBOBAO_UPDATER_ENDPOINT` 换成本地测试服务器（逗号分隔可写多个，
//!   按顺序尝试，用来测兜底）。

use std::fs;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Emitter, Manager, Runtime};
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};

use super::quit;

/// `tauri.conf.json` 里 `plugins.updater.pubkey` 的占位符。发布前由 release.yml 检查已换成真实公钥。
pub const PUBKEY_PLACEHOLDER: &str = "LUBOBAO_UPDATER_PUBKEY_NOT_SET";
/// 下载进度事件，载荷见 [`Progress`]。
pub const PROGRESS_EVENT: &str = "update-progress";
/// 调试构建中覆盖升级接口的环境变量。
const ENDPOINT_ENV: &str = "LUBOBAO_UPDATER_ENDPOINT";
const CLIENT_ID_FILE: &str = "client-id";
const CLIENT_ID_HEADER: &str = "X-Client-Id";
/// 只有这个域名（及其子域名）的升级接口收到 `X-Client-Id`。
const CLIENT_ID_DOMAIN: &str = "xiaofany.com";
/// 每个接口的检查时限（逐个接口分别计时）。下载不设总时限（安装包可能很大），只靠 [`READ_TIMEOUT`]。
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// 连接建立后多久收不到数据就放弃（检查和下载都适用），免得一直停在「正在检查」。
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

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

/// 插件错误归类：签名相关的一律算签名失败，网络和服务器数据问题算网络错误。
fn classify(error: &UpdaterError) -> UpdateErrorKind {
    match error {
        UpdaterError::Minisign(_)
        | UpdaterError::Base64(_)
        | UpdaterError::SignatureUtf8(_)
        | UpdaterError::SignedVersionMismatch { .. }
        | UpdaterError::MissingSignedVersion => UpdateErrorKind::Signature,
        UpdaterError::Reqwest(_)
        | UpdaterError::Network(_)
        | UpdaterError::ReleaseNotFound
        | UpdaterError::Serialization(_)
        | UpdaterError::Semver(_)
        | UpdaterError::UrlParse(_)
        | UpdaterError::InsecureTransportProtocol
        | UpdaterError::EmptyEndpoints => UpdateErrorKind::Network,
        UpdaterError::UnsupportedOs
        | UpdaterError::UnsupportedArch
        | UpdaterError::TargetNotFound(_)
        | UpdaterError::TargetsNotFound(_)
        | UpdaterError::InvalidUpdaterFormat => UpdateErrorKind::Unsupported,
        _ => UpdateErrorKind::Install,
    }
}

fn describe(kind: UpdateErrorKind, error: &UpdaterError) -> String {
    match kind {
        UpdateErrorKind::Signature => format!("更新包签名校验失败，已拒绝安装：{error}"),
        UpdateErrorKind::Network => match error {
            UpdaterError::ReleaseNotFound => "更新服务器没有返回有效的版本信息，请稍后再试".into(),
            _ => format!("无法连接更新服务器：{error}"),
        },
        UpdateErrorKind::Unsupported => format!("当前系统不支持应用内更新：{error}"),
        _ => format!("安装更新失败：{error}"),
    }
}

impl From<UpdaterError> for UpdateError {
    fn from(error: UpdaterError) -> Self {
        let kind = classify(&error);
        Self::new(kind, describe(kind, &error))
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

/// 检查得到的更新，以及排在给出它的接口之后的接口（下载失败时到这些接口找同一版本）。
#[derive(Clone)]
pub struct Found {
    pub update: Update,
    pub fallbacks: Vec<tauri::Url>,
}

/// 检查到的更新和下载好的安装包（已校验签名）。
#[derive(Default)]
pub struct UpdateState {
    pending: Mutex<Option<Found>>,
    downloaded: Mutex<Option<(String, Vec<u8>)>>,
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

fn configured_pubkey<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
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
fn client_id<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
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
fn endpoints<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<Vec<tauri::Url>, UpdateError> {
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
        return Err(UpdaterError::EmptyEndpoints.into());
    }
    Ok(endpoints)
}

/// 这个接口是否收到 `X-Client-Id`：只有 xiaofany.com 及其子域名（灰度在那里做）；调试构建另外
/// 给本机地址，方便本地测试服务器检查。GitHub 等兜底接口不收。
fn sends_client_id(url: &tauri::Url, debug: bool) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host == CLIENT_ID_DOMAIN || host.ends_with(&format!(".{CLIENT_ID_DOMAIN}")) {
        return true;
    }
    debug
        && (host == "localhost"
            || host
                .trim_start_matches('[')
                .trim_end_matches(']')
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback()))
}

fn ensure_pubkey<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), UpdateError> {
    if pubkey_configured(configured_pubkey(app).as_deref()) {
        return Ok(());
    }
    Err(UpdateError::new(
        UpdateErrorKind::NotConfigured,
        "这个版本没有配置更新签名公钥，无法应用内更新，请到官网下载新版本",
    ))
}

/// 只查一个接口的 updater。时限对每个接口分别生效：检查总时限 `check_timeout`（正式为
/// [`CHECK_TIMEOUT`]）、连接 [`CONNECT_TIMEOUT`]、读 [`READ_TIMEOUT`]。
fn build_updater<R: Runtime>(
    app: &tauri::AppHandle<R>,
    endpoint: tauri::Url,
    client_id: Option<&str>,
    check_timeout: Duration,
) -> Result<tauri_plugin_updater::Updater, UpdateError> {
    let mut builder = app
        .updater_builder()
        .endpoints(vec![endpoint])?
        .timeout(check_timeout)
        // 工作区为平台请求打开了 reqwest 的 gzip，这里关掉自动解压：更新包按原始字节验签，
        // 行为与打开前相同（不发 Accept-Encoding）。
        .configure_client(|client| {
            client
                .no_gzip()
                .connect_timeout(CONNECT_TIMEOUT)
                .read_timeout(READ_TIMEOUT)
        });
    if let Some(id) = client_id {
        builder = builder.header(CLIENT_ID_HEADER, id)?;
    }
    // Windows 上安装器启动后插件直接结束进程，不经过 RunEvent::Exit：先保存窗口大小和位置，
    // 再清掉托盘图标，免得任务栏留下残影。
    #[cfg(windows)]
    {
        let handle = app.clone();
        builder = builder.on_before_exit(move || {
            use tauri_plugin_window_state::AppHandleExt;
            if let Err(error) = handle.save_window_state(super::window::SAVED_STATE) {
                log::warn!("录播宝无法保存窗口位置：{error}");
            }
            handle.cleanup_before_exit();
        });
    }
    Ok(builder.build()?)
}

/// 按顺序查各个接口，第一个给出答复（有更新，或 204 没有更新）的为准；连不上、超时、返回错误
/// 状态或无效数据时换下一个。全部失败时返回最后一个错误，与插件自己的多接口逻辑相同。
async fn check_endpoints<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<Option<Found>, UpdateError> {
    ensure_pubkey(app)?;
    let endpoints = endpoints(app)?;
    check_in_order(app, endpoints, cfg!(debug_assertions), CHECK_TIMEOUT).await
}

/// 本机客户端 ID，只在 `endpoints` 里有接口要收它时才读取（或生成）。
fn client_id_for<R: Runtime>(
    app: &tauri::AppHandle<R>,
    endpoints: &[tauri::Url],
    debug: bool,
) -> Option<String> {
    endpoints
        .iter()
        .any(|endpoint| sends_client_id(endpoint, debug))
        .then(|| client_id(app))
        .flatten()
}

/// 查一个接口。`id` 只发给 [`sends_client_id`] 认可的接口。
async fn check_one<R: Runtime>(
    app: &tauri::AppHandle<R>,
    endpoint: &tauri::Url,
    id: Option<&str>,
    debug: bool,
    check_timeout: Duration,
) -> Result<Option<Update>, UpdateError> {
    let header = id.filter(|_| sends_client_id(endpoint, debug));
    let updater = build_updater(app, endpoint.clone(), header, check_timeout)?;
    Ok(updater.check().await?)
}

/// 按顺序查给定的接口（`check_endpoints` 的核心，公开给 `tests/updater_fallback.rs`）。`debug`
/// 决定本机地址是否收到客户端 ID（`sends_client_id`），`check_timeout` 是每个接口的检查时限。
/// 找到更新时一并返回排在后面的接口，供下载兜底。
pub async fn check_in_order<R: Runtime>(
    app: &tauri::AppHandle<R>,
    endpoints: Vec<tauri::Url>,
    debug: bool,
    check_timeout: Duration,
) -> Result<Option<Found>, UpdateError> {
    let id = client_id_for(app, &endpoints, debug);
    let mut last_error = UpdateError::from(UpdaterError::EmptyEndpoints);
    for (index, endpoint) in endpoints.iter().enumerate() {
        let host = endpoint.host_str().unwrap_or_default();
        match check_one(app, endpoint, id.as_deref(), debug, check_timeout).await {
            Ok(found) => {
                return Ok(found.map(|update| Found {
                    update,
                    fallbacks: endpoints[index + 1..].to_vec(),
                }));
            }
            Err(error) => {
                log::warn!(
                    "录播宝检查更新失败（{host}），换下一个接口：{}",
                    error.message
                );
                last_error = error;
            }
        }
    }
    Err(last_error)
}

fn info_of(update: &Update) -> UpdateInfo {
    UpdateInfo {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        notes: update
            .body
            .as_deref()
            .map(str::trim)
            .filter(|notes| !notes.is_empty())
            .map(str::to_string),
        // 服务端原样给出的 RFC 3339 字符串，不必再格式化插件解析出的时间。
        pub_date: update
            .raw_json
            .get("pub_date")
            .and_then(|value| value.as_str())
            .map(str::to_string),
        mandatory: update
            .raw_json
            .get("mandatory")
            .and_then(|value| value.as_bool())
            .unwrap_or(false),
    }
}

fn state(app: &tauri::AppHandle) -> Result<tauri::State<'_, UpdateState>, UpdateError> {
    app.try_state::<UpdateState>()
        .ok_or_else(|| UpdateError::new(UpdateErrorKind::NotReady, "更新模块还没有初始化"))
}

/// 下载地址必须是 https（调试构建为了本地测试服务器也接受 http）。
fn download_url_allowed(url: &tauri::Url, debug: bool) -> bool {
    url.scheme() == "https" || (debug && url.scheme() == "http")
}

/// 这个更新是否要续费才能用。服务端没给发布时间时无法判断，照常提供。
async fn needs_renewal(app: &tauri::AppHandle, update: &Update) -> bool {
    match update.date {
        Some(date) => crate::licensing::tauri_glue::needs_renewal(app, date.unix_timestamp()).await,
        None => false,
    }
}

/// 整理检查得到的更新，准备下载：地址必须是 https；去掉总时限（只保留读超时）；不把客户端
/// ID 发给下载服务器（dl.xiaofany.cn），它只用于升级接口的灰度。
fn prepare_download(mut update: Update) -> Result<Update, UpdateError> {
    if !download_url_allowed(&update.download_url, cfg!(debug_assertions)) {
        return Err(UpdateError::new(
            UpdateErrorKind::Network,
            format!(
                "更新服务器给出的下载地址不是 https，已拒绝：{}://{}",
                update.download_url.scheme(),
                update.download_url.host_str().unwrap_or_default()
            ),
        ));
    }
    update.timeout = None;
    update.headers.remove(CLIENT_ID_HEADER);
    Ok(update)
}

/// 检查更新。发现新版本时记下，供 [`download_update`] 使用。
#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) -> Result<UpdateCheck, UpdateError> {
    let state = state(&app)?;
    let _busy = BusyGuard::take(&state.busy)?;
    let current_version = app.package_info().version.to_string();
    match check_endpoints(&app).await? {
        Some(Found { update, fallbacks }) => {
            let update = prepare_download(update)?;
            let info = info_of(&update);
            {
                let mut downloaded = lock(&state.downloaded);
                if downloaded
                    .as_ref()
                    .is_some_and(|(version, _)| *version != update.version)
                {
                    *downloaded = None;
                }
            }
            // 要续费的不记下来，[`download_update`] 就没有可下载的。
            if needs_renewal(&app, &update).await {
                *lock(&state.pending) = None;
                *lock(&state.downloaded) = None;
                return Ok(UpdateCheck::Available {
                    update: info,
                    install: InstallMode::Renew,
                });
            }
            *lock(&state.pending) = Some(Found { update, fallbacks });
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

/// 下载一次。每个数据块都回调进度（节流由调用方做）。
async fn download_once<F: FnMut(Progress) + Send>(
    update: &Update,
    fallback: bool,
    on_progress: &mut F,
) -> Result<Vec<u8>, UpdaterError> {
    let mut downloaded = 0u64;
    update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                on_progress(Progress {
                    downloaded,
                    total,
                    fallback,
                });
            },
            || {},
        )
        .await
}

/// 下载失败的错误：网络类（连不上、错误状态、超时、中断）可以换线路，其余（签名不符等）不换。
fn download_error(error: UpdaterError) -> UpdateError {
    let kind = classify(&error);
    if kind == UpdateErrorKind::Network {
        return UpdateError::new(kind, error.to_string());
    }
    UpdateError::new(kind, describe(kind, &error))
}

/// 下载 `found.update` 并校验签名；网络类失败（连不上、错误状态、超时、中断）时，依次到
/// `found.fallbacks` 查同一版本，版本号完全相同才从那里下载。任何一条线路签名不符都立即失败，
/// 不换线路；兜底都不成时报第一次下载的错误。成功时返回实际下载的那份更新（兜底时是备用接口
/// 给的，安装时按它的签名再校验）和安装包。
///
/// `debug` 和 `check_timeout` 的含义同 [`check_in_order`]；公开给 `tests/updater_fallback.rs`。
pub async fn download_with_fallback<R: Runtime, F: FnMut(Progress) + Send>(
    app: &tauri::AppHandle<R>,
    found: Found,
    debug: bool,
    check_timeout: Duration,
    mut on_progress: F,
) -> Result<(Found, Vec<u8>), UpdateError> {
    let Found { update, fallbacks } = found;
    let first_error = match download_once(&update, false, &mut on_progress).await {
        Ok(bytes) => return Ok((Found { update, fallbacks }, bytes)),
        Err(error) => download_error(error),
    };
    if first_error.kind != UpdateErrorKind::Network || fallbacks.is_empty() {
        return Err(first_error);
    }
    log::warn!(
        "录播宝下载更新失败（{}），改从备用线路下载：{}",
        update.download_url.host_str().unwrap_or_default(),
        first_error.message
    );
    // 告诉界面换了线路：进度从 0 重新开始。
    on_progress(Progress {
        downloaded: 0,
        total: None,
        fallback: true,
    });
    let id = client_id_for(app, &fallbacks, debug);
    for (index, endpoint) in fallbacks.iter().enumerate() {
        let host = endpoint.host_str().unwrap_or_default();
        let candidate = match check_one(app, endpoint, id.as_deref(), debug, check_timeout).await {
            Ok(Some(candidate)) if candidate.version == update.version => candidate,
            Ok(Some(candidate)) => {
                log::warn!(
                    "录播宝备用线路（{host}）的版本是 {}，与 {} 不同，不从这里下载",
                    candidate.version,
                    update.version
                );
                continue;
            }
            Ok(None) => {
                log::warn!("录播宝备用线路（{host}）没有版本 {}", update.version);
                continue;
            }
            Err(error) => {
                log::warn!("录播宝检查备用线路失败（{host}）：{}", error.message);
                continue;
            }
        };
        let candidate = match prepare_download(candidate) {
            Ok(candidate) => candidate,
            Err(error) => {
                log::warn!("录播宝备用线路（{host}）不可用：{}", error.message);
                continue;
            }
        };
        match download_once(&candidate, true, &mut on_progress).await {
            Ok(bytes) => {
                let found = Found {
                    update: candidate,
                    fallbacks: fallbacks[index + 1..].to_vec(),
                };
                return Ok((found, bytes));
            }
            Err(error) => {
                let error = download_error(error);
                if error.kind != UpdateErrorKind::Network {
                    return Err(error);
                }
                log::warn!("录播宝从备用线路（{host}）下载失败：{}", error.message);
            }
        }
    }
    Err(first_error)
}

/// 下载 [`check_update`] 发现的新版本并校验签名（主线路失败时改走备用线路，见
/// [`download_with_fallback`]）。进度经 [`PROGRESS_EVENT`] 推送。签名不符时丢弃安装包，返回
/// `signature` 错误。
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
        .is_some_and(|(version, _)| *version == found.update.version)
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
    let download = download_with_fallback(
        &app,
        found,
        cfg!(debug_assertions),
        CHECK_TIMEOUT,
        move |progress: Progress| {
            let done = progress
                .total
                .is_some_and(|total| progress.downloaded >= total);
            // 换线路的那一下总是发出，界面立即显示提示。
            let switched = progress.fallback && progress.downloaded == 0;
            if done || switched || last.elapsed() >= PROGRESS_INTERVAL {
                last = Instant::now();
                let _ = handle.emit(PROGRESS_EVENT, progress);
            }
        },
    );
    let (found, bytes) = tokio::select! {
        result = download => result?,
        _ = cancel_rx.changed() => {
            return Err(UpdateError::new(UpdateErrorKind::Cancelled, "已取消下载"));
        }
    };
    let version = found.update.version.clone();
    // 兜底时换成备用接口给的更新：安装时按它的签名再校验。
    *lock(&state.pending) = Some(found);
    *lock(&state.downloaded) = Some((version, bytes));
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
    let update = lock(&state.pending)
        .clone()
        .ok_or_else(|| UpdateError::new(UpdateErrorKind::NotReady, "请先检查更新"))?
        .update;
    let bytes = match lock(&state.downloaded).take() {
        Some((version, bytes)) if version == update.version => bytes,
        _ => {
            return Err(UpdateError::new(UpdateErrorKind::NotReady, "请先下载更新"));
        }
    };
    // 安装前再校验一次（install 内部也会校验）：签名不符时还没停止录制。
    if let Err(error) = update.verify(&bytes) {
        return Err(error.into());
    }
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
        *lock(&state.downloaded) = Some((update.version.clone(), bytes));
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
    let installed = tauri::async_runtime::spawn_blocking(move || update.install(&bytes)).await;
    let reason = match installed {
        Ok(Ok(())) => {
            app.request_restart();
            return Ok(());
        }
        Ok(Err(error)) => format!("安装失败：{error}"),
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
    fn download_urls_must_use_https_outside_debug_builds() {
        let https = tauri::Url::parse("https://dl.xiaofany.cn/a.exe").unwrap();
        let http = tauri::Url::parse("http://dl.xiaofany.cn/a.exe").unwrap();
        let file = tauri::Url::parse("file:///C:/a.exe").unwrap();
        assert!(download_url_allowed(&https, false));
        assert!(!download_url_allowed(&http, false));
        assert!(download_url_allowed(&http, true));
        assert!(!download_url_allowed(&file, true));
    }

    #[test]
    fn only_xiaofany_endpoints_receive_the_client_id() {
        let url = |text: &str| tauri::Url::parse(text).unwrap();
        let xiaofany =
            url("https://xiaofany.com/api/update/lubobao/tauri/{{target}}/{{arch}}/0.1.0");
        let github =
            url("https://github.com/seansongx/lubobao/releases/latest/download/latest.json");
        assert!(sends_client_id(&xiaofany, false));
        assert!(sends_client_id(&url("https://api.XIAOFANY.com./x"), false));
        assert!(!sends_client_id(&github, false));
        assert!(!sends_client_id(&url("https://notxiaofany.com/x"), false));
        assert!(!sends_client_id(
            &url("https://xiaofany.com.evil.example/x"),
            false
        ));
        // 本机测试服务器只在调试构建里收到。
        for local in [
            "http://127.0.0.1:8080/u",
            "http://localhost/u",
            "http://[::1]/u",
        ] {
            assert!(sends_client_id(&url(local), true), "{local}");
            assert!(!sends_client_id(&url(local), false), "{local}");
        }
        assert!(!sends_client_id(&github, true));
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
        assert!(sends_client_id(&endpoints[0], false));
        assert_eq!(endpoints[1].host_str(), Some("github.com"));
        assert!(
            endpoints[1]
                .path()
                .ends_with("/releases/latest/download/latest.json")
        );
        assert!(!sends_client_id(&endpoints[1], false));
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
    fn signature_problems_are_reported_as_signature_errors() {
        let error = UpdaterError::SignedVersionMismatch {
            signed: "0.1.0".into(),
            announced: "0.1.1".into(),
        };
        assert_eq!(classify(&error), UpdateErrorKind::Signature);
        assert_eq!(
            classify(&UpdaterError::MissingSignedVersion),
            UpdateErrorKind::Signature
        );
        let converted = UpdateError::from(UpdaterError::SignatureUtf8("x".into()));
        assert_eq!(converted.kind, UpdateErrorKind::Signature);
        assert!(converted.message.contains("拒绝安装"));
    }

    #[test]
    fn server_and_network_problems_are_reported_as_network_errors() {
        assert_eq!(
            classify(&UpdaterError::ReleaseNotFound),
            UpdateErrorKind::Network
        );
        assert_eq!(
            classify(&UpdaterError::Network("status 500".into())),
            UpdateErrorKind::Network
        );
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
