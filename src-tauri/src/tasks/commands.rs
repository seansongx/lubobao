//! 任务相关的 Tauri 命令。参数名在前端为 camelCase，例如 `{ input }`、`{ ids, enabled }`。
//!
//! 不带 `async` 的命令在主线程上执行；任务命令要拿任务锁、读写 SQLite，调度线程也在频繁使用
//! 这把锁，所以一律放到阻塞线程里执行，主线程（窗口重绘、托盘菜单）不跟着等。

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Map, Value};
use tauri::{Manager as _, State};

use super::{
    ActivityPage, ActivityQuery, AddTaskInput, CommandError, CommandResult, ErrorKind, TaskId,
    TaskManager, TaskMutation, TaskSnapshot, UpdateTaskInput,
};

use crate::licensing::rooms::{Limit, RoomGate};
use crate::licensing::tauri_glue::limit;

type Manager<'a> = State<'a, Arc<TaskManager>>;

/// 在阻塞线程里执行 `job`。
async fn blocking<T, F>(manager: &Arc<TaskManager>, job: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&TaskManager) -> CommandResult<T> + Send + 'static,
{
    let manager = Arc::clone(manager);
    tauri::async_runtime::spawn_blocking(move || job(&manager))
        .await
        .unwrap_or_else(|error| {
            Err(CommandError::new(
                ErrorKind::Storage,
                format!("任务操作中断：{error}"),
            ))
        })
}

/// 会让自动录制的直播间变多的操作：经过 [`RoomGate`]，超出上限时拒绝。
async fn gated<T, F>(app: &tauri::AppHandle, manager: &Arc<TaskManager>, job: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&RoomGate, &TaskManager, Limit) -> CommandResult<T> + Send + 'static,
{
    let app = app.clone();
    blocking(manager, move |tasks| {
        job(&app.state::<Arc<RoomGate>>(), tasks, limit(&app))
    })
    .await
}

#[tauri::command]
pub async fn list_tasks(manager: Manager<'_>) -> CommandResult<Vec<TaskSnapshot>> {
    blocking(&manager, |tasks| Ok(tasks.list())).await
}

#[tauri::command]
pub async fn add_task(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    input: AddTaskInput,
) -> CommandResult<TaskMutation> {
    let precheck = input.clone();
    gated(&app, &manager, move |gate, tasks, limit| {
        gate.precheck_add(tasks, limit, &precheck)
    })
    .await?;
    let info = manager.resolve_added(&input).await?;
    gated(&app, &manager, move |gate, tasks, limit| {
        gate.add(tasks, limit, input, &info)
    })
    .await
}

