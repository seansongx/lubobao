//! 授权：激活、续期、试用和解绑，以及据此得出的当前档位。规则见 `docs/specs/licensing.md`。
//!
//! 只属于桌面端：`lubobao-core` 和命令行版没有授权。代码开源，不做防破解。
//!
//! - 授权文件由 xiaofany.com 签发，原样存在应用数据目录的 `license`，用内置公钥离线验证
//!   （[`token`]）。
//! - 只有服务端明确说授权无效时才删除本地文件（[`REVOKING_CODES`]）。断网、5xx、429 时什么都不变；
//!   文件过期也不删，因为过期的文件仍能续期。
//! - 没有内置公钥的构建（[`PUBLIC_KEYS`] 为空）视为没有配置授权，不发请求。

mod client;
mod device;
pub mod rooms;
pub mod tauri_glue;
mod token;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use client::{Client, Failure, Issued};
use token::{Invalid, LicenseKind, Payload, PublicKey};

/// 在 xiaofany.com 上的软件标识。
const PRODUCT: &str = "lubobao";
const API_BASE: &str = "https://xiaofany.com";
/// 授权签名公钥（后台「激活码」页显示的 base64）。换密钥时新旧两把同时保留一段时间。
const PUBLIC_KEYS: &[&str] = &["HLbXZkkIN5hXfVoH3soSI1cSsIZcyurWqUd4eE2cowU="];
/// 调试构建用来换成本地服务的环境变量，公钥要和那个服务的签名密钥对应。
const API_BASE_ENV: &str = "LUBOBAO_API_BASE";
const PUBLIC_KEY_ENV: &str = "LUBOBAO_LICENSE_PUBKEY";
/// 本版本的发布时间（Unix 秒），由 release.yml 在推送 `v*` 标签的构建里设置，编译进程序。自行编译
/// 的没有，不受更新有效期限制。调试构建也可以在运行时设置。
const RELEASED_AT_ENV: &str = "LUBOBAO_RELEASED_AT";
const RELEASED_AT: Option<&str> = option_env!("LUBOBAO_RELEASED_AT");

const LICENSE_FILE: &str = "license";
const STATE_FILE: &str = "license-state.json";

/// 收到这些错误码时删除本地授权文件，其他失败一律保留。
const REVOKING_CODES: &[&str] = &[
    "license_revoked",
    "device_unbound",
    "invalid_license",
    "trial_expired",
];

/// 反馈内容的字数上限，按 UTF-16 计，与服务端和界面一致。
const FEEDBACK_MAX: usize = 1000;
const HOUR: i64 = 3600;
const DAY: i64 = 86400;
/// 免费版最多自动录制几个直播间。
const FREE_ROOMS: u32 = 3;
/// 续期或申请试用没成功时，过多久再试。
const RETRY_AFTER: i64 = HOUR;

pub fn now_secs() -> i64 {
    lubobao_core::tasks::now_ms() / 1000
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Plan {
    /// 这个构建没有内置公钥（正式公钥还没填），不做任何限制。
    NotConfigured,
    Licensed,
    Trial,
    Free,
}

/// 为什么是免费版。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FreeReason {
    /// 还没有得到过服务端的答复（例如第一次启动就断网），是否能试用未知。
    Undetermined,
    /// 没有授权，试用也已结束。
    NoLicense,
    /// 授权文件过期，需要联网续期。
    Expired,
    /// 系统时间被调早了，需要联网核对。
    ClockChanged,
    /// 授权文件是用新密钥签的，需要更新软件。
    UnknownKey,
    /// 本版本在更新有效期之后发布，需要续费或装回旧版。
    UpdatesExpired,
}

/// 给界面显示的授权状态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseStatus {
    pub plan: Plan,
    pub free_reason: Option<FreeReason>,
    /// 授权文件或试用的到期时间（Unix 秒）。
    pub expires_at: Option<i64>,
    /// 更新有效期（Unix 秒），没有表示不限。
    pub updates_until: Option<i64>,
    /// 最多自动录制几个直播间，没有表示不限。
    pub room_limit: Option<u32>,
    pub code_tail: Option<String>,
    pub devices: Option<u32>,
    pub max_devices: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LicenseError {
    /// 服务端的错误码，或 `unavailable`、`rate_limited`、`invalid_input`、`not_configured`、
    ///`no_license`、`storage`、`clock`。
    pub code: String,
    pub message: String,
}

