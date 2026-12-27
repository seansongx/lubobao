//! 自动录制的直播间数量上限，以及降级时暂停、重新激活后恢复。规则见 `docs/specs/licensing.md`。
//!
//! 「自动录制的直播间」指监控已开启、且不是「仅通知」的。会让这个数量变多的操作都要经过
//! [`RoomGate`]，用同一把锁保证「检查 + 修改」不会被并发绕过。
//!
//! 降级时不能打断录制，所以超额的分两种：没在录的立即暂停（[`Saved::paused`]），正在录的等这场
//! 下播后再暂停（[`Saved::pending`]）。两者都存在 `room-limit.json`，重启后继续；用户自己暂停的
//! 不在里面，重新激活时不会动。
//!
//! 老用户升级后会看到一次说明页（[`Saved::intro`]），可以提前选好到期后保留哪几个（[`Saved::keep`]）。

use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use super::{FREE_ROOMS, FreeReason, LicenseStatus, Plan, write_atomic};
use crate::platforms::{LiveInfo, Quality};
use crate::tasks::{
    AddTaskInput, CommandError, CommandResult, ErrorKind, LiveState, Monitoring, RecordState,
    TaskEvent, TaskId, TaskManager, TaskMutation, TaskSnapshot, UpdateTaskInput,
};

const STATE_FILE: &str = "room-limit.json";

/// 当前档位的数量上限。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limit {
    max: usize,
    free: bool,
    /// 是否暂停已经超额的。还没得到过服务端答复时只限制新增，不动已有的。
    pause_excess: bool,
}

impl From<&LicenseStatus> for Limit {
    fn from(status: &LicenseStatus) -> Self {
        Self {
            max: status.room_limit.map_or(usize::MAX, |max| max as usize),
            free: status.plan == Plan::Free,
            pause_excess: status.free_reason != Some(FreeReason::Undetermined),
        }
    }
}

impl Limit {
    fn name(self) -> &'static str {
        if self.free {
            "免费版"
        } else {
            "当前授权"
        }
    }
}

/// 因超出数量而暂停、或等下播后暂停的直播间。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Saved {
    pub paused: BTreeSet<TaskId>,
    pub pending: BTreeSet<TaskId>,
    /// 用户选的、降级后优先保留的直播间。
    pub keep: BTreeSet<TaskId>,
    /// 是否要显示老用户说明页。`None` 表示还没判断过，只在第一次启动带授权的版本时判断。
    pub intro: Option<bool>,
}

type Listener = Box<dyn Fn(&Saved) + Send + Sync>;

pub struct RoomGate {
    path: PathBuf,
    /// 会增加数量的操作和 [`RoomGate::reconcile`] 依次执行。
    serial: Mutex<()>,
    /// 任务事件的监听者也会读它，所以拿着它时不能调用 `TaskManager`。
    saved: Mutex<Saved>,
    listener: Listener,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

/// 占用名额：监控已开启，且会自动录制。
fn counts(task: &TaskSnapshot) -> bool {
    task.monitoring == Monitoring::Enabled && !task.config.notify_only
}

/// 正在录，或者已开播、正在检测，马上可能开始录。
fn in_session(task: &TaskSnapshot) -> bool {
    if task.record.is_active() {
        return true;
    }
    if task.record_held || matches!(task.record, RecordState::Failed { .. }) {
        return false;
    }
    matches!(
        task.live,
        LiveState::Live { .. } | LiveState::Checking { .. }
    )
}

/// 等下播的直播间已经录完。刚启动还没检测过、检测暂时失败的不算，它可能仍在直播，之后会接着录。
fn session_over(task: &TaskSnapshot) -> bool {
    let unsure = match &task.live {
        LiveState::Unknown => true,
        LiveState::CheckFailed { kind, .. } => kind.is_retryable(),
        _ => false,
    };
    let stopped = task.record_held || matches!(task.record, RecordState::Failed { .. });
    !in_session(task) && (stopped || !unsure)
}

impl RoomGate {
    pub fn open(dir: &std::path::Path, listener: Listener) -> Self {
        let path = dir.join(STATE_FILE);
        let saved = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            path,
            serial: Mutex::new(()),
            saved: Mutex::new(saved),
            listener,
        }
    }

    pub fn saved(&self) -> Saved {
        lock(&self.saved).clone()
    }

    /// 第一次启动带授权的版本时，已有的自动录制直播间超过免费版数量，就要显示说明页。
    pub fn decide_intro(&self, tasks: &TaskManager) {
        let _serial = lock(&self.serial);
        let mut next = self.saved();
        if next.intro.is_none() {
            let used = tasks.list().iter().filter(|task| counts(task)).count();
            next.intro = Some(used > FREE_ROOMS as usize);
            self.save(next);
        }
    }

