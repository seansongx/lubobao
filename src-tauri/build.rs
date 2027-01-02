fn main() {
    // Windows 安装程序的脚本，tauri.conf.json 的 installerHooks 指向它
    kit_installer::write(
        "gen/installer.nsh",
        kit_installer::Warning {
            zh: "正在录制的话，请点「取消」，先从托盘图标的菜单退出，等录制保存好再安装。",
            en: "If it is recording, click Cancel, quit it from the tray icon menu so the recordings \
                 are saved, then run this installer again.",
        },
    )
    .expect("写不了安装脚本 gen/installer.nsh");
    tauri_build::build();
}
