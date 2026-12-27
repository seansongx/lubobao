//! 用真实的 `TaskManager`（临时数据库）检查每个入口的上限，以及降级和恢复。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::*;
use crate::platforms::Platform;
use crate::tasks::{PlatformErrorKind, open_in};

const FREE: Limit = Limit {
    max: 3,
    free: true,
    pause_excess: true,
};
const NONE: Limit = Limit {
    max: usize::MAX,
    free: false,
    pause_excess: true,
};

struct World {
    dir: tempfile::TempDir,
    tasks: TaskManager,
    gate: RoomGate,
}

fn open(dir: &Path) -> (TaskManager, RoomGate) {
    (
        open_in(dir, &dir.join("videos"), Box::new(|_| {})).unwrap(),
        RoomGate::open(dir, Box::new(|_| {})),
    )
}

impl World {
    /// 已有 `count` 个自动录制的直播间，id 为 1 到 `count`。
    fn with(count: usize) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let (tasks, gate) = open(dir.path());
        let world = Self { dir, tasks, gate };
        for _ in 0..count {
            world.add(NONE, false).unwrap();
        }
        world
    }

    fn reopen(self) -> Self {
        let Self { dir, tasks, gate } = self;
        drop((tasks, gate));
        let (tasks, gate) = open(dir.path());
        Self { dir, tasks, gate }
    }

    fn input(&self, notify_only: bool) -> (AddTaskInput, LiveInfo) {
        let room = (self.tasks.list().len() + 1).to_string();
        let input = AddTaskInput {
            url: format!("https://live.douyin.com/{room}"),
            notify_only: Some(notify_only),
            ..AddTaskInput::default()
        };
        let info = LiveInfo {
            platform: Platform::Douyin,
            room_id: room.clone(),
            anchor_id: Some(room.clone()),
            live_url: None,
            anchor_name: room,
            title: None,
            is_live: false,
            variants: Vec::new(),
            selected: None,
            stream_headers: BTreeMap::new(),
        };
        (input, info)
    }

    fn add(&self, limit: Limit, notify_only: bool) -> CommandResult<TaskMutation> {
        let (input, info) = self.input(notify_only);
        self.gate.add(&self.tasks, limit, input, &info)
    }

    fn enabled(&self) -> Vec<TaskId> {
        self.tasks.monitored().iter().map(|task| task.id).collect()
    }

    fn live(&self, id: TaskId) {
        let live = LiveState::Live {
            checked_at: 1,
            title: None,
        };
        self.tasks.set_live_state(id, live).unwrap();
    }

    fn offline(&self, id: TaskId) {
        let live = LiveState::Offline { checked_at: 1 };
        self.event(self.tasks.set_live_state(id, live).unwrap());
    }

    fn record(&self, id: TaskId) {
        self.live(id);
        let record = RecordState::Recording {
            file_path: PathBuf::from("a.ts"),
            started_at: 1,
            bytes_written: 0,
            bitrate_kbps: 0.0,
        };
        self.tasks.set_record_state(id, record).unwrap();
    }

    fn stop(&self, id: TaskId) {
        self.event(self.tasks.set_record_state(id, RecordState::Idle).unwrap());
    }

    /// 桌面端收到任务事件时的处理。
    fn event(&self, task: TaskSnapshot) {
        if self.gate.on_task_event(&TaskEvent::Updated(Box::new(task))) {
            self.gate.reconcile(&self.tasks, FREE);
        }
    }

    fn ids(set: &BTreeSet<TaskId>) -> Vec<TaskId> {
        set.iter().copied().collect()
    }

    fn paused(&self) -> Vec<TaskId> {
        Self::ids(&self.gate.saved().paused)
    }

    fn pending(&self) -> Vec<TaskId> {
        Self::ids(&self.gate.saved().pending)
    }
}

fn check_failed() -> LiveState {
    LiveState::CheckFailed {
        kind: PlatformErrorKind::Network,
        message: "x".into(),
        failed_at: 1,
        next_retry_at: None,
        attempt: 1,
    }
}

