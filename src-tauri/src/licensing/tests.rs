//! 用本机假服务器检查激活、续期、试用和解绑对本地授权的影响。

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Arc;

use serde_json::Value;

use super::fixture::{fixture, keys};
use super::*;

/// 样本的签发和到期时间。
const IAT: i64 = 1_800_000_000;
const EXP: i64 = 1_802_592_000;
const NOW: i64 = IAT + DAY;

/// 按顺序给出各次请求的答复，记下请求的接口名和请求体。用完答复后关闭端口，再连就是断网。
struct FakeServer {
    base: String,
    requests: Arc<Mutex<Vec<(String, Value)>>>,
}

impl FakeServer {
    fn start(replies: Vec<(u16, String)>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&requests);
        std::thread::spawn(move || {
            for (status, body) in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut data = Vec::new();
                let mut chunk = [0u8; 4096];
                let (path, request) = loop {
                    let n = stream.read(&mut chunk).unwrap();
                    assert!(n > 0, "请求不完整");
                    data.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&data).to_string();
                    if let Some((head, rest)) = text.split_once("\r\n\r\n")
                        && let Ok(json) = serde_json::from_str::<Value>(rest)
                    {
                        break (head.split(' ').nth(1).unwrap().to_string(), json);
                    }
                };
                let action = path.rsplit('/').next().unwrap().to_string();
                seen.lock().unwrap().push((action, request));
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        Self { base, requests }
    }

    fn actions(&self) -> Vec<String> {
        let requests = self.requests.lock().unwrap();
        requests.iter().map(|(action, _)| action.clone()).collect()
    }
}

fn issued(name: &str) -> (u16, String) {
    let body = serde_json::json!({
        "license": fixture(name), "refreshAfter": 86400, "devices": 1,
    });
    (200, body.to_string())
}

fn rejected(status: u16, code: &str) -> (u16, String) {
    let body = serde_json::json!({ "error": "说明", "code": code });
    (status, body.to_string())
}

fn open_at(dir: &Path, server: &FakeServer, now: i64) -> LicenseManager {
    open_released(dir, server, now, None)
}

/// `released_at` 是本版本的发布时间。
fn open_released(
    dir: &Path,
    server: &FakeServer,
    now: i64,
    released_at: Option<i64>,
) -> LicenseManager {
    let config = Config {
        base: server.base.clone(),
        keys: keys(),
        dir: dir.to_path_buf(),
        app_version: "1.0.0".into(),
        released_at,
    };
    LicenseManager::with_device(config, Some(fixture("device")), now, Box::new(|_| {}))
}

fn save(dir: &Path, name: &str) {
    fs::write(dir.join(LICENSE_FILE), fixture(name)).unwrap();
}

fn stored(dir: &Path) -> Option<String> {
    fs::read_to_string(dir.join(LICENSE_FILE)).ok()
}

#[tokio::test]
async fn first_start_requests_a_trial_and_keeps_it_offline() {
    let dir = tempfile::tempdir().unwrap();
    let server = FakeServer::start(vec![issued("trial")]);
    let manager = open_at(dir.path(), &server, NOW);
    let before = manager.status(NOW);
    assert_eq!(before.free_reason, Some(FreeReason::Undetermined));

    manager.sync(NOW).await.unwrap();
    assert_eq!(manager.status(NOW).plan, Plan::Trial);
    let request = server.requests.lock().unwrap()[0].clone();
    assert_eq!(request.0, "trial");
    assert_eq!(request.1["deviceId"], fixture("device"));
    // 试用不提交设备名。
    assert!(request.1.get("deviceName").is_none());

    // 重启后断网，仍在试用；到期后变成免费版，文件保留。
    let manager = open_at(dir.path(), &server, NOW);
    assert!(manager.sync(NOW).await.is_err());
    assert_eq!(manager.status(EXP - 1).plan, Plan::Trial);
    assert_eq!(manager.status(EXP).free_reason, Some(FreeReason::Expired));
    assert_eq!(stored(dir.path()), Some(fixture("trial")));
}