impl LicenseError {
    fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

impl From<Failure> for LicenseError {
    fn from(failure: Failure) -> Self {
        match failure {
            Failure::Rejected { code, message } => Self { code, message },
            Failure::Unavailable { code, message } => Self {
                code: code.into(),
                message,
            },
        }
    }
}

/// 除授权文件外要记住的状态。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Memory {
    /// 软件运行时见过的最晚时间，用来发现系统时间被调早。
    last_seen: i64,
    /// 服务端是否答复过这台设备能不能试用。
    settled: bool,
}

enum Stored {
    None,
    Valid {
        token: String,
        payload: Payload,
    },
    /// 本地有文件但不能用。
    Unusable(Invalid),
}

struct State {
    stored: Stored,
    memory: Memory,
    clock_changed: bool,
    devices: Option<u32>,
    /// 下次联网核对的时间。启动时为 0，立即核对。
    next_sync: i64,
    /// 上次通知出去的状态。
    announced: Option<LicenseStatus>,
}

pub struct Config {
    pub base: String,
    keys: Vec<PublicKey>,
    pub dir: PathBuf,
    pub app_version: String,
    released_at: Option<i64>,
}

impl Config {
    pub fn new(dir: PathBuf, app_version: String) -> Self {
        let from_env = |name: &str| {
            cfg!(debug_assertions)
                .then(|| std::env::var(name).ok())
                .flatten()
        };
        let keys = match from_env(PUBLIC_KEY_ENV) {
            Some(key) => PublicKey::parse(&key).into_iter().collect(),
            None => PUBLIC_KEYS
                .iter()
                .filter_map(|key| PublicKey::parse(key))
                .collect(),
        };
        Self {
            base: from_env(API_BASE_ENV).unwrap_or_else(|| API_BASE.into()),
            keys,
            dir,
            app_version,
            released_at: from_env(RELEASED_AT_ENV)
                .as_deref()
                .or(RELEASED_AT)
                .and_then(|text| text.trim().parse().ok()),
        }
    }
}

type Listener = Box<dyn Fn(&LicenseStatus) + Send + Sync>;

pub struct LicenseManager {
    config: Config,
    device: Option<String>,
    client: Client,
    state: Mutex<State>,
    /// 同一时间只做一件联网的事，免得续期的结果盖掉刚激活的授权。
    network: tokio::sync::Mutex<()>,
    listener: Listener,
}

impl LicenseManager {
    pub fn open(config: Config, now: i64, listener: Listener) -> Self {
        let device = device::device_id(&config.dir);
        Self::with_device(config, device, now, listener)
    }

