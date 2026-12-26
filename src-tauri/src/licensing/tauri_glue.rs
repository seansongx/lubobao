//! 授权与 Tauri 之间的胶水：启动、定时核对、事件和命令。

use std::sync::Arc;
use std::time::Duration;

use tauri::{Emitter, Manager, State};

use super::{Config, LicenseError, LicenseManager, LicenseStatus, device, now_secs};

/// 授权状态变化，载荷为 [`LicenseStatus`]。
pub const LICENSE_EVENT: &str = "license-changed";
const TICK: Duration = Duration::from_secs(600);

/// 在 `setup` 中调用：读本地授权，并在后台核对（启动时一次，之后每天一次，没成功的每小时重试）。
pub fn init(app: &tauri::AppHandle) -> tauri::Result<()> {
    let config = Config::new(
        app.path().app_local_data_dir()?,
        app.package_info().version.to_string(),
    );
    let handle = app.clone();
    let manager = Arc::new(LicenseManager::open(
        config,
        now_secs(),
        Box::new(move |status| {
            let _ = handle.emit(LICENSE_EVENT, status);
        }),
    ));
    app.manage(Arc::clone(&manager));
    tauri::async_runtime::spawn(async move {
        loop {
            manager.tick(now_secs()).await;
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

/// 激活时默认填的设备名。
#[tauri::command]
pub async fn get_device_name() -> String {
    tauri::async_runtime::spawn_blocking(device::device_name)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn activate_license(
    licenses: Licenses<'_>,
    code: String,
    device_name: String,
) -> Result<LicenseStatus, LicenseError> {
    licenses.activate(&code, &device_name, now_secs()).await
}

/// 立即联网核对一次。
#[tauri::command]
pub async fn refresh_license(licenses: Licenses<'_>) -> Result<LicenseStatus, LicenseError> {
    licenses.sync(now_secs()).await?;
    Ok(licenses.status(now_secs()))
}

#[tauri::command]
pub async fn deactivate_license(licenses: Licenses<'_>) -> Result<LicenseStatus, LicenseError> {
    licenses.deactivate(now_secs()).await
}