    /// 关掉说明页；`keep` 有值时记下选择。多出的编号忽略，不会立即暂停任何直播间。
    pub fn finish_intro(&self, tasks: &TaskManager, keep: Option<&[TaskId]>) {
        let _serial = lock(&self.serial);
        let mut next = self.saved();
        next.intro = Some(false);
        if let Some(keep) = keep {
            next.keep = keep
                .iter()
                .copied()
                .filter(|id| tasks.get(*id).is_some())
                .take(FREE_ROOMS as usize)
                .collect();
        }
        self.save(next);
    }

    fn save(&self, next: Saved) {
        {
            let mut saved = lock(&self.saved);
            if *saved == next {
                return;
            }
            *saved = next.clone();
        }
        let written = serde_json::to_vec(&next)
            .map_err(std::io::Error::from)
            .and_then(|bytes| write_atomic(&self.path, &bytes));
        if let Err(error) = written {
            log::error!("录播宝无法保存超出数量的直播间：{error}");
        }
        (self.listener)(&next);
    }

    /// 还能不能再开 `wanted` 个。等下播后暂停的不占名额，这样录制期间就能换成别的直播间。
    fn check(&self, tasks: &TaskManager, limit: Limit, wanted: usize) -> CommandResult<()> {
        if wanted == 0 || limit.max == usize::MAX {
            return Ok(());
        }
        let pending = self.saved().pending;
        let used = tasks
            .list()
            .iter()
            .filter(|task| counts(task) && !pending.contains(&task.id))
            .count();
        let left = limit.max.saturating_sub(used);
        if wanted <= left {
            return Ok(());
        }
        let state = if left == 0 {
            "现在已满".to_string()
        } else {
            format!("还能开 {left} 个，这次要开 {wanted} 个")
        };
        Err(CommandError::new(
            ErrorKind::RoomLimit,
            format!(
                "{}最多自动录制 {} 个直播间，{state}",
                limit.name(),
                limit.max
            ),
        ))
    }

    /// 解析链接之前先查一次，已满时不必等平台答复。
    pub fn precheck_add(
        &self,
        tasks: &TaskManager,
        limit: Limit,
        input: &AddTaskInput,
    ) -> CommandResult<()> {
        self.check(tasks, limit, usize::from(!notify_only(tasks, input)))
    }

    pub fn add(
        &self,
        tasks: &TaskManager,
        limit: Limit,
        input: AddTaskInput,
        info: &LiveInfo,
    ) -> CommandResult<TaskMutation> {
        let _serial = lock(&self.serial);
        self.precheck_add(tasks, limit, &input)?;
        tasks.add_resolved(input, info)
    }

    /// 导入备份用：超出时改成「仅通知」照常添加。返回是否因此改过。
    pub fn add_or_notify(
        &self,
        tasks: &TaskManager,
        limit: Limit,
        mut input: AddTaskInput,
        info: &LiveInfo,
    ) -> CommandResult<(TaskMutation, bool)> {
        let _serial = lock(&self.serial);
        let over = self.precheck_add(tasks, limit, &input).is_err();
        if over {
            input.notify_only = Some(true);
        }
        let result = tasks.add_resolved(input, info)?;
        let limited = over && matches!(result, TaskMutation::Added { .. });
        Ok((result, limited))
    }

    pub fn update(
        &self,
        tasks: &TaskManager,
        limit: Limit,
        input: UpdateTaskInput,
        info: Option<&LiveInfo>,
    ) -> CommandResult<TaskMutation> {
        let _serial = lock(&self.serial);
        if input.notify_only == Some(false) {
            self.check(tasks, limit, newly_recording(tasks, &[input.id]))?;
        }
        tasks.update_resolved(input, info)
    }

    pub fn batch_update(
        &self,
        tasks: &TaskManager,
        limit: Limit,
        ids: &[TaskId],
        quality: Option<Quality>,
        notify_only: Option<bool>,
    ) -> CommandResult<Vec<TaskSnapshot>> {
        let _serial = lock(&self.serial);
        if notify_only == Some(false) {
            self.check(tasks, limit, newly_recording(tasks, ids))?;
        }
        tasks.batch_update_options(ids, quality, notify_only)
    }

    /// 恢复监控。超出时整批不恢复。
    pub fn resume(
        &self,
        tasks: &TaskManager,
        limit: Limit,
        ids: &[TaskId],
    ) -> CommandResult<Vec<TaskSnapshot>> {
        let _serial = lock(&self.serial);
        let wanted = tasks
            .list()
            .iter()
            .filter(|task| {
                ids.contains(&task.id)
                    && task.monitoring == Monitoring::Paused
                    && !task.config.notify_only
            })
            .count();
        self.check(tasks, limit, wanted)?;
        let result = tasks.set_monitoring(ids, true)?;
        let mut saved = self.saved();
        saved.paused.retain(|id| !ids.contains(id));
        self.save(saved);
        Ok(result)
    }