    fn with_device(config: Config, device: Option<String>, now: i64, listener: Listener) -> Self {
        let mut memory: Memory = fs::read(config.dir.join(STATE_FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let clock_changed = now < memory.last_seen - DAY;
        memory.last_seen = memory.last_seen.max(now);
        let stored = match fs::read_to_string(config.dir.join(LICENSE_FILE)) {
            Ok(text) => {
                let token = text.trim().to_string();
                match token::verify(
                    &token,
                    &config.keys,
                    PRODUCT,
                    device.as_deref().unwrap_or_default(),
                ) {
                    Ok(payload) => Stored::Valid { token, payload },
                    Err(invalid) => Stored::Unusable(invalid),
                }
            }
            Err(_) => Stored::None,
        };
        let manager = Self {
            client: Client::new(&config.base),
            config,
            device,
            state: Mutex::new(State {
                stored,
                memory,
                clock_changed,
                devices: None,
                next_sync: 0,
                announced: None,
            }),
            network: tokio::sync::Mutex::new(()),
            listener,
        };
        if manager.configured() {
            manager.save_memory();
        }
        manager
    }

    fn configured(&self) -> bool {
        !self.config.keys.is_empty() && self.device.is_some()
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub fn status(&self, now: i64) -> LicenseStatus {
        let state = self.lock();
        self.status_of(&state, now)
    }

    fn status_of(&self, state: &State, now: i64) -> LicenseStatus {
        let payload = match &state.stored {
            Stored::Valid { payload, .. } => Some(payload),
            _ => None,
        };
        let (plan, free_reason) = if !self.configured() {
            (Plan::NotConfigured, None)
        } else {
            match (&state.stored, payload) {
                (_, Some(_)) if state.clock_changed => (Plan::Free, Some(FreeReason::ClockChanged)),
                (_, Some(payload)) if now >= payload.exp => (Plan::Free, Some(FreeReason::Expired)),
                // 试用文件没有更新有效期，不受影响。
                (_, Some(payload))
                    if self
                        .config
                        .released_at
                        .is_some_and(|at| released_after(payload, at)) =>
                {
                    (Plan::Free, Some(FreeReason::UpdatesExpired))
                }
                (_, Some(payload)) => match payload.kind {
                    LicenseKind::License => (Plan::Licensed, None),
                    LicenseKind::Trial => (Plan::Trial, None),
                },
                (Stored::Unusable(Invalid::UnknownKey), _) => {
                    (Plan::Free, Some(FreeReason::UnknownKey))
                }
                _ if state.memory.settled => (Plan::Free, Some(FreeReason::NoLicense)),
                _ => (Plan::Free, Some(FreeReason::Undetermined)),
            }
        };
        LicenseStatus {
            plan,
            free_reason,
            expires_at: payload.map(|payload| payload.exp),
            updates_until: payload.and_then(|payload| payload.updates_until),
            room_limit: match plan {
                Plan::NotConfigured | Plan::Trial => None,
                Plan::Licensed => payload.and_then(|payload| payload.max_rooms),
                Plan::Free => Some(FREE_ROOMS),
            },
            code_tail: payload.and_then(|payload| payload.tail.clone()),
            devices: state.devices,
            max_devices: payload.and_then(|payload| payload.max_devices),
        }
    }

    /// `released_at`（Unix 秒）发布的版本是否超出了更新有效期，要续费才能用。没有正式授权时
    /// 不限：试用和免费版可以随意更新。
    pub fn needs_renewal(&self, released_at: i64) -> bool {
        match &self.lock().stored {
            Stored::Valid { payload, .. } => released_after(payload, released_at),
            _ => false,
        }
    }

    /// 状态与上次通知的不同（包括单纯因为时间到了）时通知监听者。
    fn announce(&self, now: i64) {
        let status = {
            let mut state = self.lock();
            let status = self.status_of(&state, now);
            if state.announced.as_ref() == Some(&status) {
                return;
            }
            state.announced = Some(status.clone());
            status
        };
        (self.listener)(&status);
    }

    /// 定时调用：记下当前时间，到了该核对的时候联网核对。
    pub async fn tick(&self, now: i64) {
        if !self.configured() {
            return;
        }
        let due = {
            let mut state = self.lock();
            if now < state.memory.last_seen - DAY {
                state.clock_changed = true;
            }
            state.memory.last_seen = state.memory.last_seen.max(now);
            // 系统时间往回跳时，原来定的时间会变得很远。
            now >= state.next_sync || state.next_sync - now > 7 * DAY || state.clock_changed
        };
        self.save_memory();
        self.announce(now);
        if due && let Err(error) = self.sync(now).await {
            log::warn!(
                "录播宝核对授权没有成功（{}）：{}",
                error.code,
                error.message
            );
        }
    }

    /// 联网核对：有授权文件就续期，没有就申请试用（同一台设备重复申请得到同一个到期时间）。
    pub async fn sync(&self, now: i64) -> Result<(), LicenseError> {
        self.ensure_configured()?;
        let _network = self.network.lock().await;
        self.lock().next_sync = now + RETRY_AFTER;
        let result = self.sync_locked(now).await;
        self.announce(now);
        result
    }

    async fn sync_locked(&self, now: i64) -> Result<(), LicenseError> {
        let token = {
            let state = self.lock();
            match &state.stored {
                Stored::Valid { token, .. } => Some(token.clone()),
                // 更新软件后就能用，不能拿试用的文件盖掉它。
                Stored::Unusable(Invalid::UnknownKey) => return Ok(()),
                _ => None,
            }
        };
        if let Some(token) = token {
            let mut body = self.client_info();
            body.insert("license".into(), token.into());
            match self.client.issue("refresh", &body).await {
                Ok(issued) => return self.accept(issued, now),
                Err(failure) => {
                    if !self.drop_if_revoked(&failure) {
                        return Err(failure.into());
                    }
                }
            }
        }
        self.request_trial(now).await
    }

    async fn request_trial(&self, now: i64) -> Result<(), LicenseError> {
        let mut body = self.client_info();
        body.insert("deviceId".into(), self.device.clone().into());
        match self.client.issue("trial", &body).await {
            Ok(issued) => self.accept(issued, now),
            Err(Failure::Rejected { code, .. })
                if code == "trial_expired" || code == "trial_unavailable" =>
            {
                {
                    let mut state = self.lock();
                    state.memory.settled = true;
                    state.next_sync = now + DAY;
                    self.clock_verified(&mut state, now);
                }
                self.save_memory();
                Ok(())
            }
            Err(failure) => Err(failure.into()),
        }
    }

    /// 用激活码激活本机。失败时原来的试用或授权不变。
    pub async fn activate(
        &self,
        code: &str,
        device_name: &str,
        now: i64,
    ) -> Result<LicenseStatus, LicenseError> {
        self.ensure_configured()?;
        let _network = self.network.lock().await;
        let mut body = self.client_info();
        body.insert("deviceId".into(), self.device.clone().into());
        body.insert("deviceName".into(), device_name.trim().into());
        body.insert("code".into(), code.trim().into());
        let issued = self.client.issue("activate", &body).await?;
        let result = self.accept(issued, now);
        self.announce(now);
        result.map(|()| self.status(now))
    }

    /// 解绑本机。服务端确认后才删除本地文件，随后回到试用（还没到期的话）或免费版。
    pub async fn deactivate(&self, now: i64) -> Result<LicenseStatus, LicenseError> {
        self.ensure_configured()?;
        let _network = self.network.lock().await;
        let token = match &self.lock().stored {
            Stored::Valid { token, payload } if payload.kind == LicenseKind::License => {
                token.clone()
            }
            _ => return Err(LicenseError::new("no_license", "本机没有激活")),
        };
        let mut body = Map::new();
        body.insert("product".into(), PRODUCT.into());
        body.insert("license".into(), token.into());
        match self.client.post("licenses/deactivate", &body).await {
            Ok(_) => self.drop_license(),
            Err(failure) => {
                if !self.drop_if_revoked(&failure) {
                    return Err(failure.into());
                }
            }
        }
        if let Err(error) = self.request_trial(now).await {
            log::warn!("录播宝解绑后查询试用没有成功：{}", error.message);
        }
        self.announce(now);
        Ok(self.status(now))
    }

    /// 提交反馈。没有内置公钥的构建也能用；有本地授权文件时附上，方便对应到激活码。
    pub async fn submit_feedback(&self, content: &str, contact: &str) -> Result<(), LicenseError> {
        let content = content.trim();
        let length = content.encode_utf16().count();
        if length == 0 || length > FEEDBACK_MAX {
            return Err(LicenseError::new(
                "invalid_input",
                "反馈内容要在 1 到 1000 字之间",
            ));
        }
        let mut body = self.client_info();
        body.insert("content".into(), content.into());
        body.insert("contact".into(), contact.trim().into());
        if let Stored::Valid { token, .. } = &self.lock().stored {
            body.insert("license".into(), token.clone().into());
        }
        self.client.post("feedback", &body).await?;
        Ok(())
    }

    fn ensure_configured(&self) -> Result<(), LicenseError> {
        if self.configured() {
            return Ok(());
        }
        Err(LicenseError::new(
            "not_configured",
            "这个版本没有配置授权，请从官网下载安装包",
        ))
    }

    fn client_info(&self) -> Map<String, Value> {
        let platform = if cfg!(windows) {
            "win"
        } else if cfg!(target_os = "macos") {
            "mac"
        } else {
            "linux"
        };
        let mut info = Map::new();
        info.insert("product".into(), PRODUCT.into());
        info.insert("platform".into(), platform.into());
        info.insert("osVersion".into(), device::os_version().into());
        info.insert("appVersion".into(), self.config.app_version.clone().into());
        info
    }

    /// 收下服务端签发的授权文件：先在本地验证，再存盘。
    fn accept(&self, issued: Issued, now: i64) -> Result<(), LicenseError> {
        let device = self.device.as_deref().unwrap_or_default();
        let payload = match token::verify(&issued.license, &self.config.keys, PRODUCT, device) {
            Ok(payload) => payload,
            Err(Invalid::UnknownKey) => {
                return Err(LicenseError::new(
                    "unknown_key",
                    "当前版本无法识别新的授权文件，请更新录播宝",
                ));
            }
            Err(_) => {
                return Err(LicenseError::new(
                    "unavailable",
                    "授权服务器返回的授权文件无效，请稍后再试",
                ));
            }
        };
        let saved = write_atomic(
            &self.config.dir.join(LICENSE_FILE),
            issued.license.as_bytes(),
        );
        // 刚签发的文件在本机看来已经过期或还没签发，说明本机时间不对。
        let clock_wrong = now >= payload.exp || payload.iat > now + DAY;
        {
            let mut state = self.lock();
            state.stored = Stored::Valid {
                token: issued.license,
                payload,
            };
            state.devices = issued.devices;
            state.memory.settled = true;
            state.next_sync = now + issued.refresh_after.unwrap_or(DAY).clamp(HOUR, 7 * DAY);
            if clock_wrong {
                state.clock_changed = true;
            } else {
                self.clock_verified(&mut state, now);
            }
        }
        self.save_memory();
        if let Err(error) = saved {
            log::error!("录播宝无法保存授权文件：{error}");
            return Err(LicenseError::new(
                "storage",
                "授权已生效，但无法保存到本机，重启后需要重新激活",
            ));
        }
        if clock_wrong {
            return Err(LicenseError::new(
                "clock",
                "系统时间不正确，请校准系统时间后再试",
            ));
        }
        Ok(())
    }

    /// 联网核对过了：以现在的系统时间为准重新开始记。
    fn clock_verified(&self, state: &mut State, now: i64) {
        state.clock_changed = false;
        state.memory.last_seen = now;
    }

    fn drop_if_revoked(&self, failure: &Failure) -> bool {
        let revoked = matches!(failure, Failure::Rejected { code, .. }
            if REVOKING_CODES.contains(&code.as_str()));
        if revoked {
            log::warn!("录播宝的本地授权已失效：{failure:?}");
            self.drop_license();
        }
        revoked
    }

    fn drop_license(&self) {
        if let Err(error) = fs::remove_file(self.config.dir.join(LICENSE_FILE))
            && error.kind() != std::io::ErrorKind::NotFound
        {
            log::error!("录播宝无法删除授权文件：{error}");
        }
        {
            let mut state = self.lock();
            state.stored = Stored::None;
            state.devices = None;
            state.memory.settled = true;
        }
        self.save_memory();
    }

    fn save_memory(&self) {
        let memory = self.lock().memory.clone();
        let saved = serde_json::to_vec(&memory)
            .map_err(std::io::Error::from)
            .and_then(|bytes| write_atomic(&self.config.dir.join(STATE_FILE), &bytes));
        if let Err(error) = saved {
            log::warn!("录播宝无法保存授权状态：{error}");
        }
    }
}

/// 先写临时文件再改名，中途断电不会留下半个文件。
/// 发布时间是否晚于更新有效期；正好相等算在有效期内。
fn released_after(payload: &Payload, released_at: i64) -> bool {
    payload
        .updates_until
        .is_some_and(|until| released_at > until)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let temp = path.with_extension("tmp");
    fs::write(&temp, bytes)?;
    fs::rename(&temp, path)
}

/// 用服务端的签发代码（xiaofany.com 的 `src/lib/license-token.ts`）和一把只用于测试的密钥
/// 生成的样本。
#[cfg(test)]
mod fixture {
    use super::token::PublicKey;

    pub fn fixture(name: &str) -> String {
        let text = include_str!("../../tests/fixtures/license.json");
        let value: serde_json::Value = serde_json::from_str(text).unwrap();
        value[name].as_str().unwrap().to_string()
    }

    pub fn keys() -> Vec<PublicKey> {
        vec![PublicKey::parse(&fixture("publicKey")).unwrap()]
    }
}

#[cfg(test)]
mod tests;