#[tauri::command]
pub async fn update_task(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    input: UpdateTaskInput,
) -> CommandResult<TaskMutation> {
    let info = manager.resolve_updated(&input).await?;
    gated(&app, &manager, move |gate, tasks, limit| {
        gate.update(tasks, limit, input, info.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn delete_tasks(manager: Manager<'_>, ids: Vec<TaskId>) -> CommandResult<Vec<TaskId>> {
    blocking(&manager, move |tasks| tasks.delete_tasks(&ids)).await
}

#[tauri::command]
pub async fn set_monitoring(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    ids: Vec<TaskId>,
    enabled: bool,
) -> CommandResult<Vec<TaskSnapshot>> {
    if !enabled {
        return blocking(&manager, move |tasks| tasks.set_monitoring(&ids, false)).await;
    }
    gated(&app, &manager, move |gate, tasks, limit| {
        gate.resume(tasks, limit, &ids)
    })
    .await
}

#[tauri::command]
pub async fn stop_recording(
    manager: Manager<'_>,
    ids: Vec<TaskId>,
) -> CommandResult<Vec<TaskSnapshot>> {
    blocking(&manager, move |tasks| tasks.stop_recording(&ids)).await
}

#[tauri::command]
pub async fn start_recording(
    manager: Manager<'_>,
    ids: Vec<TaskId>,
) -> CommandResult<Vec<TaskSnapshot>> {
    blocking(&manager, move |tasks| tasks.start_recording(&ids)).await
}

#[tauri::command]
pub async fn check_tasks_now(
    manager: Manager<'_>,
    ids: Vec<TaskId>,
) -> CommandResult<Vec<TaskSnapshot>> {
    blocking(&manager, move |tasks| tasks.check_now(&ids)).await
}

#[tauri::command]
pub async fn batch_update_tasks(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    ids: Vec<TaskId>,
    quality: Option<lubobao_core::platforms::Quality>,
    notify_only: Option<bool>,
) -> CommandResult<Vec<TaskSnapshot>> {
    gated(&app, &manager, move |gate, tasks, limit| {
        gate.batch_update(tasks, limit, &ids, quality, notify_only)
    })
    .await
}

#[tauri::command]
pub async fn get_settings(manager: Manager<'_>) -> CommandResult<Map<String, Value>> {
    blocking(&manager, |tasks| Ok(tasks.settings())).await
}

/// 设置的默认值，与 `settings::defaults` 一致（保存目录是本机的默认目录）。
/// 前端“恢复默认值”用它，不在前端另写一份。只读内存里的默认值，不拿任务锁。
#[tauri::command]
pub fn get_setting_defaults(manager: Manager<'_>) -> Map<String, Value> {
    manager.defaults().clone()
}

#[tauri::command]
pub async fn update_settings(
    manager: Manager<'_>,
    values: Map<String, Value>,
) -> CommandResult<Map<String, Value>> {
    blocking(&manager, move |tasks| tasks.update_settings(values)).await
}

#[tauri::command]
pub async fn list_activity(
    manager: Manager<'_>,
    query: Option<ActivityQuery>,
) -> CommandResult<ActivityPage> {
    let query = query.unwrap_or_default();
    blocking(&manager, move |tasks| tasks.list_activity(&query)).await
}

#[tauri::command]
pub async fn clear_activity(manager: Manager<'_>, task_id: Option<TaskId>) -> CommandResult<u64> {
    blocking(&manager, move |tasks| tasks.clear_activity(task_id)).await
}

#[tauri::command]
pub async fn test_proxy_connection(address: String) -> CommandResult<u64> {
    super::test_proxy_connection(&address).await
}

#[tauri::command]
pub async fn test_post_script(
    manager: Manager<'_>,
    command: String,
) -> CommandResult<lubobao_core::scheduler::script::ScriptTestResult> {
    let dir = blocking(&manager, |tasks| {
        let path = tasks
            .settings()
            .get("live_save_path")
            .and_then(Value::as_str)
            .map(std::path::PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        Ok(path)
    })
    .await?;
    lubobao_core::scheduler::script::test_run(&command, &dir)
        .await
        .map_err(|message| CommandError::new(ErrorKind::Config, message))
}

#[tauri::command]
pub async fn export_backup(
    manager: Manager<'_>,
    include_cookies: bool,
) -> CommandResult<super::BackupPayload> {
    blocking(&manager, move |tasks| {
        Ok(tasks.export_backup(include_cookies))
    })
    .await
}

/// 导入备份的结果，另有因超出数量而改成「仅通知」的个数。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    #[serde(flatten)]
    result: super::ImportBackupResult,
    tasks_limited: usize,
}

#[tauri::command]
pub async fn import_backup(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    payload: super::BackupPayload,
    import_settings: bool,
    import_tasks: bool,
) -> CommandResult<ImportResult> {
    let limited = Arc::new(AtomicUsize::new(0));
    let result = manager
        .import_backup_with(payload, import_settings, import_tasks, |input| {
            let (app, manager, limited) = (app.clone(), Arc::clone(&manager), Arc::clone(&limited));
            async move {
                let info = manager.resolve_added(&input).await?;
                let (added, over) = gated(&app, &manager, move |gate, tasks, limit| {
                    gate.add_or_notify(tasks, limit, input, &info)
                })
                .await?;
                if over {
                    limited.fetch_add(1, Ordering::SeqCst);
                }
                Ok(added)
            }
        })
        .await?;
    Ok(ImportResult {
        result,
        tasks_limited: limited.load(Ordering::SeqCst),
    })
}

#[tauri::command]
pub async fn get_youtube_tools_status() -> Option<lubobao_core::ytdlp::YoutubeToolsSnapshot> {
    tauri::async_runtime::spawn_blocking(|| {
        lubobao_core::ytdlp::global().map(|manager| manager.snapshot())
    })
    .await
    .ok()
    .flatten()
}
