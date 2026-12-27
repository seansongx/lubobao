//! xiaofany.com 授权和反馈接口的请求。只区分两类失败：服务端明确拒绝（带错误码），和其他一切情况
//! （断网、超时、5xx、429、返回的不是约定的 JSON）。后者都不代表授权失效。

use std::time::Duration;

use serde::Deserialize;
use serde_json::{Map, Value};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// 服务端拒绝。`code` 见 xiaofany.com 的接口参考。
    Rejected { code: String, message: String },
    /// 暂时用不了，稍后重试。`code` 只用来给界面选提示：`unavailable`（连不上）、`rate_limited`、
    /// `licensing_unavailable`（服务端出错）。
    Unavailable { code: &'static str, message: String },
}

/// 激活、续期、试用成功时的返回，只取客户端用到的字段。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issued {
    pub license: String,
    /// 建议多少秒后续期。
    pub refresh_after: Option<i64>,
    /// 这个激活码已激活的设备数。
    pub devices: Option<u32>,
}

pub struct Client {
    base: String,
    http: reqwest::Client,
}

impl Client {
    pub fn new(base: &str) -> Self {
        let mut builder = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("lubobao/", env!("CARGO_PKG_VERSION")));
        // 本机的测试服务不能走系统代理。
        if base.starts_with("http://") {
            builder = builder.no_proxy();
        }
        Self {
            base: base.trim_end_matches('/').to_string(),
            http: builder.build().expect("HTTP client configuration is valid"),
        }
    }

    pub async fn issue(&self, action: &str, body: &Map<String, Value>) -> Result<Issued, Failure> {
        let value = self.post(&format!("licenses/{action}"), body).await?;
        serde_json::from_value(value).map_err(|_| unexpected())
    }

    pub async fn post(&self, path: &str, body: &Map<String, Value>) -> Result<Value, Failure> {
        let body = serde_json::to_vec(body).map_err(|_| unexpected())?;
        let response = self
            .http
            .post(format!("{}/api/v1/{path}", self.base))
            .header("Content-Type", "application/json")
            .body(body)
            .send()
            .await
            .map_err(offline)?;
        let status = response.status().as_u16();
        let bytes = response.bytes().await.map_err(offline)?;
        classify(status, &bytes)
    }
}

fn offline(error: reqwest::Error) -> Failure {
    log::warn!("录播宝连接 xiaofany.com 失败：{}", error.without_url());
    unavailable("unavailable", "无法连接服务器，请检查网络后再试")
}

fn unexpected() -> Failure {
    unavailable("licensing_unavailable", "服务暂时不可用，请稍后再试")
}

fn unavailable(code: &'static str, message: &str) -> Failure {
    Failure::Unavailable {
        code,
        message: message.into(),
    }
}

fn classify(status: u16, body: &[u8]) -> Result<Value, Failure> {
    let value = serde_json::from_slice::<Value>(body).ok();
    match (status, value) {
        (200..=299, Some(value)) => Ok(value),
        (429, _) => Err(unavailable("rate_limited", "操作太频繁，请稍后再试")),
        (400..=499, Some(value)) => {
            let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_string);
            match text("code") {
                Some(code) => Err(Failure::Rejected {
                    message: text("error").unwrap_or_else(|| code.clone()),
                    code,
                }),
                None => Err(unexpected()),
            }
        }
        // 5xx，以及接口还没上线、被网关拦下时返回的网页。
        _ => Err(unexpected()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_coded_client_errors_count_as_rejections() {
        assert_eq!(
            classify(
                403,
                r#"{"error":"已作废","code":"license_revoked"}"#.as_bytes()
            ),
            Err(Failure::Rejected {
                code: "license_revoked".into(),
                message: "已作废".into()
            })
        );
        let server_error = "licensing_unavailable";
        for (status, body, expected) in [
            (404, "<!DOCTYPE html>", server_error),
            (400, r#"{"error":"请求参数无效","issues":[]}"#, server_error),
            (
                429,
                r#"{"error":"太快","code":"rate_limited"}"#,
                "rate_limited",
            ),
            (429, "Too Many Requests", "rate_limited"),
            (500, "{}", server_error),
            (503, r#"{"error":"没有配置","code":"x"}"#, server_error),
            (302, "", server_error),
            (200, "ok", server_error),
        ] {
            match classify(status, body.as_bytes()) {
                Err(Failure::Unavailable { code, .. }) => {
                    assert_eq!(code, expected, "{status} {body}");
                }
                other => panic!("{status} {body}: {other:?}"),
            }
        }
        assert!(classify(200, br#"{"ok":true}"#).is_ok());
    }
}
