//! 把请求发给 xiaofany.com。内容怎么拼、答复怎么读在 `kit-license` 和 `kit-feedback` 里。

use std::time::Duration;

use serde_json::Value;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

/// 没连上，或者没收完答复。不代表授权失效。
#[derive(Debug)]
pub struct Offline;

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

    /// `path` 以 `/` 开头。得到状态码和答复的内容。
    pub async fn post(&self, path: &str, body: &Value) -> Result<(u16, Vec<u8>), Offline> {
        let response = self
            .http
            .post(format!("{}{path}", self.base))
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(offline)?;
        let status = response.status().as_u16();
        let reply = response.bytes().await.map_err(offline)?;
        Ok((status, reply.to_vec()))
    }
}

fn offline(error: reqwest::Error) -> Offline {
    log::warn!("录播宝连接 xiaofany.com 失败：{}", error.without_url());
    Offline
}