#[tokio::test]
async fn activation_replaces_the_trial() {
    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), "trial");
    let server = FakeServer::start(vec![issued("license")]);
    let manager = open_at(dir.path(), &server, NOW);
    let status = manager.activate(" LBB-1 ", "书房电脑", NOW).await.unwrap();
    assert_eq!(status.plan, Plan::Licensed);
    assert_eq!(status.code_tail.as_deref(), Some("3VDR0"));
    assert_eq!((status.devices, status.max_devices), (Some(1), Some(3)));
    let request = server.requests.lock().unwrap()[0].1.clone();
    assert_eq!(request["code"], "LBB-1");
    assert_eq!(request["deviceName"], "书房电脑");
    assert_eq!(stored(dir.path()), Some(fixture("license")));
}

#[tokio::test]
async fn pasted_codes_are_cleaned_up_before_sending() {
    let dir = tempfile::tempdir().unwrap();
    let server = FakeServer::start(vec![issued("license")]);
    let manager = open_at(dir.path(), &server, NOW);
    // 没有激活码的不发请求。
    let error = manager.activate("激活码：", "", NOW).await.unwrap_err();
    assert_eq!(error.code, "invalid_code");
    manager
        .activate("激活码：ＬＢＢ－1\r\n", "", NOW)
        .await
        .unwrap();
    assert_eq!(server.requests.lock().unwrap()[0].1["code"], "LBB-1");
}

#[tokio::test]
async fn failed_activation_keeps_what_was_there() {
    for code in [
        "invalid_code",
        "wrong_product",
        "device_limit",
        "license_revoked",
    ] {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), "trial");
        let server = FakeServer::start(vec![rejected(409, code)]);
        let manager = open_at(dir.path(), &server, NOW);
        let error = manager.activate("LBB-1", "", NOW).await.unwrap_err();
        assert_eq!(error.code, code);
        assert_eq!(manager.status(NOW).plan, Plan::Trial);
        assert_eq!(stored(dir.path()), Some(fixture("trial")));
    }
}

#[tokio::test]
async fn refresh_replaces_even_an_expired_license() {
    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), "license");
    let server = FakeServer::start(vec![issued("entitled")]);
    let manager = open_at(dir.path(), &server, NOW);
    manager.sync(NOW).await.unwrap();
    let status = manager.status(NOW);
    assert_eq!(status.room_limit, Some(10));
    assert_eq!(status.updates_until, Some(1_830_000_000));
    assert_eq!(server.actions(), ["refresh"]);
    assert_eq!(stored(dir.path()), Some(fixture("entitled")));
}

#[tokio::test]
async fn revoked_licenses_are_removed() {
    for (status, code) in [
        (403, "license_revoked"),
        (403, "device_unbound"),
        (401, "invalid_license"),
        (403, "trial_expired"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), "license");
        let server =
            FakeServer::start(vec![rejected(status, code), rejected(403, "trial_expired")]);
        let manager = open_at(dir.path(), &server, NOW);
        manager.sync(NOW).await.unwrap();
        assert_eq!(
            manager.status(NOW).free_reason,
            Some(FreeReason::NoLicense),
            "{code}"
        );
        assert_eq!(stored(dir.path()), None);
        assert_eq!(server.actions(), ["refresh", "trial"]);
    }
}

#[tokio::test]
async fn server_trouble_never_removes_the_license() {
    for reply in [
        (500, "{}".to_string()),
        (404, "<!DOCTYPE html>".to_string()),
        rejected(503, "licensing_unavailable"),
        rejected(429, "rate_limited"),
        rejected(404, "product_not_found"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), "license");
        let server = FakeServer::start(vec![reply]);
        let manager = open_at(dir.path(), &server, NOW);
        assert!(manager.sync(NOW).await.is_err());
        // 第二次连不上服务器。
        assert!(manager.sync(NOW).await.is_err());
        assert_eq!(manager.status(NOW).plan, Plan::Licensed);
        assert_eq!(stored(dir.path()), Some(fixture("license")));
    }
}

