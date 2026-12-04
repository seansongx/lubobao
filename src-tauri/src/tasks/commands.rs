//! 任务相关的 Tauri 命令。参数名在前端为 camelCase，例如 `{ input }`、`{ ids, enabled }`。
//!
//! 不带 `async` 的命令在主线程上执行；任务命令要拿任务锁、读写 SQLite，调度线程也在频繁使用
//! 这把锁，所以一律放到阻塞线程里执行，主线程（窗口重绘、托盘菜单）不跟着等。

use std::sync::Arc;

use serde_json::{Map, Value};
use tauri::State;

use super::{
    ActivityPage, ActivityQuery, AddTaskInput, CommandError, CommandResult, ErrorKind, TaskId,
    TaskManager, TaskMutation, TaskSnapshot, UpdateTaskInput,
};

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

#[tauri::command]
pub async fn list_tasks(manager: Manager<'_>) -> CommandResult<Vec<TaskSnapshot>> {
    blocking(&manager, |tasks| Ok(tasks.list())).await
}

#[tauri::command]
pub async fn add_task(manager: Manager<'_>, input: AddTaskInput) -> CommandResult<TaskMutation> {
    manager.add_task(input).await
}

#[tauri::command]
pub async fn update_task(
    manager: Manager<'_>,
    input: UpdateTaskInput,
) -> CommandResult<TaskMutation> {
    manager.update_task(input).await
}

#[tauri::command]
pub async fn delete_tasks(manager: Manager<'_>, ids: Vec<TaskId>) -> CommandResult<Vec<TaskId>> {
    blocking(&manager, move |tasks| tasks.delete_tasks(&ids)).await
}

#[tauri::command]
pub async fn set_monitoring(
    manager: Manager<'_>,
    ids: Vec<TaskId>,
    enabled: bool,
) -> CommandResult<Vec<TaskSnapshot>> {
    blocking(&manager, move |tasks| tasks.set_monitoring(&ids, enabled)).await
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
    manager: Manager<'_>,
    ids: Vec<TaskId>,
    quality: Option<lubobao_core::platforms::Quality>,
    notify_only: Option<bool>,
) -> CommandResult<Vec<TaskSnapshot>> {
    blocking(&manager, move |tasks| {
        tasks.batch_update_options(&ids, quality, notify_only)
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

#[tauri::command]
pub async fn import_backup(
    manager: Manager<'_>,
    payload: super::BackupPayload,
    import_settings: bool,
    import_tasks: bool,
) -> CommandResult<super::ImportBackupResult> {
    manager
        .import_backup(payload, import_settings, import_tasks)
        .await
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
