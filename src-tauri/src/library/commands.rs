//! 录像库的 Tauri 命令（胶水层）。参数名在前端为 camelCase，例如 `{ path }`。
//!
//! 录像根目录每次从设置 `live_save_path` 读取，所以修改保存目录后立即生效。
//! 读取设置（SQLite）、文件系统和系统程序调用都放在阻塞线程里执行。

use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use serde_json::Value;
use tauri::State;

use super::usage::{UsageCache, UsageSnapshot};
use super::{DiskSpace, LibraryError, LibraryErrorKind, LibraryListing, LibraryResult};
use crate::tasks::TaskManager;

type Manager<'a> = State<'a, Arc<TaskManager>>;

/// 占用统计的进程级缓存，保证同一时间只有一次遍历。
static USAGE: LazyLock<Arc<UsageCache>> = LazyLock::new(|| Arc::new(UsageCache::default()));

/// 一次占用请求最多等待遍历的时间；超过后返回上次结果并标明正在统计。
const USAGE_WAIT: Duration = Duration::from_secs(2);

fn library_root(manager: &TaskManager) -> PathBuf {
    match manager.settings().get("live_save_path") {
        Some(Value::String(path)) if !path.trim().is_empty() => PathBuf::from(path.trim()),
        _ => manager
            .defaults()
            .get("live_save_path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .unwrap_or_default(),
    }
}

/// 在阻塞线程里读取根目录并执行 `job`。
async fn blocking<T, F>(manager: &Arc<TaskManager>, job: F) -> LibraryResult<T>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> LibraryResult<T> + Send + 'static,
{
    let manager = Arc::clone(manager);
    tauri::async_runtime::spawn_blocking(move || job(&library_root(&manager)))
        .await
        .unwrap_or_else(|error| {
            Err(LibraryError::new(
                LibraryErrorKind::Io,
                format!("录像库操作中断：{error}"),
                Path::new(""),
            ))
        })
}

/// 用系统默认程序打开文件或文件夹（Windows 上为 `ShellExecuteEx`）。
fn shell_open(path: &Path) -> Result<(), String> {
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|error| error.to_string())
}

/// 在文件管理器中显示并选中。
fn shell_reveal(path: &Path) -> Result<(), String> {
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|error| error.to_string())
}

fn open_failed(error: impl std::fmt::Display, root: &Path) -> LibraryError {
    LibraryError::new(LibraryErrorKind::OpenFailed, error.to_string(), root)
}

fn active_recording_files(tasks: &TaskManager) -> Vec<PathBuf> {
    tasks
        .list()
        .into_iter()
        .filter_map(|task| match task.record {
            crate::tasks::RecordState::Recording { file_path, .. }
            | crate::tasks::RecordState::Finishing { file_path, .. } => Some(file_path),
            _ => None,
        })
        .collect()
}

/// 列出录像根目录下 `path` 目录的内容；`path` 缺省为根目录。
#[tauri::command]
pub async fn list_library(
    manager: Manager<'_>,
    path: Option<String>,
) -> LibraryResult<LibraryListing> {
    let relative = path.unwrap_or_default();
    let tasks = Arc::clone(&manager);
    blocking(&manager, move |root| {
        let mut listing = super::list_dir(root, &relative)?;
        let active = active_recording_files(&tasks);
        super::mark_recording(&mut listing, root, &active);
        Ok(listing)
    })
    .await
}

/// 根目录所在磁盘的剩余和总空间。很快，状态栏定时调用。
#[tauri::command]
pub async fn get_disk_space(manager: Manager<'_>) -> LibraryResult<DiskSpace> {
    blocking(&manager, |root| Ok(super::disk_space(root))).await
}

/// 根目录占用（缓存，同一时间只遍历一次）。`refresh` 为 true 时忽略缓存有效期。
#[tauri::command]
pub async fn get_library_usage(
    manager: Manager<'_>,
    refresh: Option<bool>,
) -> LibraryResult<UsageSnapshot> {
    let refresh = refresh.unwrap_or(false);
    blocking(&manager, move |root| {
        Ok(USAGE.request(root, refresh, USAGE_WAIT))
    })
    .await
}

/// 用系统默认播放器打开录像文件。打开的是越界检查时解析出的同一个真实路径。
#[tauri::command]
pub async fn open_library_file(manager: Manager<'_>, path: String) -> LibraryResult<()> {
    blocking(&manager, move |root| {
        let target = super::resolve_file(root, &path, true)?;
        shell_open(&target.path).map_err(|error| {
            open_failed(format!("无法打开 {}：{error}", target.path.display()), root)
        })
    })
    .await
}

/// 在系统文件管理器中打开文件夹本身；`path` 为空时打开根目录。
#[tauri::command]
pub async fn open_library_folder(manager: Manager<'_>, path: String) -> LibraryResult<()> {
    blocking(&manager, move |root| {
        let target = super::resolve(root, &path)?;
        if !target.path.is_dir() {
            return Err(LibraryError::new(
                LibraryErrorKind::InvalidTarget,
                format!("{} 不是文件夹", target.path.display()),
                root,
            ));
        }
        shell_open(&target.path).map_err(|error| {
            open_failed(format!("无法打开 {}：{error}", target.path.display()), root)
        })
    })
    .await
}

/// 在系统文件管理器中显示并选中文件或文件夹；`path` 为空时打开根目录。
#[tauri::command]
pub async fn reveal_library_item(manager: Manager<'_>, path: String) -> LibraryResult<()> {
    blocking(&manager, move |root| {
        let target = super::resolve_file(root, &path, false)?;
        let result = if target.relative.is_empty() {
            shell_open(&target.path)
        } else {
            shell_reveal(&target.path)
        };
        result.map_err(|error| {
            open_failed(
                format!("无法在文件夹中显示 {}：{error}", target.path.display()),
                root,
            )
        })
    })
    .await
}