#[tokio::test]
async fn deactivation_needs_the_server_to_confirm() {
    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), "license");
    let server = FakeServer::start(vec![
        (500, "{}".into()),
        (200, r#"{"ok":true}"#.into()),
        issued("trial"),
    ]);
    let manager = open_at(dir.path(), &server, NOW);
    assert!(manager.deactivate(NOW).await.is_err());
    assert_eq!(stored(dir.path()), Some(fixture("license")));

    // 试用还没到期时回到试用。
    let status = manager.deactivate(NOW).await.unwrap();
    assert_eq!(status.plan, Plan::Trial);
    assert_eq!(server.actions(), ["deactivate", "deactivate", "trial"]);
    // 试用没有可解绑的。
    assert_eq!(
        manager.deactivate(NOW).await.unwrap_err().code,
        "no_license"
    );
}

#[tokio::test]
async fn turning_the_clock_back_requires_going_online() {
    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), "license");
    let server = FakeServer::start(vec![issued("license")]);
    drop(open_at(dir.path(), &server, NOW + 5 * DAY));

    // 差不到一天（时区、校时）不算。
    let manager = open_at(dir.path(), &server, NOW + 5 * DAY - HOUR);
    assert_eq!(manager.status(NOW + 5 * DAY).plan, Plan::Licensed);

    let manager = open_at(dir.path(), &server, NOW);
    assert_eq!(
        manager.status(NOW).free_reason,
        Some(FreeReason::ClockChanged)
    );
    manager.sync(NOW).await.unwrap();
    assert_eq!(manager.status(NOW).plan, Plan::Licensed);
    // 核对过之后以现在的时间为准，重启不再要求联网。
    let manager = open_at(dir.path(), &server, NOW);
    assert_eq!(manager.status(NOW).plan, Plan::Licensed);
}

#[tokio::test]
async fn fresh_license_that_looks_expired_means_a_wrong_clock() {
    let dir = tempfile::tempdir().unwrap();
    let server = FakeServer::start(vec![issued("license")]);
    let manager = open_at(dir.path(), &server, EXP + DAY);
    let error = manager.activate("LBB-1", "", EXP + DAY).await.unwrap_err();
    assert_eq!(error.code, "clock");
}

#[tokio::test]
async fn license_signed_with_a_newer_key_is_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), "otherKey");
    let server = FakeServer::start(vec![]);
    let manager = open_at(dir.path(), &server, NOW);
    manager.sync(NOW).await.unwrap();
    assert_eq!(
        manager.status(NOW).free_reason,
        Some(FreeReason::UnknownKey)
    );
    assert_eq!(stored(dir.path()), Some(fixture("otherKey")));
    assert!(server.actions().is_empty());
}

#[tokio::test]
async fn ticks_go_online_once_a_day_and_report_changes() {
    let dir = tempfile::tempdir().unwrap();
    let server = FakeServer::start(vec![issued("trial"), issued("trial")]);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    let mut manager = open_at(dir.path(), &server, NOW);
    manager.listener = Box::new(move |status| log.lock().unwrap().push(status.plan));

    manager.tick(NOW).await;
    manager.tick(NOW + HOUR).await;
    assert_eq!(server.actions(), ["trial"]);
    manager.tick(NOW + DAY).await;
    assert_eq!(server.actions(), ["trial", "refresh"]);
    // 断网到期：由定时检查报告。
    manager.tick(EXP).await;
    assert_eq!(*seen.lock().unwrap(), [Plan::Free, Plan::Trial, Plan::Free]);
}

#[tokio::test]
async fn builds_without_a_public_key_stay_offline_and_unlimited() {
    let dir = tempfile::tempdir().unwrap();
    let server = FakeServer::start(vec![]);
    let mut manager = open_at(dir.path(), &server, NOW);
    manager.config.keys.clear();
    manager.tick(NOW).await;
    assert_eq!(manager.status(NOW).plan, Plan::NotConfigured);
    assert_eq!(
        manager.activate("LBB-1", "", NOW).await.unwrap_err().code,
        "not_configured"
    );
    assert!(server.actions().is_empty());
}

