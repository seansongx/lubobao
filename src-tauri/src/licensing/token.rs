//! 授权文件的本地验证。格式由 xiaofany.com 定：`base64url(JSON) + "." + base64url(签名)`，
//! Ed25519 签的是第一段的字符本身。这里只做验证，不看是否过期（由上级模块结合时钟判断）。

use aws_lc_rs::digest::{SHA256, digest};
use aws_lc_rs::signature::{ED25519, UnparsedPublicKey};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LicenseKind {
    /// 用激活码激活的正式授权。
    License,
    Trial,
}

/// 授权文件的内容。`max_rooms`、`updates_until` 没有时表示不限。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Payload {
    v: u32,
    kid: String,
    product: String,
    pub kind: LicenseKind,
    device: String,
    /// 签发、到期时间（Unix 秒）。
    pub iat: i64,
    pub exp: i64,
    /// 激活码的最后一组，显示用。
    pub tail: Option<String>,
    pub max_devices: Option<u32>,
    pub max_rooms: Option<u32>,
    /// 更新有效期（Unix 秒）。
    pub updates_until: Option<i64>,
}

/// 一把签名公钥。`kid` 是公钥 SHA-256 的前 8 位十六进制，与服务端算法相同。
#[derive(Debug, Clone)]
pub struct PublicKey {
    kid: String,
    raw: Vec<u8>,
}

impl PublicKey {
    /// 从后台显示的 base64 公钥（32 字节）得到；格式不对时返回 `None`。
    pub fn parse(text: &str) -> Option<Self> {
        let raw = STANDARD.decode(text.trim()).ok()?;
        if raw.len() != 32 {
            return None;
        }
        let kid = digest(&SHA256, &raw).as_ref()[..4]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Some(Self { kid, raw })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Invalid {
    /// 格式或签名不对，或不是给本软件的。
    Malformed,
    /// 签名密钥不在内置的列表里：多半是服务端换了密钥，要更新软件。
    UnknownKey,
    /// 是另一台设备的授权文件（例如复制了数据目录）。
    OtherDevice,
}

/// 验证签名，并核对软件、设备和密钥编号。
pub fn verify(
    token: &str,
    keys: &[PublicKey],
    product: &str,
    device: &str,
) -> Result<Payload, Invalid> {
    let (body, signature) = token.split_once('.').ok_or(Invalid::Malformed)?;
    let signature = URL_SAFE_NO_PAD
        .decode(signature)
        .map_err(|_| Invalid::Malformed)?;
    let json = URL_SAFE_NO_PAD
        .decode(body)
        .map_err(|_| Invalid::Malformed)?;
    let payload: Payload = serde_json::from_slice(&json).map_err(|_| Invalid::Malformed)?;
    let key = keys
        .iter()
        .find(|key| key.kid == payload.kid)
        .ok_or(Invalid::UnknownKey)?;
    UnparsedPublicKey::new(&ED25519, &key.raw)
        .verify(body.as_bytes(), &signature)
        .map_err(|_| Invalid::Malformed)?;
    if payload.v != 1 || payload.product != product {
        return Err(Invalid::Malformed);
    }
    if payload.device != device {
        return Err(Invalid::OtherDevice);
    }
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::super::fixture::{fixture, keys};
    use super::*;

    fn check(name: &str) -> Result<Payload, Invalid> {
        verify(&fixture(name), &keys(), "lubobao", &fixture("device"))
    }

    #[test]
    fn key_id_matches_the_server() {
        assert_eq!(keys()[0].kid, fixture("kid"));
        assert!(PublicKey::parse("").is_none());
        assert!(PublicKey::parse("c2hvcnQ=").is_none());
    }

    #[test]
    fn accepts_tokens_signed_by_the_server() {
        let license = check("license").unwrap();
        assert_eq!(license.kind, LicenseKind::License);
        assert_eq!(license.exp, 1_802_592_000);
        assert_eq!(license.tail.as_deref(), Some("3VDR0"));
        assert_eq!(license.max_devices, Some(3));
        // 没有这两个字段表示不限。
        assert_eq!(license.max_rooms, None);
        assert_eq!(license.updates_until, None);

        let trial = check("trial").unwrap();
        assert_eq!(trial.kind, LicenseKind::Trial);
        assert_eq!(trial.tail, None);

        let entitled = check("entitled").unwrap();
        assert_eq!(entitled.max_rooms, Some(10));
        assert_eq!(entitled.updates_until, Some(1_830_000_000));
    }

    #[test]
    fn rejects_tokens_for_other_products_devices_and_keys() {
        assert_eq!(check("otherProduct"), Err(Invalid::Malformed));
        assert_eq!(check("otherDevice"), Err(Invalid::OtherDevice));
        assert_eq!(check("otherKey"), Err(Invalid::UnknownKey));
    }

    #[test]
    fn rejects_altered_or_malformed_tokens() {
        let token = fixture("license");
        let (body, signature) = token.split_once('.').unwrap();
        let entitled = fixture("entitled");
        let other_signature = entitled.split_once('.').unwrap().1;
        for bad in [
            String::new(),
            body.to_string(),
            format!("{body}."),
            format!("{body}.{signature}.x"),
            // 换成另一份文件的签名。
            format!("{body}.{other_signature}"),
            format!("e30.{signature}"),
        ] {
            assert_eq!(
                verify(&bad, &keys(), "lubobao", &fixture("device")),
                Err(Invalid::Malformed),
                "{bad}"
            );
        }
    }
}