/// 手动创建当前设置的录像根目录（用于自定义目录不存在时的一键创建）。
#[tauri::command]
pub async fn create_library_root(manager: Manager<'_>) -> LibraryResult<()> {
    blocking(&manager, move |root| {
        if root.is_file() {
            return Err(LibraryError::new(
                LibraryErrorKind::RootNotDirectory,
                format!("{} 是一个文件，无法创建为文件夹", root.display()),
                root,
            ));
        }
        std::fs::create_dir_all(root).map_err(|error| {
            let kind = if error.kind() == std::io::ErrorKind::PermissionDenied {
                LibraryErrorKind::PermissionDenied
            } else {
                LibraryErrorKind::Io
            };
            LibraryError::new(
                kind,
                format!("无法创建录像目录 {}：{error}", root.display()),
                root,
            )
        })
    })
    .await
}

/// 删除录像目录下的若干文件或子文件夹（默认移入系统回收站，`permanent = true` 时永久删除；禁止删除正在录制中的文件）。
#[tauri::command]
pub async fn delete_library_items(
    manager: Manager<'_>,
    paths: Vec<String>,
    permanent: Option<bool>,
) -> LibraryResult<Vec<String>> {
    let permanent = permanent.unwrap_or(false);
    let tasks = Arc::clone(&manager);
    blocking(&manager, move |root| {
        let active = active_recording_files(&tasks);
        if permanent {
            return super::delete_items(root, &paths, &active);
        }
        let resolved = super::resolve_deletable_items(root, &paths, &active)?;
        let mut deleted = Vec::new();
        for (full, rel) in resolved {
            if !full.exists() {
                deleted.push(rel);
                continue;
            }
            trash::delete(&full).map_err(|error| {
                LibraryError::new(
                    LibraryErrorKind::Io,
                    format!(
                        "无法移入回收站（网络盘或部分文件系统不支持回收站，可勾选「永久删除」重试）：{error}"
                    ),
                    root,
                )
            })?;
            deleted.push(rel);
        }
        Ok(deleted)
    })
    .await
}

/// 重命名录像目录下的单个文件或文件夹；禁止重命名根目录、正在录制中的条目或覆盖同名项目。
#[tauri::command]
pub async fn rename_library_item(
    manager: Manager<'_>,
    path: String,
    new_name: String,
) -> LibraryResult<String> {
    let tasks = Arc::clone(&manager);
    blocking(&manager, move |root| {
        let active = active_recording_files(&tasks);
        super::rename_item(root, &path, &new_name, &active)
    })
    .await
}

/// 手动将单个 TS/FLV 录像补转为同名 MP4（只换封装，不重新编码）。
#[tauri::command]
pub async fn convert_library_file(
    manager: Manager<'_>,
    ffmpeg: State<'_, Arc<crate::ffmpeg::FfmpegManager>>,
    path: String,
) -> LibraryResult<String> {
    let custom_ffmpeg = manager
        .settings()
        .get("custom_ffmpeg_path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_file());
    let ffmpeg_path = match custom_ffmpeg {
        Some(path) => path,
        None => match ffmpeg.status() {
            crate::ffmpeg::FfmpegStatus::Ready { path, .. } => path,
            _ => {
                return Err(LibraryError::new(
                    LibraryErrorKind::Io,
                    "FFmpeg 尚未就绪，无法转为 MP4",
                    &library_root(&manager),
                ));
            }
        },
    };
    let tasks = Arc::clone(&manager);
    let (source, reserve_bytes, delete_original, root) = blocking(&manager, move |root| {
        let target = super::resolve_file(root, &path, true)?;
        let ext = target
            .path
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        if ext != "ts" && ext != "flv" {
            return Err(LibraryError::new(
                LibraryErrorKind::InvalidTarget,
                "仅支持将 TS 或 FLV 录像转为 MP4",
                root,
            ));
        }
        let active = active_recording_files(&tasks);
        let is_active = active
            .iter()
            .filter_map(|file| std::fs::canonicalize(file).ok())
            .any(|file| file == target.canonical);
        if is_active {
            return Err(LibraryError::new(
                LibraryErrorKind::InvalidTarget,
                "该文件正在录制中，请先停止录制后再转为 MP4",
                root,
            ));
        }
        let settings = tasks.settings();
        let threshold_gb = settings
            .get("recording_space_threshold")
            .and_then(|v| v.as_f64())
            .unwrap_or(2.0);
        let reserve_bytes = (threshold_gb.max(0.0) * 1024.0 * 1024.0 * 1024.0) as u64;
        let delete_original = settings
            .get("delete_original")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        Ok((
            target.path,
            reserve_bytes,
            delete_original,
            root.to_path_buf(),
        ))
    })
    .await?;

    let options = lubobao_core::recorder::postprocess::ConvertOptions {
        ffmpeg_path,
        delete_original,
        reserve_bytes,
    };
    match lubobao_core::recorder::postprocess::convert_file(&source, &options).await {
        lubobao_core::recorder::postprocess::ConvertEvent::Succeeded { target, .. } => Ok(target
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| target.to_string_lossy().into_owned())),
        lubobao_core::recorder::postprocess::ConvertEvent::Failed { message, .. } => {
            Err(LibraryError::new(LibraryErrorKind::Io, message, &root))
        }
        lubobao_core::recorder::postprocess::ConvertEvent::Cancelled { .. }
        | lubobao_core::recorder::postprocess::ConvertEvent::Started { .. } => {
            Err(LibraryError::new(LibraryErrorKind::Io, "转换已取消", &root))
        }
    }
}
