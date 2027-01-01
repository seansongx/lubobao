//! 设备标识和随请求提交的系统信息。
//!
//! 设备标识由系统机器码算出（`kit_license::device_id`），服务端收不到原始机器码，不同软件之间也
//! 对不上。原始机器码只在这里使用，不写日志、不返回给前端。

use std::fs;
use std::path::Path;

use super::PRODUCT;

/// 取不到机器码时用的随机值，存在应用数据目录。
const SEED_FILE: &str = "device-seed";

/// 本机的设备标识。机器码取不到时用存在 `dir` 里的随机值代替（删掉数据目录后会变）；
/// 随机值也存不下来时返回 `None`，免得每次启动都算成一台新设备。
pub fn device_id(dir: &Path) -> Option<String> {
    let source = match kit_license::machine_id() {
        Ok(id) => id,
        Err(error) => {
            log::warn!("录播宝取不到机器码：{error}");
            random_seed(dir)?
        }
    };
    Some(kit_license::device_id(PRODUCT, &source))
}

fn random_seed(dir: &Path) -> Option<String> {
    let path = dir.join(SEED_FILE);
    if let Ok(seed) = fs::read_to_string(&path)
        && seed.trim().len() == 32
    {
        return Some(seed.trim().to_string());
    }
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).ok()?;
    let seed: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    fs::create_dir_all(dir).ok()?;
    fs::write(&path, &seed).ok()?;
    Some(seed)
}

#[cfg(target_os = "macos")]
fn command_output(program: &str, args: &[&str]) -> Option<String> {
    let output = std::process::Command::new(program)
        .args(args)
        .output()
        .ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    let text = text.trim();
    (output.status.success() && !text.is_empty()).then(|| text.to_string())
}

/// 系统里设置的设备名，激活时作为默认值给用户看，可以改。
pub fn device_name() -> String {
    #[cfg(windows)]
    let name = std::env::var("COMPUTERNAME").ok();
    #[cfg(target_os = "macos")]
    let name = command_output("/usr/sbin/scutil", &["--get", "ComputerName"]);
    #[cfg(target_os = "linux")]
    let name = fs::read_to_string("/proc/sys/kernel/hostname").ok();
    name.map(|name| name.trim().to_string()).unwrap_or_default()
}

/// 系统名称和版本，只用于后台显示。
pub fn os_version() -> String {
    #[cfg(windows)]
    let version = windows_registry::LOCAL_MACHINE
        .open(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
        .ok()
        .and_then(|key| {
            let build = key.get_string("CurrentBuildNumber").ok()?;
            let release = key.get_string("DisplayVersion").unwrap_or_default();
            Some(describe_windows(&build, &release))
        });
    #[cfg(target_os = "macos")]
    let version = command_output("/usr/bin/sw_vers", &["-productVersion"])
        .map(|version| format!("macOS {version}"));
    #[cfg(target_os = "linux")]
    let version = fs::read_to_string("/etc/os-release").ok().and_then(|text| {
        text.lines()
            .find_map(|line| line.strip_prefix("PRETTY_NAME="))
            .map(|name| name.trim_matches('"').to_string())
    });
    version.unwrap_or_default()
}

/// 注册表里的 ProductName 在 Windows 11 上仍写着 Windows 10，要按内部版本号判断。
#[cfg(any(windows, test))]
fn describe_windows(build: &str, release: &str) -> String {
    let name = if build.parse::<u32>().is_ok_and(|build| build >= 22000) {
        "Windows 11"
    } else {
        "Windows 10"
    };
    if release.is_empty() {
        format!("{name} ({build})")
    } else {
        format!("{name} {release} ({build})")
    }
}

#[cfg(test)]
mod tests {
    use super::super::fixture::fixture;
    use super::*;

    #[test]
    fn activated_devices_keep_their_id() {
        // 已经激活的用户靠它认出来，变了就会变成没激活。
        assert_eq!(
            kit_license::device_id(PRODUCT, &fixture("machine")),
            fixture("device")
        );
    }

    #[test]
    fn device_id_is_stable_and_hides_the_machine_id() {
        let dir = tempfile::tempdir().unwrap();
        let id = device_id(dir.path()).unwrap();
        assert_eq!(id.len(), 43);
        assert_eq!(device_id(dir.path()).unwrap(), id);
        if let Ok(machine) = kit_license::machine_id() {
            assert!(!id.contains(machine.trim()));
        }
    }

    #[test]
    fn random_seed_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let seed = random_seed(dir.path()).unwrap();
        assert_eq!(random_seed(dir.path()).unwrap(), seed);
    }

    #[test]
    fn names_windows_versions_by_build() {
        assert_eq!(describe_windows("26300", "25H2"), "Windows 11 25H2 (26300)");
        assert_eq!(describe_windows("19045", ""), "Windows 10 (19045)");
    }
}