fn refused<T: std::fmt::Debug>(result: CommandResult<T>) -> String {
    let error = result.unwrap_err();
    assert_eq!(error.kind, ErrorKind::RoomLimit);
    error.message
}

#[test]
fn adding_stops_at_the_limit_and_notify_only_is_free() {
    let world = World::with(2);
    world.add(FREE, false).unwrap();
    assert_eq!(
        refused(world.add(FREE, false)),
        "免费版最多自动录制 3 个直播间，现在已满"
    );
    world.add(FREE, true).unwrap();
    assert_eq!(world.tasks.list().len(), 4);
    world.add(NONE, false).unwrap();
}

#[test]
fn adding_uses_the_notify_only_setting_when_not_given() {
    let world = World::with(3);
    let (mut input, info) = world.input(false);
    input.notify_only = None;
    refused(world.gate.add(&world.tasks, FREE, input.clone(), &info));
    let mut settings = serde_json::Map::new();
    settings.insert("only_notify_no_record".into(), true.into());
    world.tasks.update_settings(settings).unwrap();
    world.gate.add(&world.tasks, FREE, input, &info).unwrap();
}

#[test]
fn resuming_over_the_limit_changes_nothing() {
    let world = World::with(4);
    world.tasks.set_monitoring(&[2, 3, 4], false).unwrap();
    assert_eq!(
        refused(world.gate.resume(&world.tasks, FREE, &[2, 3, 4])),
        "免费版最多自动录制 3 个直播间，还能开 2 个，这次要开 3 个"
    );
    assert_eq!(world.enabled(), [1]);
    // 已在监控的不重复占名额。
    world.gate.resume(&world.tasks, FREE, &[1, 2, 3]).unwrap();
    assert_eq!(world.enabled(), [1, 2, 3]);
    refused(world.gate.resume(&world.tasks, FREE, &[4]));
}

#[test]
fn turning_off_notify_only_needs_a_free_slot() {
    let world = World::with(2);
    for _ in 0..2 {
        world.add(FREE, true).unwrap();
    }
    let update = |id| UpdateTaskInput {
        id,
        notify_only: Some(false),
        ..UpdateTaskInput::default()
    };
    let batch = |ids: &[TaskId]| {
        world
            .gate
            .batch_update(&world.tasks, FREE, ids, None, Some(false))
    };
    refused(batch(&[3, 4]));
    assert!(world.tasks.get(3).unwrap().config.notify_only);
    // 本来就是自动录制的不算新增。
    batch(&[1, 2, 3]).unwrap();
    refused(world.gate.update(&world.tasks, FREE, update(4), None));
    world
        .gate
        .update(&world.tasks, FREE, update(3), None)
        .unwrap();
    // 暂停中的可以改，恢复监控时再检查。
    world.tasks.set_monitoring(&[4], false).unwrap();
    world
        .gate
        .update(&world.tasks, FREE, update(4), None)
        .unwrap();
    refused(world.gate.resume(&world.tasks, FREE, &[4]));
}

#[test]
fn imported_rooms_over_the_limit_become_notify_only() {
    let world = World::with(2);
    let import = |notify: bool| {
        let (input, info) = world.input(notify);
        world
            .gate
            .add_or_notify(&world.tasks, FREE, input, &info)
            .unwrap()
            .1
    };
    assert!(!import(false));
    assert!(import(false));
    assert!(!import(true));
    assert!(world.tasks.get(4).unwrap().config.notify_only);
    // 重复的没有添加，不计入。
    let (mut input, mut info) = world.input(false);
    input.url = "https://live.douyin.com/1".into();
    info.room_id = "1".into();
    info.anchor_id = Some("1".into());
    let result = world
        .gate
        .add_or_notify(&world.tasks, FREE, input, &info)
        .unwrap();
    assert!(matches!(result, (TaskMutation::Duplicate { .. }, false)));
}