#[test]
fn versions_released_after_the_update_period_are_treated_as_free() {
    /// `entitled` 样本的更新有效期。
    const UNTIL: i64 = 1_830_000_000;
    let dir = tempfile::tempdir().unwrap();
    let server = FakeServer::start(vec![]);
    save(dir.path(), "entitled");
    for (released_at, plan, reason) in [
        (Some(UNTIL - 1), Plan::Licensed, None),
        (Some(UNTIL), Plan::Licensed, None),
        (
            Some(UNTIL + 1),
            Plan::Free,
            Some(FreeReason::UpdatesExpired),
        ),
        // 自行编译的没有发布时间。
        (None, Plan::Licensed, None),
    ] {
        let manager = open_released(dir.path(), &server, NOW, released_at);
        let status = manager.status(NOW);
        assert_eq!((status.plan, status.free_reason), (plan, reason));
        assert_eq!(status.updates_until, Some(UNTIL));
    }

    let manager = open_at(dir.path(), &server, NOW);
    assert!(!manager.needs_renewal(UNTIL - 1));
    assert!(!manager.needs_renewal(UNTIL));
    assert!(manager.needs_renewal(UNTIL + 1));

    // 没有更新有效期的授权、试用和没有授权的，都不限制更新。
    for name in ["license", "trial"] {
        save(dir.path(), name);
        let manager = open_released(dir.path(), &server, NOW, Some(i64::MAX));
        assert_ne!(manager.status(NOW).plan, Plan::Free, "{name}");
        assert!(!manager.needs_renewal(i64::MAX), "{name}");
    }
    fs::remove_file(dir.path().join(LICENSE_FILE)).unwrap();
    assert!(!open_at(dir.path(), &server, NOW).needs_renewal(i64::MAX));
}

#[tokio::test]
async fn feedback_carries_versions_and_the_local_license() {
    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), "license");
    let ok = (201, r#"{"ok":true,"id":"1"}"#.to_string());
    let server = FakeServer::start(vec![ok.clone(), ok]);
    let manager = open_at(dir.path(), &server, NOW);
    let longest = "字".repeat(1000);
    let content = format!("  {longest}\n");
    manager.submit_feedback(&content, " a@b.c ").await.unwrap();
    // 没有授权文件时不带，也能提交。
    fs::remove_file(dir.path().join(LICENSE_FILE)).unwrap();
    let manager = open_at(dir.path(), &server, NOW);
    manager.submit_feedback("好用", "").await.unwrap();

    let requests = server.requests.lock().unwrap();
    let (action, body) = &requests[0];
    assert_eq!(action, "feedback");
    assert_eq!(body["product"], "lubobao");
    assert_eq!(body["content"], longest);
    assert_eq!(body["contact"], "a@b.c");
    assert_eq!(body["appVersion"], "1.0.0");
    assert_eq!(body["license"], fixture("license"));
    assert!(requests[1].1.get("license").is_none());
}

#[tokio::test]
async fn feedback_failures_are_told_apart_and_keep_the_license() {
    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), "license");
    let server = FakeServer::start(vec![
        rejected(429, "rate_limited"),
        rejected(404, "product_not_found"),
        (500, "{}".into()),
    ]);
    let manager = open_at(dir.path(), &server, NOW);
    // 不合规的不发请求。
    for content in [" \n".to_string(), "字".repeat(1001)] {
        let error = manager.submit_feedback(&content, "").await.unwrap_err();
        assert_eq!(error.code, "invalid_input");
    }
    for expected in [
        "rate_limited",
        "product_not_found",
        "licensing_unavailable",
        // 假服务器答完就关闭，相当于断网。
        "unavailable",
    ] {
        let error = manager.submit_feedback("好用", "").await.unwrap_err();
        assert_eq!(error.code, expected);
    }
    assert_eq!(stored(dir.path()), Some(fixture("license")));
}