    /// 任务事件（任意线程，调用方可能拿着 `serial`）。返回是否需要 [`Self::reconcile`]。
    pub fn on_task_event(&self, event: &TaskEvent) -> bool {
        match event {
            TaskEvent::Updated(task) => {
                lock(&self.saved).pending.contains(&task.id)
                    && (!counts(task) || session_over(task))
            }
            TaskEvent::Removed(ids) => {
                let mut saved = self.saved();
                saved.paused.retain(|id| !ids.contains(id));
                saved.pending.retain(|id| !ids.contains(id));
                saved.keep.retain(|id| !ids.contains(id));
                self.save(saved);
                false
            }
            TaskEvent::Activity(_) => false,
        }
    }

    /// 让自动录制的直播间符合上限：超额的暂停（正在录的等下播），上限放开后恢复因此暂停的。
    pub fn reconcile(&self, tasks: &TaskManager, limit: Limit) {
        let _serial = lock(&self.serial);
        let mut list = tasks.list();
        list.sort_by_key(|task| (task.config.created_at, task.id));
        let mut next = self.saved();
        // 用户自己恢复、暂停或改成仅通知之后，不再由这里管。
        next.paused.retain(|id| {
            list.iter()
                .any(|task| task.id == *id && task.monitoring == Monitoring::Paused)
        });
        next.pending
            .retain(|id| list.iter().any(|task| task.id == *id && counts(task)));
        if !limit.pause_excess {
            self.save(next);
            return;
        }
        let mut kept: Vec<&TaskSnapshot> = list
            .iter()
            .filter(|task| counts(task) && !next.pending.contains(&task.id))
            .collect();
        let mut to_pause = Vec::new();
        // 已激活且有名额：不用再等下播后暂停。
        if !limit.free {
            for task in &list {
                if kept.len() < limit.max && next.pending.remove(&task.id) {
                    kept.push(task);
                }
            }
        }
        // 等下播的录完了：有空出来的名额就留下，否则暂停。
        for task in &list {
            if next.pending.contains(&task.id) && session_over(task) {
                next.pending.remove(&task.id);
                if kept.len() < limit.max {
                    kept.push(task);
                } else {
                    to_pause.push(task.id);
                }
            }
        }
        if kept.len() > limit.max {
            // 稳定排序：用户选过的在前，其次是正在录的，其余仍按添加时间。
            kept.sort_by_key(|task| (!next.keep.contains(&task.id), !in_session(task)));
            for task in kept.split_off(limit.max) {
                if in_session(task) {
                    next.pending.insert(task.id);
                } else {
                    to_pause.push(task.id);
                }
            }
        }
        let mut to_resume = Vec::new();
        // 免费版空出名额时不自动补上，由用户自己选。
        if !limit.free {
            let mut left = limit.max - kept.len();
            for task in list.iter().filter(|task| next.paused.contains(&task.id)) {
                if task.config.notify_only {
                    to_resume.push(task.id);
                } else if left > 0 {
                    left -= 1;
                    to_resume.push(task.id);
                }
            }
        }

        // 先记下再暂停：中途退出时，已暂停的仍能认出来是因为超出数量。
        next.paused.extend(&to_pause);
        self.save(next.clone());
        if !to_pause.is_empty() {
            let reason = format!("超出{}数量", limit.name());
            match tasks.pause_unless_live(&to_pause, &reason) {
                Ok(done) => {
                    for id in to_pause.iter().filter(|id| !done.contains(id)) {
                        next.paused.remove(id);
                        // 刚好在这时开播：等这场录完。
                        if tasks.get(*id).is_some_and(|task| counts(&task)) {
                            next.pending.insert(*id);
                        }
                    }
                }
                Err(error) => {
                    log::error!("录播宝无法暂停超出数量的直播间：{}", error.message);
                    next.paused.retain(|id| !to_pause.contains(id));
                }
            }
        }
        if !to_resume.is_empty() {
            match tasks.resume_because(&to_resume, "授权已生效") {
                Ok(_) => next.paused.retain(|id| !to_resume.contains(id)),
                Err(error) => log::error!("录播宝无法恢复直播间：{}", error.message),
            }
        }
        self.save(next);
    }
}

/// 没有指定时用设置里的默认值，与 `TaskManager::add_resolved` 一致。
fn notify_only(tasks: &TaskManager, input: &AddTaskInput) -> bool {
    input.notify_only.unwrap_or_else(|| {
        tasks
            .settings()
            .get("only_notify_no_record")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
    })
}

/// 关掉「仅通知」后会多出几个自动录制的。
fn newly_recording(tasks: &TaskManager, ids: &[TaskId]) -> usize {
    tasks
        .list()
        .iter()
        .filter(|task| {
            ids.contains(&task.id)
                && task.monitoring == Monitoring::Enabled
                && task.config.notify_only
        })
        .count()
}

#[cfg(test)]
mod tests;