#[test]
fn concurrent_adds_cannot_pass_the_limit() {
    let world = World::with(0);
    std::thread::scope(|scope| {
        for n in 0..8 {
            let world = &world;
            scope.spawn(move || {
                let (mut input, mut info) = world.input(false);
                input.url = format!("https://live.douyin.com/9{n}");
                info.room_id = format!("9{n}");
                info.anchor_id = None;
                let _ = world.gate.add(&world.tasks, FREE, input, &info);
            });
        }
    });
    assert_eq!(world.tasks.list().len(), 3);
}

#[test]
fn downgrade_keeps_the_earliest_and_activation_restores_only_those() {
    let world = World::with(5);
    world.add(NONE, true).unwrap();
    world.tasks.set_monitoring(&[2], false).unwrap();
    world.gate.reconcile(&world.tasks, FREE);
    assert_eq!(world.enabled(), [1, 3, 4, 6]);
    assert_eq!(world.paused(), [5]);
    assert_eq!(world.tasks.list().len(), 6);

    let world = world.reopen();
    // 免费版空出名额时不自动补上。
    world.tasks.set_monitoring(&[1], false).unwrap();
    world.gate.reconcile(&world.tasks, FREE);
    assert_eq!(world.enabled(), [3, 4, 6]);

    world.gate.reconcile(&world.tasks, NONE);
    // 1 和 2 是用户自己暂停的。
    assert_eq!(world.enabled(), [3, 4, 5, 6]);
    assert!(world.paused().is_empty());
}

#[test]
fn a_room_resumed_and_paused_by_the_user_is_not_restored() {
    let world = World::with(4);
    world.gate.reconcile(&world.tasks, FREE);
    world.tasks.set_monitoring(&[1], false).unwrap();
    world.gate.resume(&world.tasks, FREE, &[4]).unwrap();
    world.tasks.set_monitoring(&[4], false).unwrap();
    world.gate.reconcile(&world.tasks, NONE);
    assert_eq!(world.enabled(), [2, 3]);
}

#[test]
fn recording_rooms_are_kept_first() {
    let world = World::with(5);
    world.record(4);
    world.record(5);
    world.gate.reconcile(&world.tasks, FREE);
    assert_eq!(world.enabled(), [1, 4, 5]);
    assert!(world.pending().is_empty());
}

#[test]
fn excess_recordings_finish_the_stream_before_pausing() {
    let world = World::with(5);
    for id in 1..=5 {
        world.record(id);
    }
    world.gate.reconcile(&world.tasks, FREE);
    assert_eq!(world.enabled(), [1, 2, 3, 4, 5]);
    assert_eq!(world.pending(), [4, 5]);

    // 中途断流、重连前检测失败，都不算下播。
    world.stop(4);
    world.event(world.tasks.set_live_state(4, check_failed()).unwrap());
    assert_eq!(world.pending(), [4, 5]);
    world.offline(4);
    assert_eq!(world.enabled(), [1, 2, 3, 5]);
    assert_eq!(world.paused(), [4]);

    // 重启后直播状态未知，仍等检测到下播。
    let world = world.reopen();
    world.gate.reconcile(&world.tasks, FREE);
    assert_eq!(world.pending(), [5]);
    assert_eq!(world.enabled(), [1, 2, 3, 5]);
    world.offline(5);
    assert_eq!(world.enabled(), [1, 2, 3]);
    assert_eq!(world.paused(), [4, 5]);
}

#[test]
fn a_waiting_room_stays_if_a_slot_frees_up() {
    let world = World::with(4);
    for id in 1..=4 {
        world.record(id);
    }
    world.gate.reconcile(&world.tasks, FREE);
    assert_eq!(world.pending(), [4]);
    world.tasks.set_monitoring(&[1], false).unwrap();
    world.stop(4);
    world.offline(4);
    assert_eq!(world.enabled(), [2, 3, 4]);
    assert!(world.pending().is_empty() && world.paused().is_empty());
}

#[test]
fn manually_stopped_live_rooms_are_paused_at_once() {
    let world = World::with(4);
    world.live(4);
    let failed = RecordState::Failed {
        reason: "x".into(),
        file_path: None,
        failed_at: 1,
    };
    world.tasks.set_record_state(4, failed).unwrap();
    world.gate.reconcile(&world.tasks, FREE);
    assert_eq!(world.paused(), [4]);
}

