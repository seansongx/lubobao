//! 授权与 Tauri 之间的胶水：启动、定时核对、事件和命令。

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{Emitter, Manager, State};

use super::rooms::{Limit, RoomGate, Saved};
use super::{Config, LicenseError, LicenseManager, LicenseStatus, Plan, device, now_secs};
use crate::tasks::{TaskEvent, TaskId, TaskManager};

/// 授权状态变化，载荷为 [`LicenseStatus`]。
pub const LICENSE_EVENT: &str = "license-changed";
/// 因超出数量而暂停（或等下播后暂停）的直播间有变化，载荷为 [`Saved`]。
pub const ROOM_LIMIT_EVENT: &str = "room-limit-changed";
/// 托盘「全部恢复监控」超出数量，请前端提示。载荷为说明文字。
pub const ROOM_LIMIT_PROMPT_EVENT: &str = "room-limit-prompt";
const TICK: Duration = Duration::from_secs(600);

/// 启动后第一次联网核对做完之前，不暂停也不恢复直播间：本地授权过期时，联网续期就能恢复。
static CHECKED: AtomicBool = AtomicBool::new(false);

/// 这个时间（Unix 秒）发布的版本是否要续费才能用。要续费时先联网核对一次：可能刚续过费，
/// 本地还是旧的有效期。
pub async fn needs_renewal(app: &tauri::AppHandle, released_at: i64) -> bool {
    let licenses = Arc::clone(&app.state::<Arc<LicenseManager>>());
    if !licenses.needs_renewal(released_at) {
        return false;
    }
    if licenses.sync(now_secs()).await.is_ok() {
        reconcile(app).await;
    }
    licenses.needs_renewal(released_at)
}

/// 当前的数量上限。
pub fn limit(app: &tauri::AppHandle) -> Limit {
    Limit::from(&app.state::<Arc<LicenseManager>>().status(now_secs()))
}

/// 让直播间符合当前上限。要拿任务锁、写 SQLite，放到阻塞线程里。
async fn reconcile(app: &tauri::AppHandle) {
    let app = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let (Some(tasks), Some(gate)) = (
            app.try_state::<Arc<TaskManager>>(),
            app.try_state::<Arc<RoomGate>>(),
        ) {
            gate.reconcile(&tasks, limit(&app));
        }
    })
    .await;
}

/// 任务事件（任意线程）：等下播后暂停的直播间录完时处理。
pub fn on_task_event(app: &tauri::AppHandle, event: &TaskEvent) {
    let Some(gate) = app.try_state::<Arc<RoomGate>>() else {
        return;
    };
    if gate.on_task_event(event) && CHECKED.load(Ordering::SeqCst) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { reconcile(&app).await });
    }
}

/// 在 `setup` 中调用：读本地授权，并在后台核对（启动时一次，之后每天一次，没成功的每小时重试）。
pub fn init(app: &tauri::AppHandle) -> tauri::Result<()> {
    let dir = app.path().app_local_data_dir()?;
    let handle = app.clone();
    app.manage(Arc::new(RoomGate::open(
        &dir,
        Box::new(move |saved| {
            let _ = handle.emit(ROOM_LIMIT_EVENT, saved);
        }),
    )));
    let config = Config::new(dir, app.package_info().version.to_string());
    let handle = app.clone();
    let manager = Arc::new(LicenseManager::open(
        config,
        now_secs(),
        Box::new(move |status| {
            let _ = handle.emit(LICENSE_EVENT, status);
        }),
    ));
    app.manage(Arc::clone(&manager));
    // 没有内置公钥的构建不限制数量，留到以后有授权的版本再判断。
    if manager.status(now_secs()).plan != Plan::NotConfigured
        && let Some(tasks) = app.try_state::<Arc<TaskManager>>()
    {
        app.state::<Arc<RoomGate>>().decide_intro(&tasks);
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            manager.tick(now_secs()).await;
            CHECKED.store(true, Ordering::SeqCst);
            reconcile(&handle).await;
            tokio::time::sleep(TICK).await;
        }
    });
    Ok(())
}

type Licenses<'a> = State<'a, Arc<LicenseManager>>;

#[tauri::command]
pub fn get_license_status(licenses: Licenses<'_>) -> LicenseStatus {
    licenses.status(now_secs())
}

/// 因超出数量而暂停、或等下播后暂停的直播间。
#[tauri::command]
pub fn get_room_limit(gate: State<'_, Arc<RoomGate>>) -> Saved {
    gate.saved()
}

/// 关掉老用户说明页，或在授权页改了保留的直播间。`keep` 为空表示没有选，保持原样。
#[tauri::command]
pub async fn finish_license_intro(
    app: tauri::AppHandle,
    keep: Option<Vec<TaskId>>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Arc<RoomGate>>()
            .finish_intro(&app.state::<Arc<TaskManager>>(), keep.as_deref());
    })
    .await
    .map_err(|error| error.to_string())
}

/// 激活时默认填的设备名。
#[tauri::command]
pub async fn get_device_name() -> String {
    tauri::async_runtime::spawn_blocking(device::device_name)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn activate_license(
    app: tauri::AppHandle,
    licenses: Licenses<'_>,
    code: String,
    device_name: String,
) -> Result<LicenseStatus, LicenseError> {
    let result = licenses.activate(&code, &device_name, now_secs()).await;
    reconcile(&app).await;
    result
}

#[tauri::command]
pub async fn submit_feedback(
    licenses: Licenses<'_>,
    content: String,
    contact: String,
) -> Result<(), LicenseError> {
    licenses.submit_feedback(&content, &contact).await
}

/// 立即联网核对一次。
#[tauri::command]
pub async fn refresh_license(
    app: tauri::AppHandle,
    licenses: Licenses<'_>,
) -> Result<LicenseStatus, LicenseError> {
    let result = licenses.sync(now_secs()).await;
    reconcile(&app).await;
    result?;
    Ok(licenses.status(now_secs()))
}

#[tauri::command]
pub async fn deactivate_license(
    app: tauri::AppHandle,
    licenses: Licenses<'_>,
) -> Result<LicenseStatus, LicenseError> {
    let result = licenses.deactivate(now_secs()).await;
    reconcile(&app).await;
    result
}