#[test]
fn rooms_failing_to_check_are_paused_at_once() {
    let world = World::with(4);
    world.tasks.set_live_state(4, check_failed()).unwrap();
    world.gate.reconcile(&world.tasks, FREE);
    assert_eq!(world.paused(), [4]);
}

#[test]
fn undetermined_status_pauses_nothing_but_still_limits_adding() {
    let world = World::with(5);
    let limit = Limit {
        pause_excess: false,
        ..FREE
    };
    world.gate.reconcile(&world.tasks, limit);
    assert_eq!(world.enabled(), [1, 2, 3, 4, 5]);
    refused(world.add(limit, false));
}

#[test]
fn a_licence_with_its_own_limit_restores_up_to_that_limit() {
    let world = World::with(6);
    world.gate.reconcile(&world.tasks, FREE);
    let limit = Limit {
        max: 5,
        free: false,
        pause_excess: true,
    };
    world.gate.reconcile(&world.tasks, limit);
    assert_eq!(world.enabled(), [1, 2, 3, 4, 5]);
    assert_eq!(world.paused(), [6]);
}

#[test]
fn deleted_rooms_are_forgotten() {
    let world = World::with(4);
    world.gate.reconcile(&world.tasks, FREE);
    world.tasks.delete_tasks(&[4]).unwrap();
    world.gate.on_task_event(&TaskEvent::Removed(vec![4]));
    assert!(world.paused().is_empty());
}

#[test]
fn chosen_rooms_are_kept_even_over_recording_ones() {
    let world = World::with(5);
    // 5 不在前三个，9 不存在；选择本身不暂停任何直播间。
    world.gate.finish_intro(&world.tasks, Some(&[5, 4, 9]));
    assert_eq!(world.enabled().len(), 5);
    let world = world.reopen();
    assert_eq!(World::ids(&world.gate.saved().keep), [4, 5]);

    world.record(2);
    world.record(3);
    world.gate.reconcile(&world.tasks, FREE);
    // 留下 4、5 和正在录的 2；3 录完再暂停。
    assert_eq!(world.paused(), [1]);
    assert_eq!(world.pending(), [3]);
    world.stop(3);
    world.offline(3);
    assert_eq!(world.enabled(), [2, 4, 5]);
}

#[test]
fn at_most_three_rooms_can_be_chosen_and_deleted_ones_are_forgotten() {
    let world = World::with(5);
    world.gate.finish_intro(&world.tasks, Some(&[5, 4, 3, 2]));
    assert_eq!(World::ids(&world.gate.saved().keep), [3, 4, 5]);
    // 只关掉说明页时保留原来的选择。
    world.gate.finish_intro(&world.tasks, None);
    assert_eq!(World::ids(&world.gate.saved().keep), [3, 4, 5]);
    world.gate.on_task_event(&TaskEvent::Removed(vec![4]));
    assert_eq!(World::ids(&world.gate.saved().keep), [3, 5]);
}

#[test]
fn intro_is_decided_once_and_shown_until_closed() {
    let world = World::with(4);
    world.gate.decide_intro(&world.tasks);
    assert_eq!(world.gate.saved().intro, Some(true));
    let world = world.reopen();
    world.gate.decide_intro(&world.tasks);
    assert_eq!(world.gate.saved().intro, Some(true));
    world.gate.finish_intro(&world.tasks, None);
    let world = world.reopen();
    world.gate.decide_intro(&world.tasks);
    assert_eq!(world.gate.saved().intro, Some(false));
    assert_eq!(world.enabled().len(), 4);

    // 新用户之后加到 3 个以上，也不再显示。
    let world = World::with(3);
    world.gate.decide_intro(&world.tasks);
    world.add(NONE, false).unwrap();
    world.gate.decide_intro(&world.tasks);
    assert_eq!(world.gate.saved().intro, Some(false));
}
