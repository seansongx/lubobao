---
status: shipped
scope: 上线范围与验收状态、与 StreamCap 的有意差异、实现阶段和平台登记；不含界面视觉规则和发版操作步骤
---

# 录播宝功能地图

首个可验收版本应让用户完成一件事：添加一个抖音直播间，离开任务页，开播后自动录制，下播后找到并播放本地文件。每个环节都要能看出当前状态，以及出错后可以做什么。

**基线**：2026-11-22 核对本地 StreamCap 快照（提交 `e1e8dbf`，2026-08-08），`config/version.json` 标记为 1.0.3、解析内核 4.0.10。以下盘点来自源码与默认配置，尚未逐项运行上游验证。

## 上线范围（0.1.0 公开测试版）

0.1.0 是首个公开发布的版本，2026-11-23 发布。发布时「桌面行为」「发布」「自动更新」三项仍是「待验证」，缺的是 macOS、Linux 实机和正式升级链路，见各行说明。之后加入的能力见「0.1.0 之后已加入」，还没做的见「后续范围」。

「验收状态」一列只依据已有记录（各模块交接笔记、提交记录、CI 运行结果）：「已验证」写明依据，「待验证」写明还缺什么。2026-11-23 整理。

| 方面 | 上线要求 | 验收方式 | 验收状态 |
| --- | --- | --- | --- |
| 平台 | 抖音、快手：上游 README 列出的链接形式都能添加；检测开播、自动录制、下播收尾 | 每个平台用真实直播间完成一次「开播自动录 → 下播收尾 → 文件可播放」 | **已验证**。抖音：五种链接形式解析通过；Windows 正式安装包实机验收（release.yml 运行 45102105765 的 `lubobao_0.1.0_windows_x64-setup.exe`，通过 WebView2 远程调试在页面里操作）中，正在直播的 696593955157 添加后约 4 秒自动录制，约 60 秒后手动停止，TS 和转出的 MP4 均 61.5 秒、h264+aac、完整解码 0 错误。下播收尾（剩余实机验收（2026-11-22，Windows，main `a1f668d`），用 release 构建的 `lubobao-cli run`，检测间隔 60 秒，其余默认设置；桌面版共用同一套核心，但这一项没有在桌面版上走）：快手 `u/JYang0072`（CFM绝洋）限流退避后自动录制，主播下播后 ffmpeg 退出、记「录制结束」、转 MP4、记「已下播」，任务回到「等待开播」并继续检测，主播网页显示「主播尚未开播」；TS 和 MP4 各 1:50、h264+aac、各解码 2758 帧 0 错误。抖音 696593955157 自动录制约 1.5 小时（中途断流 12 次，每次收尾后约 4 秒续录，30 分钟分段正常），最后一段收尾、转 MP4、记「已下播」，任务回到「等待开播」；最后一段 TS 和 MP4 各解码 624 帧 0 错误，13 个 TS 都有对应 MP4。抖音下播只以录播宝自己连续几轮检测返回未开播为依据，没有网页确认（直播间网页一直停在加载中） |
| 直播间 | 任务表（七种状态、排序、按平台和状态筛选、搜索、多选批量启停和删除）；添加对话框（识别链接、重复提示）；编辑；右侧详情（三条状态、最近动态、打开文件夹） | 浏览器假数据下逐项操作；真实应用中添加、暂停、删除各一次 | **已验证**。浏览器假数据（剩余实机验收（2026-11-22，Windows，main `a1f668d`））逐项通过：七种状态及文字、按主播和大小排序（升降序）、按平台和状态筛选及清除筛选、按主播名/房间号/快手号搜索、多选批量暂停/开始监控/删除（含确认框）、添加时识别抖音短链和快手链接、不支持的平台给出原因、重复提示（查看/取消/仍然添加）、编辑（录制中改链接的提示、改画质和备注、改成重复链接的提示）、右侧详情三条状态、当前录制和最近动态。真实应用：开发版（标识 `com.xiaofany.lubobao.dev-acceptance`）在界面上添加并删除各一次；Windows 正式安装包实机验收（release.yml 运行 45102105765 的 `lubobao_0.1.0_windows_x64-setup.exe`，通过 WebView2 远程调试在页面里操作）中在界面上添加 5 个直播间，暂停监控后恢复能重新录制。详情的「打开文件夹」由用户在真实应用里手动点过，结果正常（2026-11-23） |
| 调度 | 按检测间隔轮询、每平台并发上限、失败退避重试、仅通知模式、手动停止后保持停止、断流后重新检测 | 本地样本流可重复测试；真实直播间验证一次 | **已验证**。单元测试（假平台、假引擎、暂停时钟）覆盖轮询、每平台并发上限、退避重试、仅通知、手动停止后保持停止；CLI 端到端测试用本地样本流验证开始录制、`stop`、断流后自动续录（Windows 本机、CI 三平台和 Linux 容器）。真实直播间 78092960160（2026-11-22，Windows）：开播约 6 秒后自动录制，手动停止后下一轮检测不再录制，暂停后恢复立即续录；「仅通知」任务开播只发通知、没有启动 ffmpeg |
| 录像库与动态 | 按目录浏览录像、返回上级、用系统播放器打开、在文件夹中显示；动态按时间列出、按任务和类型筛选 | 含中文路径；目录不存在时有说明；重启后动态仍在 | **已验证**。单元测试覆盖中文路径、根目录不存在或是文件、越界路径、分段排序；Windows 正式安装包实机验收（release.yml 运行 45102105765 的 `lubobao_0.1.0_windows_x64-setup.exe`，通过 WebView2 远程调试在页面里操作）中，录像库在「抖音 / 莉莉」下列出 TS 和 MP4，动态有开始录制、录制结束、开始转为 MP4、已转为 MP4，重启后全部动态仍在。「用系统播放器打开」和「在文件夹中显示」由用户在真实应用里手动点过，结果正常（2026-11-23） |
| 设置 | 保存目录、检测间隔、默认画质、格式与分段、磁盘阈值、录后转 MP4、代理、各平台 Cookie、FFmpeg 组件（状态、重新校验、重试）、关于（版本、许可证、第三方声明、问题反馈：软件内提交、提交 GitHub issue、打开日志位置） | 修改后重启仍生效；非法值有提示 | **已验证**。Windows 正式安装包实机验收（release.yml 运行 45102105765 的 `lubobao_0.1.0_windows_x64-setup.exe`，通过 WebView2 远程调试在页面里操作）：保存目录改为测试目录（原生文件夹对话框无法自动操作，改用 `update_settings` 写入，设置页显示新路径）、在界面上关开「录制完成后转为 MP4」，重启后两项都保留；「关于」显示 0.1.0、许可证和第三方声明，「检查更新」提示已是最新版本。非法值：后端校验返回 `invalid_input`，界面把错误挂到字段上（浏览器假数据和开发版实机都跑过，含 Cookie 换行被拒）。FFmpeg 组件（剩余实机验收（2026-11-22，Windows，main `a1f668d`），开发版，用指向无人监听端口的 `HTTPS_PROXY` 模拟断网）：首次下载失败时状态栏和「组件」显示失败原因和「重试」；起本地代理恢复网络后点「重试安装」，约 17 秒从 npmmirror 下载、校验后变为「可用」（9.0.2）；「重新校验」约 3 秒回到「可用」，没有重新下载 |
| 输出 | TS 分段录制；录后转 MP4，默认保留原件；转码失败保留原件 | 转出的 MP4 可播放 | **已验证**。实机抖音 78092960160：TS 分段（10 秒分段）录制，录后转出的 4 个、5 个、5 个 MP4 用 `ffmpeg -v error` 完整解码无输出，默认保留 TS，打开「转换后删除原文件」时 TS 被删除（2026-11-22）。转码失败保留原件由样本测试覆盖（损坏输入、空间不足、退出中止） |
| 桌面行为 | 关闭窗口隐藏到托盘、托盘菜单；有录制时退出先确认并正常收尾；开播、录制失败的系统通知；单实例 | 托盘恢复后状态一致；退出后没有残留 ffmpeg | **待验证**。Windows 已验证：开发版（2026-11-22，程序内部触发）关窗三选一、隐藏期间继续录制、托盘恢复后状态一致、全部暂停/恢复、开播通知、有录制时退出确认、收尾后没有残留 ffmpeg 且文件可播放，托盘图标、单击和右键菜单由用户手动确认；Windows 正式安装包实机验收（release.yml 运行 45102105765 的 `lubobao_0.1.0_windows_x64-setup.exe`，SHA-256 与 SHA256SUMS.txt 一致；通过 WebView2 远程调试在页面里操作）中，关窗弹出三选一，最小化到托盘后录制文件持续增长，再次启动 exe 时第二个进程退出、原窗口重新显示、录制不中断（单实例），有录制时退出先确认，约 1 秒收尾退出，没有残留 ffmpeg，TS 完整解码 0 错误。macOS（Mac mini M4，Release 草稿里的 0.3.0 arm64 dmg，2026-11-30；直播间用同版本 CLI 写进应用数据库，界面没有操作）：启动后约 13 秒自动开始录 B站 HTTPS 流，FFmpeg 带着 `SSL_CERT_FILE=/etc/ssl/cert.pem`；用 Dock「退出」同样的方式（AppleScript `quit`）退出，约 1 秒收尾，没有残留 ffmpeg，动态记「录制结束：应用退出」，78 秒的 TS 完整解码 0 错误。Linux（WSL2 Ubuntu 24.04，WSLg）：0.2.0 AppImage 和按 0.3.0 配置构建的 deb 能启动，界面正常，自动下载 FFmpeg；SIGTERM 后约 0.5 秒退出，没有残留进程。缺：macOS 的关窗、菜单栏图标、通知、有录制时退出的确认（要在屏幕前操作）；Linux 的托盘、通知和单实例（WSLg 没有托盘，要等真实 Linux 桌面）。Windows 注销、关机时的兜底收尾（走 `RunEvent::Exit`，代码已有）用户决定不做实机验证（2026-11-23） |
| Linux 命令行（无界面） | 独立的命令行程序，不依赖 Tauri、GTK 或 WebKit，复用同一套核心逻辑：后台常驻监控并自动录制；用子命令添加、查看、暂停、删除直播间，停止录制，查看和修改设置；FFmpeg 自动下载或指定系统 ffmpeg；日志输出到终端；收到 SIGINT、SIGTERM 时正常收尾；提供 systemd 服务示例。Docker 镜像：推送到 GHCR，amd64、arm64 多架构，内置已校验的 FFmpeg，数据和录像挂载到卷，时区可配置，`docker stop` 时正常收尾；附 `docker compose` 示例 | 在没有图形环境的 Linux（CI 或容器）中跑通「添加 → 开播自动录 → 停止 → 文件可播放」；x64、arm64 各打一个包；镜像在 CI 中构建，并用同样流程验证一次。 | **已验证**（容器与 CI 范围）。main `2179cc7` 的 CLI workflow 全部通过：x64、arm64 musl 构建，CLI 自己下载 FFmpeg，端到端测试（`run` → `add` → 开始录制 → `stop` → 断流 → SIGTERM 收尾，文件可解码）；amd64、arm64 镜像内同样的端到端测试和 `docker stop` 检查也通过（2026-11-23）。镜像推送到 GHCR 只在 `v*` 标签时进行，0.3.0 发布时 `0.3.0` 和 `latest` 都已推送。真实直播间（2026-11-30，WSL2 Ubuntu 24.04）：release 的 0.2.0 x64 包 SHA-256 校验通过，自己装好 FFmpeg 9.0.2，能读 HTTPS；B站直播间添加后约 6 秒开始录制，SIGTERM 后收尾退出，没有残留 ffmpeg，77 秒的 TS 完整解码 0 错误。Docker（`latest`，当时是 0.2.0）按 compose 示例启动，用内置 FFmpeg，时区设置生效，添加后约 3 秒开始录制，`docker compose stop` 后收尾退出，卷里 64 秒的 TS 完整解码 0 错误。还没等到主播下播，所以下播收尾没有在真实直播间验证 |
| 发布 | GitHub Actions 在 Windows、macOS、Linux 上跑测试；打包 Windows 安装包、macOS（arm64、x64）、Linux（AppImage、deb）；应用图标；版本号。GitHub Release 由人工发布后，Actions 把安装包上传到 xiaofany.com 分发平台（R2，dl.xiaofany.cn）。官网 lubobao.xiaofany.com 部署在国内备案服务器，页脚显示备案号；下载区读取 xiaofany.com 的版本接口，下载按钮走 `xiaofany.com/dl/lubobao/…`，GitHub Releases 作为备用。macOS 只做 ad-hoc 签名，官网提供 `curl … install.sh \| sh` 一键安装（校验 SHA-256），下载页和 Release 说明写清首次打开步骤 | Windows 实机安装、运行全流程；macOS、Linux 由 CI 构建和测试，实机验收待有设备；安装脚本在 CI 的 macOS 上跑通一次。 | **待验证**。已验证：三平台 Test 通过；手动运行 release.yml 打出 Windows NSIS、macOS arm64/x64 dmg、Linux AppImage/deb 和 CLI 压缩包（main `2179cc7`，2026-11-23）；Install scripts workflow 在 macOS runner 上跑通 `install.sh`（对接本地假 `/asset` 服务器）；Windows 正式安装包实机验收（release.yml 运行 45102105765 的 `lubobao_0.1.0_windows_x64-setup.exe`，SHA-256 与 SHA256SUMS.txt 一致；通过 WebView2 远程调试在页面里操作）：静默安装 → 首次启动后台下载 FFmpeg 9.0.2（约 15 秒，期间界面可用）→ 设置 → 添加直播间 → 自动录制 → 手动停止 → 关窗到托盘 → 有录制时退出 → 重启恢复 → 静默卸载，全流程通过（卸载后保留应用数据和一个注册表键，见下文「已知问题」）。v0.1.0 正式发布（2026-11-23，标签指向 `c6cfc20`）：release.yml 全部 job 通过，正式密钥签出四个平台的更新包，`latest.json` 四个平台齐全；人工发布后 publish-xiaofany.yml 和 docker-latest.yml 通过，xiaofany.com 版本接口和 Tauri 升级接口返回 0.1.0（0.1.0 自己查询返回 204），`/dl/lubobao/win` 下载的安装包 SHA-256 与清单一致，`latest.json` 已写入更新说明，Docker `latest` 与 `0.1.0` 为同一摘要。官网 lubobao.xiaofany.com 已上线（Deploy website 通过），页脚有备案号，下载区显示 v0.1.0、大小和 SHA-256，`install.sh` 以 `text/plain` 返回。macOS（Mac mini M4，2026-11-30）：线上 `install.sh` 装好 0.2.0 arm64，SHA-256 校验通过，ad-hoc 签名，没有隔离属性，不需要额外放行；首次启动自动下载 FFmpeg 9.0.2。同一天发现 0.2.0 macOS 版录不了 HTTPS 流（分发的 FFmpeg 找不到 CA 证书），0.2.0 的 deb 也装不上（包名「录播宝」不合法，dpkg 拒绝）。两个问题都在 0.3.0 修复：macOS 见下文「macOS 的 FFmpeg 证书」，deb 见 `docs/specs/release.md`。0.3.0 草稿里的 deb 包名是 `lubobao`；在 WSL 里按同样配置构建的 deb 能用 apt 安装，菜单名是「录播宝」。缺：手动装 dmg 时的放行步骤；x64 dmg 实机；在真实 Linux 桌面上装 AppImage 和 deb |
| 自动更新 | 用 `tauri-plugin-updater` 做应用内自动更新：启动时和「关于」里检查 xiaofany.com 的 Tauri 升级接口，显示版本和更新说明，下载时显示进度，校验更新签名后安装并重启；有录制时先确认，按退出流程收尾后再安装。更新签名私钥只存在 GitHub Secrets 里。deb 安装的用户如果插件不支持，就提示手动下载 | 从旧版本升级到新版本：Windows 实机验证一次，macOS、Linux AppImage 待有设备；签名不符时拒绝安装；没有新版本时提示已是最新。**进度：已实现待验证**（2026-11-22）：设置 →「关于」的检查更新和「自动检查更新」开关（`auto_check_update`，默认开，启动约 10 秒后检查一次）；更新对话框（版本、更新说明、重要更新提示、下载进度、有录制时确认、收尾后安装重启）；请求带本机随机 `X-Client-Id`；`requireSignedVersion`。Windows 实机（一次性测试密钥、标识 `com.xiaofany.lubobao.dev-updater`、127.0.0.1 假升级服务器，调试构建 NSIS）：自动检查弹出 0.1.1；另一把密钥签的包和改过一个字节的包都被拒绝，应用继续运行 0.1.0；没有新版本提示「已是最新版本」，服务器 500 提示检查失败；正常包下载、安装后自动重启为 0.1.1（注册表、文件版本、应用内版本一致），新版本检查得到 204。有录制时的完整路径也在同一实机环境验证（三个真实直播间当时都未开播，改用调试构建启用 `lubobao-core/e2e`，本地 HTTP 实时 FLV 当直播源，不改代码）：录制中「下载并安装」弹出确认；选「稍后」后录制继续写同一文件、版本不变；确认后约 1 秒收尾，动态记 `record_end`（35 秒）和「未转为 MP4，原 TS 文件已保留」，录制用的 ffmpeg 退出，TS 无错误解码；约 8 秒后以 0.1.1 重启，任务仍为监控中，随即检测到开播并开始新录制，再退出时第二个文件也能解码；正式公钥（Key ID `4035E163D0D25602`）已写入 `tauri.conf.json`；审查后的修复也在 Windows 实测（2026-11-22）：签名正确但不是安装包的更新包让 install 在收尾后失败，对话框标题「安装更新失败」，只有「重启录播宝」、没有关闭按钮，按 Esc 不关闭，录制已收尾（record_end、ffmpeg 退出、文件可解码）；收尾前调用重启命令被拒绝；点重启后以原版本启动并恢复录制。升级接口不回数据时 30.2 秒报检查失败、按钮恢复；下载中途不再发数据时 30.3 秒报下载失败，录制不受影响；macOS、Linux AppImage 待有设备 | **待验证**。Windows 已用一次性测试密钥和本地假升级服务器验证（见左栏）。GitHub 备用线路（2026-11-23）：xiaofany.com 检查失败时改查 GitHub `latest.json`，下载失败时从 GitHub 下载同一版本，由 `src-tauri/tests/updater_fallback.rs` 用本地假服务器覆盖（检查出错、超时、204 不兜底、下载失败换线、版本不同不下载、签名不符不换线）。Windows 正式升级链路（2026-11-30，本机，GitHub Release 的 0.2.0 安装包 SHA-256 校验通过后静默安装，通过 WebView2 远程调试在页面里操作）：启动约 10 秒后自动弹出「发现新版本 v0.3.0」，显示完整的更新说明；点「下载并安装」后从 xiaofany.com 下载，验签后启动安装器。第一次安装器停在「安装中止：权限不足，无法关闭 录播宝，请关闭后再试」，应用没有更新，也没有重启。原因是插件启动安装器后才 `std::process::exit`，安装器的 Restart Manager 检查碰上还没退完的旧进程，报无权关闭（Tauri 2.12.6 的 NSIS 模板 `CheckIfAppIsRunning`）；这是偶发的竞争。关掉安装器、重新打开 0.2.0 再装一次，安装器正常完成，约 4 秒后自动重启为 0.3.0（注册表、文件版本、应用内版本一致），重启后检查没有新版本。修复（0.4.0 起）：`src-tauri/windows/hooks.nsh` 加了安装前钩子，只在更新模式下用 Restart Manager 最多等 10 秒，等旧进程退出后再交给模板检查。CI 打出的安装包在本机验证：用更新器的参数 `/P /UPDATE /R` 运行，3 秒后结束旧进程，安装器 4 秒后正常完成并重启；旧进程一直不退时，安装器等约 10 秒后由模板关闭旧进程，正常完成；不带 `/UPDATE` 的静默安装不等待（1.1 秒完成）。修复随 0.4.0 的安装器发出，从 0.3.0 升级到 0.4.0 时生效，还没有在真实升级中验证。0.4.1 之后这个钩子移到 desktop-kit 的 `kit-installer`，由 `src-tauri/build.rs` 生成。缺：真实 GitHub 线路的检查和下载；macOS、Linux AppImage 的应用内升级 |
| 授权与反馈（0.4.0） | 试用、激活、每天核对、解绑、作废、更新有效期、免费版上限和软件内反馈，规则见[授权与反馈](licensing.md)；`lubobao-cli` 和 Docker 不受影响 | 对 xiaofany.com 正式服务走完整个流程；macOS 和 Linux 至少验证设备标识和激活 | **已验证**（2026-12-27，正式服务和正式公钥）。Windows（调试构建，直接调用应用命令）：首次启动自动试用、错误的激活码、设备数已满、激活、续期、重启、解绑、更新到期前后发布的版本、延长有效期后自动恢复、作废后退回试用、提交反馈。macOS arm64（Mac mini）和 Linux（WSL2，AppImage）用 CI 打的安装包：设备标识重启后不变，授权文件验签、启动时续期、解绑后退回试用；激活请求由脚本代发，没有在界面上点。没有测：真实付款和付款续费 |

### 已知问题（0.1.0）

来自 Windows 正式安装包实机验收（release.yml 运行 45102105765）：

1. 卸载后保留应用数据目录 `%LOCALAPPDATA%\com.xiaofany.lubobao`（含 FFmpeg、数据库，约 165 MB）和注册表键 `HKCU\Software\Song\录播宝`。这是 Tauri NSIS 模板的默认行为，静默卸载无法选择删除。不阻塞发版，留到后续版本处理。

同一次验收发现的另外 3 个问题已在 main `48ffa57`（提交 `d5a3de8`）修复，有单元测试和 CLI 端到端测试覆盖，还没有在新打的安装包上实机复验：

- 分段录制时详情和动态显示文件名模板 `…_%03d.ts`：现在显示第一个分段 `…_000.ts`，「录制结束」写实际写出的文件和分段数。
- 手动「停止录制」没有记成用户操作：「录制结束」现在写明原因（手动停止、暂停监控、应用退出、直播结束或断流、网络错误）。
- 手动停止后没有「重新开始录制」的入口：详情面板新增「重新开始录制」，命令行新增 `lubobao-cli start`。

### 0.1.0 之后已加入

- **0.2.0（已发布）**：平台从 2 个增加到 25 个，逐个平台的行为和验证结果见「平台登记」；添加直播间时可以粘贴整段分享文字，并认更多链接形式（见「有意差异 · 链接输入」）；应用日志写入系统日志目录。
- **0.3.0（2026-11-30 发布）**：接通 9 个此前只有默认值的设置项：文件名带标题、去除表情符号、按日期和标题建子目录、时间字幕、FLV 直接下载、录后脚本、新直播间默认仅通知，见「有意差异 · 命名、字幕、直接下载和录后脚本」。「关于」里加了问题反馈入口。另外修了两个问题：macOS 录不了 HTTPS 流，deb 装不上（见「发布」一行）。
- **0.4.0（2026-12-28 发布）**：桌面版加入试用、免费版 3 个直播间的上限、激活码和软件内反馈，规则见[授权与反馈](licensing.md)；使用自己安装的 FFmpeg 9.1 时录制失败的问题已修复；Windows 应用内更新时，安装器先等旧进程退出（见「自动更新」一行）；YouTube 直播间录不了的问题已修复（yt-dlp 加 `mweb` 客户端，见「有意差异 · YouTube 解析」）。
- **0.4.1（2027-01-01 发布）**：虎牙录制时报 403，或者录几秒就断开的问题已修复（见「有意差异 · 虎牙解析」）。

### 后续范围

以下能力还没有实现，范围清单继续保留：

- 录制格式：`video_format` 只支持 TS（FLV 直接下载时为 FLV），其余视频和音频格式要等转码功能。
- 按直播间单独设置格式、分段和监控时间；目前每个直播间只能单独设画质、仅通知和备注。
- 平台：Bigo（原因见「待实现 · Bigo」）；上游默认代理名单里的 pandalive、winktv、flextv、popkontv、liveme、shopee、lang，以及上游 README 列出的其余平台。
- 桌面通知以外的通知渠道（钉钉、企业微信、飞书、Bark、ntfy、Server酱、Telegram、邮件）。
- 应用内播放器（直播与录像预览）、任务网格视图。
- 按时间窗定时监控、定时关机。
- 英文界面、统计与公告、Web 远程管理。

不做代码签名（Windows 证书、Apple Developer ID），原因见[决策 0001](../decisions/0001-不做代码签名.md)。

## 用户从哪里进入

| 入口 | 用户能做什么 | StreamCap 参考入口 |
| --- | --- | --- |
| 任务列表 | 添加直播间、搜索主播、按平台和状态筛选、选择多项启停；查看未开播、正在检查、正在录制及失败原因 | `recordings_view.py`、`recording_filters.py` |
| 任务详情 | 编辑链接、画质、格式、分段和监控时间，处理重复链接提示，预览直播 | `recording_dialog.py`、`recording_card.py` |
| 录像文件 | 从保存目录逐级浏览、返回上级、预览本地录像；空目录和目录失效时给出明确反馈 | `storage_view.py`、`video_player.py` |
| 设置 | 配置录制默认值、输出命名、磁盘阈值、平台代理、Cookie、账号和通知渠道；恢复默认值 | `settings_view.py`、`config/default_settings.json` |
| 首页、帮助与关于 | 查看任务概况、公告、快捷操作、快捷键、版本及更新信息 | `home_view.py`、`help_dialog.py`、`about_view.py` |
| 托盘与退出 | 隐藏或恢复窗口，处理监控或录制中的退出请求，设置定时关机 | `app/lifecycle/`、`scheduled_shutdown.py` |

## 状态、默认行为与有意差异

**状态判定**：任务是否启用监控、直播间是否开播、录制文件是否正在写入应分别记录。例如「已开播＋仅通知」与「已开播＋磁盘不足」都没有写文件，但前者是正常结果，后者需要用户处理。界面重开后以 Rust 返回的快照恢复状态。参考 `recording_status_model.py`、`record_manager.py` 和 `stream_manager.py`。

**默认行为对照**：上游默认每 180 秒轮询、每平台最多 3 个并发请求、输出 TS、每 1800 秒分段、录后转 MP4 并保留原件。后续逐项确定录播宝默认值；有意修改时，在对应功能项记录差异及验收结果。

**有意差异 · FFmpeg 获取**：上游在 Windows 上从蓝奏云分享链接下载压缩包，在 macOS 和 Linux 上调用 `brew`、`yum` 或 `apt` 安装，均不校验文件（`app/scripts/ffmpeg_install.py`）。录播宝改为下载公用 npm 包 `@seankit/ffmpeg` 中当前平台的包（FFmpeg 9.0.2 GPL 构建，只取 `ffmpeg`），按固定 SHA-256 校验后安装。

**macOS 的 FFmpeg 证书**（0.3.0 起）：`@seankit/ffmpeg` 的 macOS 版静态链接 OpenSSL，默认的 CA 证书路径是构建机上的 `/Volumes/ffmpeg_arm64/tool/openssl/cert.pem`，在用户机器上不存在，所以 0.2.0 在 macOS 上录 HTTPS 流都会报 `certificate verify failed`。0.3.0 起录制时给 FFmpeg 设置 `SSL_CERT_FILE=/etc/ssl/cert.pem`；用户自己设了 `SSL_CERT_FILE` 或 `SSL_CERT_DIR` 时不覆盖。Linux 版（BtbN 构建）和 Windows 版没有这个问题。

**有意差异 · 链接输入**（2026-11-24，已实现待验证）：StreamCap 添加直播间时只去掉首尾空白，整段输入当作链接。App 分享出来的是一段文字（如「【xx的直播】 https://v.douyin.com/abc/ 复制此链接…」），录播宝在核心的所有入口（解析、添加、编辑链接、判重规范化，桌面端和命令行共用）先取出其中的链接：取第一个 `http(s)://` 开头、由 URL 合法字符组成的片段，遇到空白、中文或全角标点就停，再去掉末尾的句号、逗号、多余的右括号等；没有 `http(s)://` 时取第一个形如「域名/路径」的片段（如直接粘 `live.douyin.com/123`）。任务里保存的是取出的链接。输入里完全没有链接时提示「没有在输入中找到链接」，不再说「暂不支持这个平台」。浏览器假数据（`mock-api.ts`）做同样的提取。

**有意差异 · 抖音解析**（参考 StreamGet v4.0.10，提交 `e57e548`）：
- 取流请求头只带 User-Agent 和 Referer，用户 Cookie 不发给视频 CDN；上游取流时不带请求头，检测时会把用户 Cookie 发给 CDN。
- 接口状态 10011（「Request params error」附「当前服务繁忙」）按可重试处理，不判为链接无效：不存在的抖音号与服务繁忙返回完全相同，无法区分。4001038 仍判为直播间不存在。
- 接口缺少原画地址时跳过原画、继续使用其他档位，上游会报错。
- 网页主页链接直接从链接中取 `sec_uid`，省去上游的第一次请求，结果相同。
- 同一主播的直播间链接和主页链接可能得到不同的房间标识，按 `anchor_id`（`sec_uid`）去重。
- 抖音号和 `sec_uid` 只接受字母、数字和 `_.-`，其他字符判为链接无效（以前链接后面跟着文字时，文字会被编码进路径当成抖音号）。
- 额外认主站看直播的地址 `www.douyin.com/root/live/{web_rid}`（走网页流程，规范化为 `live.douyin.com/{web_rid}`），以及分享短链在浏览器里跳到的 `webcast.amemv.com/douyin/webcast/reflow/{room_id}?sec_user_id=…`（直接走 App 接口）和 `www.iesdouyin.com/share/user/{sec_uid}`（按主页处理）；上游只在短链跳转时遇到后两种。`www.douyin.com/follow/live/…` 和带 `live_web_rid` 的多段路径没有找到真实样本，暂不支持。

**有意差异 · 快手解析**（参考 StreamGet v4.0.10 `KwaiLiveStream`）：
- 先完整解析页面状态（把 JavaScript `undefined` 换成 `null`），失败时退回上游只截取 `liveStream` 片段的做法。上游的正则截断在 `errorType` 之前，会把所有错误都报成「IP 被封」。
- 「错误代码22」和空页面无法与限流区分，按可重试处理；登录提示判为需要登录，验证码和「太频繁」判为限流，不存在、封禁、注销判为链接无效。
- 用户 Cookie 只用于用户信息接口的预检；该接口返回验证码或无法识别时退回房间页，上游会直接失败。房间页和取流都不带 Cookie。
- 录制前对选中的 FLV 做一次 HEAD 探测，连接失败时按抖音的规则换档；上游对快手不做探测。
- 缺少地址的画质档位会跳过，不影响其他档位。
- 额外认 `live.kuaishou.com/profile/{id}`（上游请求头里的 Referer 就是这种写法）和主站 `www.kuaishou.com/profile/{id}`，与 `/u/{id}` 等价，规范化为 `live.kuaishou.com/u/{id}`。
- 认 App 分享短链 `v.kuaishou.com/{短码}`（上游不支持）：每次检测先逐跳跟随跳转（手机 User-Agent），落到直播间链接或 `…/fw/live/{id}`、`…/fw/user/{id}`（实测 `v.kuaishou.com/mX4VwG` 跳到 `c.kuaishou.com/fw/user/{id}`）时取 id，不请求目标页；落到作品等其他页面判为链接无效。任务保存短链，同一主播按 `anchor_id` 去重。

**有意差异 · B站解析**（参考 StreamGet v4.0.10 `BilibiliLiveStream`）：
- 主播昵称和标题都取自 `getH5InfoByRoom`，每次检测两次请求（`room_init` 加它）；该接口没有昵称时才请求 `Master/info`。上游每次都请求这三个接口。
- 不存在的房间（`room_init` 60004、取流接口 19002003）判为链接无效，`-101` 判为需要登录，`-352`、`-412` 等风控和其他非零状态、HTTP 412 及非 JSON 响应按限流重试；锁定的直播间判为链接无效，加密且未验证的判为需要登录。上游遇到任何异常都当作未开播。
- `playUrl` 失败改用 `getRoomPlayInfo` 时取 H.264 的 FLV（没有再取其他 FLV、HLS ts）。上游按画质下标在按 `current_qn` 排序的编码列表里取，会在 H.264 和 HEVC 之间随机落点。
- 轮播（`live_status` 2）与上游一样算未开播。
- 取流请求头带 PC User-Agent 和 `Referer: https://live.bilibili.com/`，用户 Cookie 不发给视频 CDN；上游取流时不带请求头。
- 不做取流前的 HEAD 探测和换档：B站接口本身按账号权限降档，返回的就是可用的那一档。
- 认分享短链 `b23.tv/{短码}`（上游不支持）：每次检测先逐跳跟随跳转，落到 `live.bilibili.com/{房间号}` 时取房间号，不请求目标页；跳到视频等其他页面判为链接无效。2026-11-24 用 B站分享接口生成的 `b23.tv/oolIxoB` 实测 302 到 `live.bilibili.com/21452505?…`。任务保存短链，同一主播按 `anchor_id` 去重。
- 实测 B站 FLV 时间戳只到毫秒，30 fps 的流用 FFmpeg 默认的 `-f null` 检查时会有个别「non monotonically increasing dts」提示（输出时基 1/30 秒，两帧落进同一格），并非解码错误；联网测试用 `-fps_mode passthrough -enc_time_base demux` 检查，结果 0 错误。
**有意差异 · 虎牙解析**（参考 StreamGet v4.0.10 `HuyaLiveStream`；StreamCap 调用 `fetch_app_stream_data`）：
- 支持画质档位。上游的接口路径（非英雄联盟直播间）不看画质，总是录原画；录播宝按接口的 `bitRateInfo` 建档：原画（`iBitRate` 为 0，不带 `ratio`）在前，其余按码率从高到低，在流地址后加 `&ratio={码率}`，按位置对应原画、超清、高清、标清、流畅，缺档用最后一档补齐。英雄联盟直播间的网页路径同样按 `vMultiStreamInfo` 建档；上游按防盗链参数里的 `exsphd` 取码率，现在的页面已没有这个字段，上游在这条路径上也只能录原画。
- 只保留 H.264 档位：赛事直播间会列出 `2K HDR` 等 H.265 档（`iCodecType` 为 1，流名不同），上游生成的防盗链参数固定 `codec=264`，拿不到这些档。
- 所有直播间都按网页播放器的 `ctype=huya_live` 重算防盗链签名。上游对接口给的地址只把 `ctype` 改成 `huya_webh5`、不重算签名，2026-12-31 实测会返回 403，或给一小段数据后断开。
- 录制前不请求选中的流地址。以前会先做一次 HEAD 探测，2026-12-31 实测探测后的录制几秒就被 CDN 断开（机制未查明），已去掉，因此也不再按探测结果换档。
- 只识别 `www.huya.com`、`huya.com`、`m.huya.com` 下单段路径的直播间链接；上游按 `*.huya.com` 注册、取最后一段路径，会把 `v.huya.com` 视频页等也当成直播间。站内页面 `/l`（全部直播）、`/g`（分类）、`/myfollow`（订阅）在添加时就判为无法识别，不当作字母标识去请求；列表只放确认的页面，免得误伤 `lpl` 这类真实标识。
- 字母标识的页面找不到房间号时，页面写着「找不到此页面」判为链接无效，空页面或验证页判为限流，其余判为解析失败并提示改用房间号；上游一律报错。接口返回 422（「该主播不存在！」）判为链接无效。
- 虎牙部分页面（如赛事直播间）不管请求头都返回 gzip 压缩内容，录播宝的 HTTP 客户端未开解压，按 gzip 魔数自行解压。
- 防盗链参数的 MD5 和 base64 在 `huya.rs` 内手写实现，免得为一个算法新增依赖（与抖音的 SM3 相同做法）。
- 用户 Cookie 只发给虎牙的接口和页面，不发给视频 CDN；上游取流时不带请求头。
- 低码率转码档（如 `ratio=500`）的源流本身就有少量重复的音频时间戳（直接下载源 FLV 也能复现），FFmpeg 检查时会报 `non monotonically increasing dts`，画面和声音都能完整解码；原画没有这个现象。
**有意差异 · 斗鱼解析**（参考 StreamGet v4.0.10 `DouyuLiveStream`）：
- 只接受 `www.douyu.com`、`douyu.com` 和 `m.douyu.com`；上游按 `https://.*\.douyu\.com/` 注册，`v.douyu.com` 视频页等也会进到斗鱼解析。专题页（`/topic/…`）必须带 `rid`，不带时在添加时说明原因；上游会去请求 `m.douyu.com/topic` 然后报错。
- 站内页面 `/directory/…`（分类目录）、`/g_{分类}`（如 `g_LOL`）和 `/member/…`（个人中心）在添加时就判为无法识别，不当作房间别名去请求。
- 不存在或已关闭的房间，`betard` 返回「提示信息」网页而不是 JSON，判为链接无效并带上斗鱼的提示（「该房间目前没有开放」「您观看的房间已被关闭…」）；上游在解析 JSON 时出错。
- 取流接口返回 -5「房间未开播」时按未开播处理，-3「房间不存在」判为链接无效，其他错误带上错误码和提示（提到登录的判为需要登录，其余按可重试处理）；上游遇到错误时不报原因，结果是「在播但没有地址」。
- 只取斗鱼默认线路的一条 FLV，不再为其他 CDN 线路逐条签名请求；上游把它们放进 `backup_url_list`，StreamCap 并不使用。
- 画质列表来自取流接口的 `multirates`，只有斗鱼实际返回的那一档带地址。斗鱼会把房间没有的档位换成相近的一档：实测 24422 请求原画（rate 0）返回「蓝光4M」（rate 4），请求流畅（rate 1）返回「高清」；上游发的是同样的请求，结果相同。
- 签名用到的 MD5 在 `douyu.rs` 里自带实现（有标准测试向量），没有新增依赖，也不需要 JavaScript 引擎。
- 用户 Cookie（可选）和上游一样随房间页和接口请求发送，不发给视频 CDN。

**有意差异 · 小红书解析**（参考 StreamGet v4.0.10 `RedNoteLiveStream`，StreamCap `RedNoteHandler`）：
- 只接受 `www.xiaohongshu.com/livestream/…/{房间号}`（可带 `dynpath…` 段和 `host_id` 等参数）和 `xhslink.com/…` 分享短链；上游按 `www\.xiaohongshu\.com/` 注册，任何小红书页面都会进到解析。小红书的直播间按场次编号，链接只在那一场有效，下播后一直判为未开播（上游 README：一次性地址，暂不支持循环监控），录播宝沿用这一行为。
- 主页链接（`/user/profile/{id}`）能识别，但添加时说明主页无法判断是否开播、请改用直播间链接；上游接受主页链接，只读到昵称，任务永远不会开播。
- 分享短链跳转后不是直播间（失效的短链跳到首页，例如 README 示例 `xhslink.com/xpJpfM`）判为链接无效并说明「已失效」；上游拿首页继续解析，结果是未开播且昵称为空。
- 页面 `pageStatus` 为 `error`（「未找到直播间，请稍后再试」）判为链接无效并带上小红书的提示；空页面或没有页面数据判为限流（可能是验证页）；上游一律按未开播处理。
- 开播判断与上游相同（`liveStatus` 为 `success` 且标题不含「回放」），但标题为空时也算开播；上游要求有标题。昵称取页面的 `hostInfo.nickName`（下播后页面也有），不再去请求主页；主播 id 取 deeplink 或链接里的 `host_id`。只读当前直播间的数据，不读页面里推荐的下一个直播间（`nextRoomInfo`）。
- `__INITIAL_STATE__` 里的 `undefined` 只替换字符串以外的，免得改坏标题；上游全文替换。
- 流地址与上游相同：从 deeplink 的 `flvUrl` 取流名，拼 `http://live-source-play.xhscdn.com/live/{流名}.flv` 和同名 `.m3u8`，录 FLV。小红书只有一档（页面的 `pullConfig` 里也只有「原画」），所有画质都录这一条。取不到 `flvUrl` 时用房间号作流名（上游会出错）。
- 不需要登录。用户 Cookie（可选，上游设置里有「小红书Cookie」但请求时并不带）随直播间页面和短链请求发送，不发给视频 CDN。拉流带上游的 iOS App User-Agent 和 Referer `https://app.xhs.cn/`。
- 境外网络访问主页会被跳到 `www.rednote.com`，直播间页面不受影响；分享短链跳到 `rednote.com` 的直播间也能识别，直接粘贴 `www.rednote.com/livestream/{房间号}` 也认，与 `xiaohongshu.com` 的同一房间规范化相同。
**有意差异 · YY 解析**（参考 StreamGet v4.0.10 `YYLiveStream`）：
- 只接受 `www.yy.com` 和 `yy.com` 下的 `/{频道号}` 和 `/{频道号}/{子频道号}`（纯数字）；上游按 `https://.*\.yy\.com/` 注册，分类页等也会进到 YY 解析，然后在页面上找不到主播时报错。
- 频道不存在时 YY 返回 404 页面（状态码仍是 200），判为链接无效「YY 没有找到这个直播间」；上游在正则匹配时出错。
- 页面里 `nick` 为空（频道里没人上麦）时用「YY {频道号}」作主播名；上游的正则会匹配失败。
- 标题来自 `live/detail`，这个请求失败时不影响检测（标题留空）；上游会整体报错。
- 和上游一样，取流请求固定 `gear: 4`，接口只返回一条 FLV，所有画质都录这一条；档位名取自接口里对应流的 `gear_info`（实测为「高清」，竖屏 720×1280），档位标为原画。上游把画质一律报为 OD。
- 和上游一样，取流接口的 `cid`、`sid` 都用页面的频道号（`sid`），子频道号只用于页面链接和标题查询。
- 判重时子频道号等于频道号的链接与只有频道号的链接相同（`/22490906/22490906` 与 `/22490906`）；检测时仍按原链接请求页面。
- 取流时带 User-Agent 和 `Referer: https://www.yy.com/`，用户 Cookie（可选）只随页面和接口请求发送，不发给视频 CDN；上游取流时不带请求头。
- 源 FLV 本身带有大量重复的时间戳，FFmpeg 检查时报 `non monotonically increasing dts`，画面和声音都能完整解码（同虎牙流畅档）。
**有意差异 · 网易CC解析**（参考 StreamGet v4.0.10 `NeteaseLiveStream`；StreamCap 平台键为 `netease`，录播宝沿用，不用 `netease_cc`）：
- 上游读直播间页面 `cc.163.com/{CC号}/` 里的 `__NEXT_DATA__`（`roomInfoInitData.live`）。该页面现在 301 跳到 `ds.163.com/glive/?ccid=…`（网易大神，未登录只显示登录框），上游的正则拿不到数据、每次都报错。录播宝改用 CC 自己的 JSON 接口：`vapi.cc.163.com/video_play_url/{CC号}` 判断开播并给出 FLV（未开播返回 410 `no live`，从没开过播或不存在的号返回 410 `no tag`），开播时读 `cc.163.com/live/channel/?channelids={频道号}` 取昵称、标题和原画 HLS（`sharefile`，即上游的 `m3u8_url`），未开播时读用户页 `cc.163.com/user/{CC号}/`（仍是 Next.js 页面）取昵称并识别不存在的号（`personalInfo.code` 404 判为链接无效）。每次检测 2 个请求，开播且不是原画时 3 个。
- 画质：上游按 `quickplay.resolution` 的 `blueray`、`ultra`、`high`、`standard` 位置取档，这个字段已随页面消失。录播宝按取流接口的 `vbr_list`（实测 7999/2000/1000/600 kbps，名称取 `vbrname_mapping`：原画、超清、高清、标清）从高到低建档，按位置对应原画、超清、高清、标清，流畅用最后一档补齐（与上游的补齐规则相同）；非原画档再带 `?vbr={码率}` 请求一次取该档的 FLV。只有选中档带 FLV 地址，原画档另带 HLS。录制用 FLV（上游 `record_url = flv_url or m3u8_url`）。
- 除 `cc.163.com/{CC号}` 外，还认手机分享链接 `h5.cc.163.com/cc/{CC号}`（会跳回前者）和浏览器打开直播间后实际停留的 `ds.163.com/glive/?ccid={CC号}`；上游按 `cc\.163\.com/` 注册，后者认不出。都归一为 `https://cc.163.com/{CC号}/`。CC号必须是 1 到 2147483648 的数字（取流接口的范围），不是数字的路径（如 `cc.163.com/category/…`）在添加时就拒绝。
- 线路由取流接口选（实测在火山 `hs` 和阿里 `ali` 之间轮换），不做 HEAD 探测和换档；地址带约 5 分钟有效的签名，开始录制前现取。
- 取流请求头带 PC User-Agent 和 `Referer: https://cc.163.com/`；用户 Cookie（可选，不需要）只发给 CC 的接口和页面，不发给视频 CDN。
- 转码档（如高清 960×540）实际 30 fps 却标 60 fps、FLV 时间戳只到毫秒，FFmpeg 用默认的 `-f null` 检查时会有「non monotonically increasing dts」提示，并非解码错误；联网测试与 B站一样用 `-fps_mode passthrough -enc_time_base demux` 检查，结果 0 错误。
**有意差异 · 微博解析**（参考 StreamGet v4.0.10 `WeiboLiveStream`；StreamCap 平台键为 `weibo`）：
- 只接受 `weibo.com`（含 `www.`）下的 `/l/wblive/p/show/{live_id}`（`live_id` 形如 `1022:数字`，也认 `%3A`）和 `/u/{uid}`；上游按 `weibo\.com/` 注册，其他微博页面也会进到解析，然后出错。归一为 `https://weibo.com/l/wblive/p/show/{live_id}` 或 `https://weibo.com/u/{uid}`。
- 主页另认 `weibo.com/{uid}`（不带 `/u/`）和手机版 `m.weibo.cn/u/{uid}`、`m.weibo.cn/profile/{uid}`，都归一为 `https://weibo.com/u/{uid}`（上游不认）。
- 直播间接口和上游相同（`weibo.com/l/pc/anchor/live?live_id=…`，带上游内置的游客 Cookie，用户 Cookie 填了就替换它），`item.status` 为 1 才算开播；实测下播后是 2 或 3，接口仍给推流地址（3 另有回放地址），一律判为未开播。不存在的直播间（`error_code` 27401）和主播账号已注销（20003，上游 README 示例现在就是这样）都以 HTTP 400 返回，判为链接无效并分别说明；上游按 JSON 取 `data` 时出错。
- 主页链接 `/u/{uid}`：和上游一样读主播第一页微博（`ajax/statuses/mymblog`），找 `page_info.object_type` 为 `live` 的那条取 `live_id`，没有就判为未开播。这个接口现在只回登录用户（游客 Cookie 返回 403），没填 Cookie 时报「需要登录」并建议改用直播间链接，填了仍被拒时提示 Cookie 可能失效；上游直接解析失败。
- 画质：接口给的是转码流（地址带 `_wb720avc` 之类后缀），去掉后缀就是推流原始流。上游把转码流放第一位、原始流放第二位再补齐五档，结果选「原画」反而录 720p 转码，其他四档录原始流（实测 1920×1080）。录播宝把原始流放第一位叫「原画」，转码流放第二位（名称为后缀，如 `wb720avc`），按位置补齐：原画录原始流，超清到流畅录转码流。接口地址不带后缀时（部分直播间只有原始流）只有一档。去后缀只在文件名里做，上游按整个地址的第一个 `_` 切开。
- 和上游一样录 HLS（`record_url` 为 m3u8，微博不在优先 FLV 的平台里）。取流带上游的 User-Agent 和 `Referer: https://weibo.com/`，Cookie 不发给视频 CDN；上游取流时不带请求头。

**有意差异 · AcFun 解析**（参考 StreamGet v4.0.10 `AcfunLiveStream`，StreamCap `AcfunHandler`，平台键 `acfun`；`display_name` 按上游报告的「Acfun」，界面短名「AcFun」）：
- 只接受 `live.acfun.cn/live/{用户 id}`（纯数字，可带查询参数），归一为 `https://live.acfun.cn/live/{用户 id}`；上游按 `live.acfun.cn/` 注册，取路径最后一段当用户 id，其他页面也会进到解析然后出错。用户 id 去掉前导零（`/live/0179922` 与 `/live/179922` 是同一个人，请求也用去零后的 id）。
- 用户不存在时 `userInfo` 返回 `result: 110`「用户不存在」，判为链接无效并带上这句提示；上游在读 `profile` 时出错。其他错误码带上错误码和提示，提到登录的判为需要登录，提到频繁或风控的判为限流。
- 开播判断与上游相同：`userInfo` 的 `profile` 里有 `liveId` 才算开播，这时再做游客登录（随机 `_did`）和 `startPlay`。两次请求之间主播下播时 `startPlay` 返回 129004「直播已关播」，按未开播处理；上游会出错。
- 画质与上游相同：`startPlay` 的 FLV 列表按码率从高到低排（实测 蓝光 8M 8000、蓝光 4M 4000、超清 2000、高清 1000 kbps），按位置对应原画、超清、高清、标清，流畅补最后一档。档位名取接口的 `name`。只有 FLV，没有 HLS。
- 不需要登录。用户 Cookie（可选）和上游一样只随 `userInfo` 和 `startPlay` 发送，没有时用上游的默认 `__ac_nonce`；游客登录只带 `_did`，取流不带 Cookie。上游取流时不带请求头，录播宝带 PC User-Agent 和 `Referer: https://live.acfun.cn/`（实测不带也能拉流）。
- 主播昵称为空时用「AcFun {用户 id}」；房间号和主播 id 都是用户 id，同一主播的不同写法按它去重。

**有意差异 · 花椒解析**（参考 StreamGet v4.0.10 `HuajiaoLiveStream`；StreamCap `HuajiaoHandler` 调用 `fetch_app_stream_data`）：
- 上游 App 流程只认链接里的 `&author={主播ID}&`，README 示例 `www.huajiao.com/l/{直播ID}` 在 StreamCap 里其实会报「room_id is empty」；网页流程读 `/l/` 页面里的 `var feed`，该页面现在无论是否在播都跳回首页。录播宝统一按主播 ID 检测：`/l/{直播ID}` 和 `liveid=` 链接先用上游网页流程里的 App 接口 `live.huajiao.com/feed/getFeedInfo?relateid=` 查出主播 ID，再和主播主页链接一样走 `getUserFeeds`。
- 新增主播主页链接 `www.huajiao.com/user/{主播ID}`，可长期监控；`/l/` 链接只在那一场直播存在时有效，直播结束后 `getFeedInfo` 返回 1506「操作对象不存在」或一个没有主播信息的缓存空对象（上游按缺 `creatime` 判断），两种都判为链接无效，提示改用主播主页。
- 开播判断与上游相同（`rtop` 为「直播中」），但取第一条「直播中」的动态，而不只看第一条动态；没有 `pull_url` 的不算开播。
- 主播没有任何动态时（`feeds` 为空），昵称从主播主页标题（`{昵称}的主页_…`）取；主页跳回首页判为主播不存在。上游会因 `feeds[0]` 越界报错。
- 和上游一样只有一条 FLV（`pull_url` 加 `&codec={encode}`），所有画质都录这一条，档位标为原画。`encode` 常标 `h265`，但实际可能是 H.264；只有 FLV，所以仍录 FLV。
- 取流时带 PC User-Agent 和 `Referer: https://www.huajiao.com/`（上游不带请求头）；用户 Cookie（可选，不需要）只随接口和主页请求发送，不发给视频 CDN。
**有意差异 · 映客解析**（参考 StreamGet v4.0.10 `InkeLiveStream`，StreamCap `InkeHandler`，平台键 `inke`；`display_name` 按上游报告的「映客直播」，界面短名「映客」）：
- 上游只认 `uid` 和 `id` 两个查询参数，请求 `webapi.busi.inke.cn/web/live_share_pc?uid=&id=`，`status == 1` 时读 `live_addr[0]` 的 `hls_stream_addr` 和 `stream_addr`。2026-11-23 实测这个接口对正在直播的场次也只返回昵称和 `status: 1`，不再返回 `live_addr`（网页和 H5 直播间也已不再播放），上游会因缺字段出错，取不到流。而且它只看链接里那一场（`id`），主播下次开播是新的直播 id，这个链接永远判为未开播。
- 录播宝改用 App 接口 `service.inke.cn/api/live/now_publish?id={uid}` 按主播查当前直播：`live` 为 `null` 判为未开播；`status == 1` 时取直播 id、标题（`name`）和带签名的 FLV（`stream_addr`，形如 `live-pull-ws.ikstatic.cn/live/{直播 id}_t.flv?…&wsSecret=…&wsABStime=…`）。签名约 2 小时后过期，每次检测都重新取；去掉签名的地址返回 403。不需要登录，也不需要 Cookie。
- 昵称仍按上游读 `live_share_pc` 的 `media_info.nick`：开播时用当前直播 id，未开播时用链接里的 `id`。返回的 `inke_id` 不等于链接里的 uid 时判为链接无效（不存在的主播或直播 id 会得到占位用户 `inke0`、`inke_id` 0）；开播时昵称查询失败不影响检测。只有 uid、没有 `id` 的链接在未开播时映客不给昵称（「当前用户无直播」），暂用「映客 {uid}」，开播后更新。
- 链接：任何 `inke.cn` 子域名、查询参数里有数字 `uid` 的页面都认，`id` 和 App 分享链接里的 `liveid` 可选（如 `mlive2.inke.cn/app/hot/live?uid=…&liveid=…`）。房间号和主播 id 都是 uid，去重归一为 `https://www.inke.cn/liveroom/index.html?uid={uid}`，同一主播不同场次的链接算同一个直播间。
- 画质：接口只给一路流，各档都录同一个 FLV，和上游只有一路流一致（上游录 HLS，现在拿不到 HLS）。`now_publish` 另有一路 `stream_multi_addr`（即构 CDN），实测是 432×786 的 H.265，比 `stream_addr` 的 720×1280 H.264 差，不用。
- 取流只带 PC User-Agent（实测不需要 Referer 和 Cookie），用户 Cookie（可选）只随两个接口请求发送。
**有意差异 · 酷狗解析**（参考 StreamGet v4.0.10 `KugouLiveStream`，StreamCap `KugouHandler`，平台键 `kugou`；`display_name` 按上游报告的「酷狗直播」，界面短名「酷狗」）：
- 链接：上游按 `.*\.kugou\.com` 注册，有 `roomId=` 时取它，否则取路径最后一段。录播宝只接受 `*.kugou.com` 下路径只有一段纯数字的直播间页（如 `fanxing.kugou.com/{房间号}`、`fanxing2.kugou.com/{房间号}`），或查询参数、`#` 片段里带 `roomId={数字}` 的分享页，归一为 `https://fanxing.kugou.com/{房间号}`；首页、分类页等其他页面不发请求就判为无法识别。
- 不存在的房间：`getEnterRoomInfo` 照样返回 `code: 0`，只是主播信息全空（`kugouId` 为 0）。上游把昵称为空一律报成「音乐频道直播间不支持录制」；录播宝在 `kugouId` 也为 0 时判为「没有找到这个直播间」，有主播 id 但昵称为空时才沿用上游的音乐频道说明。两种都是链接无效。
- 开播判断与上游相同：`liveType` 为 -1 判为未开播（实测未开播房间为 -1，在播房间为 0）；否则请求 `mutiline/streamaddr`（参数照抄上游），线路列表为空也判为未开播。接口 `code` 不为 0 时带上错误码和 `msg` 报解析错误。
- 画质与上游相同：只有一档。实测每条线路（不同 CDN，如 `tx105`、`tx2`）都只有一个 `streamProfiles`，各线路是同一路流，所以不按线路建档；和上游一样取最后一条线路第一个 profile 的第一个 `httpsFlv`，档位名「原画」，五档都录这一条。接口不给网页 HLS（`httpsHls` 为空），只有 FLV。
- 不需要登录。上游每次请求都带 `cookie` 头（没有时为空串）；录播宝只在用户填了 Cookie 时发，且只发给酷狗接口。上游请求不带 Referer、取流不带请求头；录播宝请求和取流都带上游的 PC User-Agent 和 `Referer: https://fanxing.kugou.com/`（实测带不带都能拉流）。
- 接口没有直播标题，标题留空；主播 id 用 `kugouId`，房间号用链接里的房间号。
- 录出的 TS 末尾有一个 147 字节左右、只含 SEI 的包：酷狗每帧的 SLICE 后面跟着一个 SEI，转成 MPEG-TS 后这个 SEI 跟着下一帧走，最后一帧的 SEI 就单独留在文件末尾（把干净的 FLV 在本地直接转成 TS 也一样，与录制引擎无关）。FFmpeg 解码到它时报一次「missing picture in access unit」等三行，但所有画面帧都能解码，转出的 MP4 同样。联网测试只放过「最后一个视频包是这种小包、三行各最多一次、其余每个包都解出一帧」这种情况，其他错误仍算失败。
**有意差异 · 六间房解析**（参考 StreamGet v4.0.10 `SixRoomLiveStream`，StreamCap `SixRoomHandler`，平台键 `6room`；`display_name` 按上游报告的「六间房直播」，界面短名「六间房」）：
- 只接受 `v.6.cn/{房间号}` 和 `m.v.6.cn/{房间号}`（纯数字，可带查询参数），归一为 `https://v.6.cn/{房间号}`；上游按 `v.6.cn/` 注册，取路径最后一段当房间号，其他页面也会进到解析然后出错。平台键以数字开头，Rust 枚举是 `SixRoom`，序列化和数据库里都写 `6room`。
- 流程与上游相同：用上游的 iOS App 请求头读房间页，取页面脚本里 `roomid` 前一行的 `rid`（主播 uid），再以 `ruid` 提交 `coop-mobile-inroom` 表单；`liveinfo.flvtitle` 不为空才算开播，流地址为 `wlive.6rooms.com/httpflv/{flvtitle}.flv`。房间不存在时房间页返回 HTTP 404（上游示例 `634435` 现在就是这样），判为链接无效并说明；接口 `flag` 不是 `001` 时带上错误码和提示（实测「暂不能进入此房间」判为链接无效，提到登录的判为需要登录，提到频繁的判为限流）。上游在这些情况下解析出错。
- 画质与上游相同：只有一条 FLV，五档都录这一条，档位名「原画」。不在优先 FLV 的平台里，`record_url` 本身就是 FLV。
- 不需要登录。用户 Cookie（可选）只随房间页和接口发送，没有时不带 Cookie 头（上游发空 Cookie）；取流不带 Cookie。上游取流时不带请求头，录播宝带 App User-Agent 和 Referer（实测不带也能拉流）。
- 上游不报标题；录播宝在开播时取 `liveinfo.title`（实测多为空）。主播昵称为空时用「六间房 {房间号}」。房间号为链接里的数字，主播 id 为 uid，按它去重。
**有意差异 · 百度 解析**（参考 StreamGet v4.0.10 `BaiduLiveStream`，StreamCap `BaiduHandler`，平台键 `baidu`；`display_name` 为「百度直播」，界面短名「百度」）：
- 接受 `live.baidu.com` 下带 `room_id={纯数字}` 查询参数的链接，归一为 `https://live.baidu.com/m/media/pclive/pchome/live.html?room_id={房间号}`；上游用正则 `room_id=(.*?)&` 取房间号，`room_id` 在最后一个参数时（没有后续 `&`）会失败，这里按查询参数解析，两种写法都认。
- 房间不存在时接口返回 `data.371` 为空，判为链接无效；上游在读主播名时出错。`status` 为 `"0"` 才算开播，回放（实测 `"20"`）判为未开播，与上游一致。
- 画质与上游一致：`url_clarity_list` 非空时取其 `urls.flv` 的文件名，否则取 `url_list[].urls[0].hls` 的文件名，拼到 `https://hls.liveshow.bdstatic.com/live/` 得到 m3u8，只录 HLS；按接口给的顺序（实测 720p、480p）建档，依次对应原画、超清，其余补最后一档。
- 请求使用上游固定的 H5 设备号（上游在三个里随机选一个，这里固定用第一个）和 `ua=360_740_ANDROID_0`；不需要登录，用户 Cookie（可选）只发给接口，取流不带。主播昵称为空时用「百度直播 {房间号}」。

**有意差异 · 知乎 解析**（参考 StreamGet v4.0.10 `ZhihuLiveStream`，StreamCap `ZhihuHandler`，平台键 `zhihu`；`display_name` 为「知乎直播」，界面短名「知乎」）：
- 只接受 `zhihu.com/theater/{纯数字}`（也认 `www.zhihu.com`），归一为 `https://www.zhihu.com/theater/{直播间号}`；`drama_id` 每场直播不同，不进归一后的链接，同一直播间的不同链接按直播间号去重。上游按 `zhihu.com/` 注册，只要求链接里有 `/theater/` 并取最后一段当直播间号。
- 直播间不存在时页面仍返回 200，但页面数据里没有 `theater`，判为链接无效；上游在读 `theaters[...]` 时出错。页面没有 `js-initialData` 时报解析错误（上游当作未开播），避免页面改版后静默漏录。
- 开播判断与上游一致：`drama.status == 1`，实测已结束的直播间为 2。取流用 `drama.playInfo.hlsUrl`（m3u8）录制，`playUrl`（FLV）作备用；只有一档流，五档画质都用它。流地址带有效期的 `auth_key`，每次检测都会重新取。
- 不需要登录。用户 Cookie（可选）只发给页面，取流不带；取流带上游的移动端 User-Agent。主播昵称为空时用「知乎直播 {直播间号}」。

**有意差异 · 猫耳FM 解析**（参考 StreamGet v4.0.10 `MaoerLiveStream`，StreamCap `MaoerFMHandler`，平台键 `maoerfm`；`display_name` 为「猫耳FM直播」，界面短名「猫耳FM」）：
- 只接受 `fm.missevan.com/live/{纯数字}`（可带查询参数），归一为 `https://fm.missevan.com/live/{房间号}`；上游按 `fm.missevan.com/` 注册，取路径最后一段当房间号，其他页面也会进到解析再出错。
- 房间不存在时接口返回 HTTP 404（正文 `code: 500030004`「无法找到该聊天室」），判为链接无效；上游在读 `info` 时出错。
- 开播判断与上游一致：`info.room.status.broadcasting` 为真才算开播；从未开过房间的主播没有 `room` 字段，判为未开播。
- 这是音频直播，只有一档流（FLV + HLS），五档画质都用它；和上游一样录 FLV（`record_url = flv_url`），HLS 作备用。流地址带有效期的 `sign`，每次检测都会重新取。
- 不需要登录。用户 Cookie（可选）只发给接口，取流不带；取流带上游的 PC User-Agent。主播昵称为空时用「猫耳FM {房间号}」。

**有意差异 · TikTok 解析**（参考 StreamGet v4.0.10 `TikTokLiveStream`，StreamCap `TikTokHandler`，平台键 `tiktok`；`display_name` 按上游报告的「TikTok」）：
- 链接：认 `tiktok.com` 及其子域名下的 `/@{用户名}`（可带 `/live`、查询参数，也认 `m.tiktok.com`），用户名按 TikTok 规则只允许字母、数字、`_` 和 `.`，最长 24 位，统一转小写，归一为 `https://www.tiktok.com/@{用户名}/live`。分享短链 `vt.tiktok.com/…`、`vm.tiktok.com/…` 和 `www.tiktok.com/t/…` 经代理跟随跳转后取用户名（**有意差异**，上游只认 `tiktok.com/@…/live`；缺真实短链样本，已实现待验证）。房间号是用户名，主播 id 是数字用户 id（`user.id`），用户改名后同一主播按它去重。
- 检测：和上游一样读直播页的 `<script id="SIGI_STATE">`（`LiveRoom.liveRoomUserInfo`），`user.status == 2` 判为开播。不存在的用户页面里没有 `LiveRoom`，这时再请求上游的 App 接口 `api-live/user/room`：`statusCode` 19881007（`user_not_found`）判为链接无效，有数据就按同样的结构解析；上游在页面缺数据时直接出错。页面没有 `SIGI_STATE`（验证码、风控页）判为限流，提示检查代理能否正常打开 TikTok；页面出现「We regret to inform you that we have discontinued operating TikTok」（代理节点在香港等停服地区）判为设置问题，提示换其他地区的节点，与上游的提示一致。开播但没有 `streamData` 判为需要登录（年龄限制），提示填写 TikTok Cookie；`__UNIVERSAL_DATA_FOR_REHYDRATION__` 实测不含直播间数据，不读。
- 画质：和上游一样从 `streamData`（H.264；不用 `hevcStreamData`）里取 `vbitrate` 和 `resolution` 都有的档，按码率、宽、高从高到低排，每个地址后面加 `codec=`，不足五档补最后一档；纯音频档（`ao`）没有码率，不参与。实测 `origin` 档报的码率（1000 kbps）低于 `uhd_60`（5000 kbps），所以「原画」对应码率最高的档而不一定是 `origin`，与上游相同。上游先探测所选档能否连上（HEAD），连不上换相邻一档，录播宝相同。和抖音一样是 FLV 优先的平台（StreamCap `is_flv_preferred_platform`）：没选 HLS 且编码不是 H.265 时录 FLV。上游把流地址改成 `http://`，录播宝保留 `https://`（默认的「强制 HTTPS 录制」也会改回 `https://`）。
- 主播名用昵称（`nickname`，为空时用用户名）；上游用「昵称-用户名」，录播宝的用户名已经在房间号里显示。
- 凭据：不需要登录。没填 Cookie 时和上游一样页面带上游的默认 `ttwid`，App 接口带另一个默认 `ttwid`；填了 Cookie 时两者都换成用户 Cookie。取流只带 PC User-Agent 和 `Referer: https://www.tiktok.com/`，不带 Cookie。
- 代理：中国大陆无法直连 TikTok，平台键 `tiktok` 默认在「走代理的平台」里（与 StreamCap 默认值相同）。检测（页面、App 接口、短链跳转、探测）和录制（FFmpeg `-http_proxy`）都走代理；FFmpeg 只支持 HTTP 代理，只有 SOCKS 代理时录制会改为直连并提示，在大陆会录制失败。

**有意差异 · Twitch 解析**（参考 StreamGet v4.0.10 `TwitchLiveStream`，StreamCap `TwitchHandler`，平台键 `twitch`；`display_name` 按上游报告的「Twitch」）：
- 链接：认 `twitch.tv` 及其子域名（`www.`、`m.`），取路径第一段为频道名（字母、数字、`_`，最长 25 位，统一转小写），`directory`、`videos`、`settings` 等站内页面不算频道；也认嵌入播放器 `player.twitch.tv/?channel={频道名}`。归一为 `https://www.twitch.tv/{频道名}`。上游取路径最后一段，`twitch.tv/{频道名}/videos` 会被当成频道「videos」。
- 检测：一次 GQL 请求（`gql.twitch.tv/gql`，上游的 Web `Client-ID`、随机 `Device-ID`）同时取频道信息和播放凭证 `streamPlaybackAccessToken`；上游发两次请求，频道信息用持久化查询 `ComscoreStreamingQuery` 的哈希，Twitch 下线这个哈希时会失效。`user` 为 `null` 判为链接无效，`stream` 为 `null` 判为未开播。凭证的 `authorization.isForbidden` 为真时判为需要登录（订阅专享等），带上 Twitch 给的原因。
- 取流：和上游一样用凭证请求 `usher.ttvnw.net/api/channel/hls/{频道名}.m3u8`（参数同上游），主播放列表按 `BANDWIDTH` 从高到低排，依次对应原画到流畅，不足五档补最后一档。去掉纯音频档（`audio_only`）：上游把它也排进列表，只有原画一档的频道会在低档录到纯音频。usher 返回 404（两次请求之间下播）判为未开播；403 地区限制判为设置问题（提示换节点），其他 403 判为需要登录。录 HLS 媒体播放列表。未登录时 Twitch 最高给 1080p（凭证里 1440p 及以上标注 `AUTHZ_NOT_LOGGED_IN`）。
- 主播名用 `displayName`（为空时用频道名）；上游用「displayName-频道名」。
- 凭据：不需要登录。用户 Cookie 和上游一样只随 GQL 请求发送（上游另有 `client-integrity` 头，留空时不发）；取流只带 User-Agent。
- 已知限制：未登录观看有插播广告（凭证 `server_ads: true`），广告片段会混在播放列表里一起录下来，上游同样如此。
- 代理：中国大陆无法直连 Twitch，平台键 `twitch` 默认在「走代理的平台」里。检测（GQL、usher）和录制（FFmpeg `-http_proxy`，包括媒体播放列表的刷新和每个分片）都走代理；只有 SOCKS 代理时录制改为直连，在大陆会失败。

**有意差异 · YouTube 解析**（参考 StreamGet v4.0.10 `YoutubeLiveStream`，StreamCap `YoutubeHandler`，平台键 `youtube`；`display_name` 为「YouTube」，上游报告「Youtube」）：
- 链接：频道直播页 `www.youtube.com/@{名称}/live`（也认不带 `/live`、带 `/streams` 等子页面、`/channel/{UC…}`、`/c/{名称}`、`/user/{名称}`，归一为 `…/{频道}/live`，`@名称` 转小写），以及直播视频 `watch?v={11 位 id}`、`/live/{id}`、`youtu.be/{id}`（归一为 `watch?v={id}`）；`m.youtube.com` 等子域名都认。上游按 `.*\.youtube\.com/` 注册、原样请求链接，不认 `youtu.be`。频道链接长期有效，每次检测跟随频道当前的直播；视频链接只对应那一场。
- 检测：先和上游一样读页面里的 `ytInitialPlayerResponse`（录播宝用 JSON 解析器从赋值处读完整的值，上游用到 `;var meta = document.createElement` 为止的正则）：`videoDetails.isLive` 不为真时判为未开播（普通视频和已结束的直播，不录回放）；频道未开播时 `/live` 返回频道主页（没有播放器数据），从 `ytInitialData` 的频道信息取频道名和 id，判为未开播，上游在这里出错；频道不存在时 YouTube 返回 404，判为链接无效。这一步不需要任何组件，未开播的频道每次检测只请求一个页面。
- 取流（**有意差异**，上游直接录页面里的 `hlsManifestUrl`）：页面显示开播时改用 yt-dlp 取流：`yt-dlp --ignore-config --no-warnings -j --js-runtimes deno:<路径> --cache-dir <组件目录>/cache --extractor-args youtube:player_client=default,mweb [--proxy …] [--cookies <临时文件>] <watch?v=视频 id>`。加 `mweb` 客户端的原因：2026-11-30 实测，yt-dlp 2026.11.23 的默认客户端对直播只给分开的纯音频和纯视频 HLS，没有可以直接录的音视频合一格式；`mweb` 还会列出合一的 HLS（格式 91–96），FFmpeg 录 20 秒能完整解码。2026-11 起 YouTube 网页给的 HLS 分片要先解出 n 挑战（JS），直接录 `hlsManifestUrl` 的分片全部 HTTP 403；yt-dlp 用 Deno 运行它内置的 ejs 解题脚本解决这个问题。yt-dlp 说「not currently live」「will begin in」「Premieres in」等判为未开播。页面被机器人验证挡住、但填了 Cookie 时也交给 yt-dlp。
- 风控：YouTube 对不少代理和机房 IP 的直播要求「Sign in to confirm you’re not a bot」（2026-11-24 实测当前代理出口的网页和所有 innertube 客户端都这样，普通视频不受影响），判为需要登录，提示填写登录后的 YouTube Cookie 或换代理节点；上游报「请登录并配置 Cookie」。其他需要登录的情况（年龄限制、会员专享）也判为需要登录，视频不存在判为链接无效。没填 Cookie 时带 `SOCS=CAI`（和 yt-dlp 一样拒绝欧盟 Cookie 同意页），页面语言固定为英文以便区分原因（上游用中文 `Accept-Language`）。
- 画质：yt-dlp 给出的 HLS 格式里同时有音视频的（实测 itag 91–96：144p、240p、360p、480p、720p、1080p，`m3u8_native`）按分辨率、码率从高到低排，依次对应原画到流畅，不足五档补最后一档，与上游按带宽排主播放列表的结果相同。录所选格式的媒体播放列表，FFmpeg 带上 yt-dlp 给的 `http_headers`（User-Agent、Accept、Accept-Language、Sec-Fetch-Mode，不含 Cookie）。
- 主播名用 `videoDetails.author`（未开播时用频道名）；房间号是 `@名称`、频道 id 或视频 id，主播 id 是频道 id（`UC…`），同一频道的不同链接按它去重。
- 凭据：频道和视频本身不需要登录，但代理 IP 被风控时需要登录后的 Cookie。用户 Cookie 发给页面请求；交给 yt-dlp 时只在调用期间转成 Netscape 格式写进组件目录 `.tmp/` 下的临时文件（Unix 权限 0600），进程结束立即删除。取流不带 Cookie。日志和错误信息里的网址只保留协议和主机名，流地址的签名参数不会出现。
- 组件（**有意差异**，上游要求用户自己装 yt-dlp 的依赖）：yt-dlp 官方单文件版 2026.11.23（Windows `yt-dlp.exe`、macOS `yt-dlp_macos`、Linux `yt-dlp_linux`/`yt-dlp_linux_aarch64`，内置 yt-dlp-ejs）和 Deno 2.9.8（官方 zip），版本、地址、大小和 SHA-256 固定在 `crates/lubobao-core/src/ytdlp/manifest.rs`，来自两边 GitHub Release 的校验文件。第一次检测到 YouTube 开播时才在后台下载（走 YouTube 的代理设置）：先下到 `<数据目录>/components/youtube/.tmp/`，校验大小和 SHA-256，取出可执行文件试运行 `--version`，再改名到 `<名称>/<版本>/`，写 `verified.json`；同时打开多个进程时用 `.tmp/lock` 文件锁。已有校验过的版本时直接复用，不联网。Windows 不支持 arm64。下载期间检测返回新的错误类型 `preparing`（「正在准备 YouTube 组件：下载 Deno 50%（21.0 / 42.0 MB）」），显示为「重试中」，15 秒后再检测，不累计失败次数、不退避、不写「检测失败」动态；添加直播间时遇到它会提示稍后再加。下载失败 60 秒后才重试。
- 组件更新：只跟随录播宝发布更新清单里的版本，不用 `yt-dlp -U`（自更新的文件不在校验清单里，也会让不同用户跑不同版本，问题难以复现）。YouTube 改版导致 yt-dlp 失效时，检测报「YouTube 组件可能需要更新，请更新录播宝」（n 挑战、签名、没有可用格式等），由我们发新版更新清单。
- 遗留：组件目前只从 GitHub 下载，中国大陆用户需要代理（YouTube 本来也要代理）。以后把 yt-dlp 和 Deno 放进 `@seankit` 的 npm 包，用 npmmirror 做国内源、npmjs 做备用源，和 FFmpeg 一样。Docker 镜像（distroless cc-debian12，glibc 2.36）理论上能运行 `yt-dlp_linux` 和 Deno 的 glibc 版，组件下载到 `/data/components/youtube`，但这次没有在镜像里验证（本机没有 Docker），镜像里录 YouTube 视为未验证。
- 代理：中国大陆无法直连 YouTube，平台键 `youtube` 默认在「走代理的平台」里。检测（页面）、组件下载（GitHub）、yt-dlp（`--proxy`）和录制（FFmpeg `-http_proxy`，包括媒体播放列表和分片）都走代理。YouTube 页面的响应头约 19 KiB，超过 hyper 默认的 16 KiB HTTP/2 头部上限，同一连接上的第二个请求会被重置；平台请求的 HTTP/2 头部上限因此调到 256 KiB（`MAX_HEADER_LIST_SIZE`，对所有平台生效）。

**有意差异 · SOOP 解析**（参考 StreamGet v4.0.10 `SoopLiveStream`，StreamCap `SoopHandler`，平台键 `sooplive`，`display_name` 为「SOOP」）：
- 链接：认 `sooplive.com`、`sooplive.co.kr` 及其子域名（`play.`、`ch.` 等），取路径第一段为主播 ID（字母、数字、`_`，转小写），`directory`、`vod`、`player` 等站内页面不算主播；`play.sooplive.com/{主播ID}/{场次号}` 的场次号忽略，主播换场次后同一任务继续有效。归一为 `https://play.sooplive.com/{主播ID}`，带 `?pwd=` 的密码房间保留密码。上游按 `/` 切分取第 4 或第 6 段。
- 检测：先请求 `st.sooplive.com/api/get_station_status.php` 取昵称（`RESULT` 为 0 判为链接无效），再 POST `live.sooplive.com/afreeca/player_live_api.php`（上游的表单参数）读 `CHANNEL.RESULT`：1 且有 `BNO` 为开播，0 为未开播；`-6` 判为需要登录（成人或年龄限制的直播）。开播后再用 `type=aid` 取播放凭证，向 `livestream-manager.sooplive.com` 取 CDN 地址，拼成 `…/auth_master_playlist.m3u8?aid=…`。
- 凭据：与上游不同，不用账号密码登录，只支持用户 Cookie（设置里的平台账号）；Cookie 发给播放接口和 CDN 分配接口，取流只带 User-Agent。需要登录的直播没填 Cookie 时报「需要登录」。密码房间在链接后加 `?pwd=密码`；返回其他非 0/1 的结果且房间有密码时判为需要登录，其他未知结果判为解析失败。
- 画质：主播放列表按 `BANDWIDTH` 从高到低排，依次对应原画到流畅（实测 1080p `original`、720p `hd4k`、540p `hd`、360p `sd`），不足五档补最后一档，与上游相同；录 HLS 媒体播放列表。主播名用昵称（上游用「昵称-主播ID」）。
- 代理：平台键 `sooplive` 在 StreamCap 默认的「走代理的平台」里；SOOP 在部分地区有限制，中国大陆请走代理。检测和录制都走代理（FFmpeg `-http_proxy`）；只有 SOCKS 代理时录制改为直连。

**有意差异 · CHZZK 解析**（参考 StreamGet v4.0.10 `ChzzkLiveStream`，StreamCap `ChzzkHandler`，平台键 `chzzk`，`display_name` 为「CHZZK」）：
- 链接：认 `chzzk.naver.com/live/{频道ID}`、频道主页 `chzzk.naver.com/{频道ID}` 和 `m.chzzk.naver.com`，频道 ID 是 32 位十六进制（转小写），归一为 `https://chzzk.naver.com/live/{频道ID}`。上游取路径最后一段，不校验长度。`/video/…` 等回放页不算频道。
- 检测：请求 `api.chzzk.naver.com/service/v3/channels/{频道ID}/live-detail`（上游的请求头），`code` 为 404 判为链接无效；`status` 为 `OPEN` 才算开播，`CLOSE` 时接口还会带上一场的 `livePlaybackJson`，不读它，也不显示上一场的标题。开播后从 `livePlaybackJson.media[0].path` 取主播放列表。
- 登录：`OPEN` 但没有 `livePlaybackJson` 时，成人直播（`adult` 为真，未登录时 `userAdultStatus` 是 `NOT_LOGIN_USER`）判为需要登录，提示填写登录后的 Cookie（NID_AUT、NID_SES）；`krOnlyViewing` 为真判为设置问题（需要韩国节点）；其他情况和付费直播（`paidLive`）判为需要登录。用户 Cookie 只发给 `live-detail`，不发给 CDN。
- 画质：主播放列表按 `BANDWIDTH` 从高到低排，依次对应原画到流畅（实测 1080p60、720p60、480p30、360p30、144p30），不足五档补最后一档，与上游相同；去掉纯音频档。录 HLS 媒体播放列表，取流带 User-Agent、Origin 和 Referer。主播名用频道名（上游同样只用频道名）。
- 录制参数：与 StreamCap `RELAXED_HLS_EXTENSION_CHECK_PLATFORMS` 一致，CHZZK 的 HLS 输入加 `-extension_picky 0`（`Platform::relaxed_hls_extension`、`RecordOptions::relaxed_hls_extension`、`CommandSpec::relaxed_hls_extension`），只对 HLS 输入生效。2026-11-24 实测用录播宝自带的 FFmpeg 9.0.2，不加这个选项也能读，加了同样完整解码；保留它是为了和上游一致、兼容 FFmpeg 8 的严格检查。
- 代理：平台键 `chzzk` 在 StreamCap 默认的「走代理的平台」里；部分直播只限韩国地区，中国大陆请走代理。检测和录制都走代理（FFmpeg `-http_proxy`）；只有 SOCKS 代理时录制改为直连。

**有意差异 · TwitCasting 解析**（参考 StreamGet v4.0.10 `TwitCastingLiveStream`，StreamCap `TwitcastingHandler`，平台键 `twitcasting`，`display_name` 为「TwitCasting」）：
- 链接：认 `twitcasting.tv` 及其子域名，取路径第一段为用户名（字母、数字、`_`，以及第三方账号的 `c:`、`f:`、`g:` 等前缀，转小写），`/{用户名}/movie/{直播号}` 等子页面算同一个用户；`rankingindex.php`、`search` 等站内页面不算用户。归一为 `https://twitcasting.tv/{用户名}`。上游同样取路径第一段。
- 检测：请求用户页（上游的手机请求头和默认 Cookie），读 `data-is-onlive`；用户不存在时站点会跳转到首页，判为链接无效。上游用「简体中文」页面标题的正则取名称，页面语言变了就匹配不到；录播宝只认标题里的 `名称 (@用户名)` 部分。开播后请求 `streamserver.php?target={用户名}&mode=client&player=pc_web`，取 `tc-hls.streams` 的 `high`、`medium`、`low` 三档 HLS 媒体播放列表。
- 画质：三档依次对应原画、超清、高清，不足五档补最后一档（标清、流畅都用 `low`），与上游相同。录 HLS，取流带 User-Agent。
- 凭据：与上游不同，不用账号密码登录，只支持用户 Cookie（没填时用上游的默认 Cookie）。开播但接口没有 HLS 流（密码直播、成员限定）时判为需要登录并提示填 Cookie；上游此时报「No m3u8_url」。主播名用页面标题里的名称（上游用「名称-用户名-直播号」）。
- 代理：平台键 `twitcasting` 不在 StreamCap 默认的「走代理的平台」里，大陆通常可直连，连不上时把 `twitcasting` 加进「走代理的平台」。

**有意差异 · ShowRoom 解析**（参考 StreamGet v4.0.10 `ShowRoomLiveStream`，StreamCap `ShowRoomHandlerHandler`，平台键 `showroom`，`display_name` 为「ShowRoom」）：
- 链接：认 `showroom-live.com` 及其子域名，房间用 `/r/{房间名}`（房间名为字母、数字、`_`、`-`，转小写）、单段路径 `/{房间名}` 或 `/room/profile?room_id={房间号}` 表示，`onlive`、`event`、`ranking` 等站内页面不算房间。归一为 `https://www.showroom-live.com/r/{房间名}` 或 `…/room/profile?room_id={房间号}`；两种写法归一后不同，同一房间用不同写法添加时不会按链接判为重复。上游只认 `/room/profile?room_id=` 和能在页面里找到该链接的地址。
- 检测：上游把房间页的 HTML 里的 `/room/profile?room_id=` 当作取房间号的方式；录播宝改用 `api/room/status?room_url_key=` 的 JSON（不存在判为链接无效），再请求 `api/live/live_info`（名称和 `live_status`，2 为开播，找不到房间判为链接无效）和 `api/live/streaming_url?abr_available=1`。没有 `hls_all` 地址（付费或限定直播）判为需要登录。
- 画质：`hls_all` 主播放列表按 `BANDWIDTH` 从高到低排（实测 1080p `ss`、360p `mm`、144p `ll`），依次对应原画、超清、高清，标清和流畅补最后一档，与上游相同。上游把播放地址的 `https://` 换成 `http://`，录播宝保持 `https://`。录 HLS 媒体播放列表，取流只带 User-Agent。主播名用房间名（`room_name`）。
- 已知现象：源流的视频时间戳有重复（15 fps 的 360p 源，FFmpeg 解码时 null 复用器提示 `non monotonically increasing dts`，所有帧都能解码），验收脚本和虎牙一样放行这类提示。
- 代理：平台键 `showroom` 在 StreamCap 默认的「走代理的平台」里，中国大陆请走代理；ShowRoom 部分直播限日本地区。检测和录制都走代理（FFmpeg `-http_proxy`）；只有 SOCKS 代理时录制改为直连。

**有意差异 · 17Live 解析**（参考 StreamGet v4.0.10 `YiqiLiveStream`，StreamCap `YiqiLiveHandler`，平台键 `17live`，`display_name` 为「17Live」，上游报告「17直播」；平台键以数字开头，Rust 里是 `Platform::Live17`，序列化为 `"17live"`，和 `6room` 一样）：
- 链接：认 `17.live/{语言}/live/{房间号}`（上游示例 `…/en/live/6302408`）、`17.live/live/{房间号}` 和主页 `17.live/{语言}/profile/r/{房间号}`，房间号是纯数字，归一为 `https://17.live/en/live/{房间号}`。上游取路径最后一段，不校验。
- 检测：`wap-api.17app.co/api/v1/user/room/{房间号}` 取主播名（`errorCode` 7 判为链接无效），再 POST `lives/{房间号}/viewers/alive`（JSON `liveStreamID`）：`status` 为 2 才算开播，`errorCode` 37（`stream has been already ended`）判为未开播。接口出错时 HTTP 状态是 420，错误在响应体里，所以不看状态码，只读响应体。
- 画质：只有一路流，和上游一样录 `pullURLsInfo.rtmpURLs[0].urlHighQuality`（FLV），五档画质都用它；接口里还有 `url`、`urlQualityEnhancedHD`（`_enhance002`、`_enhance003`）等更高清的地址，上游没用，这里也不用。主播名用 `displayName`。
- 取流：CDN（`tencent-global-pull-rtmp.17app.co`）要求请求带 `Referer: https://17.live/`，没有时返回 403 或 404；StreamCap 取流时也带 `referer:https://17.live/en/live/6302408`。录播宝的取流请求头带 User-Agent 和 `Referer: https://17.live/`。录制得到的是 H.264 竖屏（1080×1920），个别主播的源流可能是 HEVC，由 FFmpeg 直接拷贝。
- 凭据：不需要登录，用户 Cookie 只发给接口。网页 `17.live` 本身有 Akamai 防护，用脚本直接访问会被拒绝，录播宝只用 API。
- 代理：平台键 `17live` 不在 StreamCap 默认的「走代理的平台」里，大陆通常可直连，连不上时把 `17live` 加进「走代理的平台」。

**待实现 · Bigo**（参考 StreamGet v4.0.10 `BigoLiveStream`，StreamCap `BigoHandler`，平台键 `bigo`）：2026-11-24 实测上游用的 `ta.bigo.tv/official_website/studio/getInternalStudioInfo` 对匿名请求一律返回 `needLogin: true`、空昵称和空 `hls_src`（对热门列表里正在直播的 18 个房间都是这样）。网页版现在请求这个接口时还带 `token`（登录后的网页令牌）、`mk` 和 `supportHevc`，没有登录令牌拿不到播放地址。没有 Bigo 账号无法验证，这一批没有接入；有了账号或找到匿名取流的办法后再做。

**有意差异 · 命名、字幕、直接下载和录后脚本**（2026-11-26，已实现待验证：单元测试和样本测试在 CI 三个平台通过，没有用真实直播间验证；本机没有 StreamCap 快照，以下规格没有逐行对照上游源码）：
- `remove_emojis` 默认开启（上游默认关闭）：录播宝此前一直去掉名称里的表情符号，保持默认可让已有的主播目录名不变。关闭后表情符号原样保留，平台目录、主播目录、标题和文件名都遵守这个开关。
- `filename_includes_title`：文件名为「主播名_标题_时间」，标题清理后截到 30 个字符；没有标题或清理后为空时不带标题。
- `folder_name_time`、`folder_name_title`：目录顺序为保存目录 / 平台 / 主播 / 开始录制的日期（`YYYY-MM-DD`）/「标题_主播名」，各层独立开关，没有标题时不建标题层。启动时清理残留 `.mp4.part` 的查找深度相应加到四层。
- `generate_time_subtitle_file`：只在未分段录制（含 FLV 直接下载）时生成同名 `.srt`，每秒一条，文字是当时的本地时间。随录制增量写入，没有录到文件时不留字幕。分段录制不生成。
- `flv_use_direct_download`：开启且选中的源是 HTTP(S) 的 FLV 时不启动 FFmpeg，把响应体原样写成 `.flv`，不分段。确认响应开头是 FLV 后才创建文件，连不上、非 2xx 或内容不是 FLV 都不留文件。15 秒读不到数据记为网络错误。HTTP、HTTPS 和 SOCKS 代理都能用于录制（FFmpeg 录制只支持 HTTP 代理），没有配置代理时不用系统代理。跨域名重定向时 Cookie 等敏感请求头会被去掉。写文件失败记为需要处理。录后转 MP4 同样处理 `.flv`。FFmpeg 还没装好时直接下载也能开始录制，录后转 MP4 则要等 FFmpeg 可用，否则保留 `.flv` 并在动态里说明。
- `execute_custom_script`、`custom_script_command`：每次录制执行一次，等这次录制的转 MP4 全部有结果之后；没有产出文件、因应用退出而结束、转换被退出中止的录制不执行。Windows 用 `cmd /S /C "命令"`（不弹窗口），其他系统用 `/bin/sh -c`，工作目录是录像所在目录。环境变量：`LUBOBAO_FILE`（第一个最终文件）、`LUBOBAO_FILES`（全部最终文件，每行一个）、`LUBOBAO_DIR`、`LUBOBAO_ANCHOR`、`LUBOBAO_PLATFORM`、`LUBOBAO_TITLE`、`LUBOBAO_ROOM_URL`；转出了 MP4 的文件只列 MP4。脚本串行执行，超过 10 分钟结束整个进程树。应用退出时丢弃排队中的脚本、结束正在运行的，最多等 5 秒。结果写入动态（类型「录后脚本」）：成功记一条，无法启动、非零退出、超时和中止记为提醒，带退出码和 stderr 最后一行；stdout 不保存。桌面端和命令行都生效。
- 已知限制：开启标题目录和标题文件名后路径变长，Windows 上可能超过 260 个字符；转 MP4 遇到重名改为 `…_2.mp4` 时字幕文件名不再对应；Windows 上 `cmd` 自身的中文错误输出按 UTF-8 解码，动态里可能显示成乱码。

**有意差异 · 桌面行为**（参考 StreamCap `app/lifecycle/`、`app/messages/desktop_notify.py`）：
- 系统通知：与上游一样，总开关 `system_notification_enabled` 控制全部系统通知，开播通知只在主窗口隐藏或最小化时发。不同的是，上游的「开播通知」「下播通知」开关只管推送渠道，0.1.0 没有推送渠道，这两个开关改为控制系统通知：开播默认开、下播默认关。「仅通知」的直播间开播时只看总开关，不受「开播通知」开关和窗口状态影响（否则关掉开播通知后这类直播间既不录也不提醒）。任务进入「需处理」时提醒一次（上游没有）。短时间内的多条开播或下播合并成一条。
- 关闭窗口：与上游一样询问「最小化到托盘 / 退出 / 取消」，另加「记住我的选择」，存入设置 `close_window_action`（`ask`、`tray`、`quit`），可在设置页「托盘与通知」修改。托盘创建失败（例如 Linux 没有 AppIndicator 库，启动时先探测）时关窗直接退出。GNOME 没装 AppIndicator 扩展时库存在但托盘不显示，隐藏后可以再次启动录播宝唤回窗口（单实例）。Linux 托盘不支持提示文字，改用标题：有录制时显示「录播宝 · 录制中 N」，平时显示「录播宝」。
- 托盘菜单：上游只有「恢复」「退出」；录播宝另有「全部暂停监控」「全部恢复监控」。有录制时全部暂停先确认；全部恢复只恢复本次运行中由「全部暂停」暂停的直播间，用户单独暂停的保持暂停。
- 退出：上游按录制数固定等待几秒后强制退出；录播宝停止每个录制并等文件收尾（最多 30 秒）。系统直接结束进程时（macOS Dock「退出」、Windows 注销或关机）无法确认，限时 4 秒同步收尾；Linux 注销或关机时进程收到 SIGTERM，按普通退出收尾（不再确认）。

## 平台与发行范围

- 逐平台验收。完整候选名单取自上游 README「已支持平台」与平台处理器。每个平台分别记录链接类型、是否需要凭据、离线识别、画质、真机录制结果和验证日期，见下方平台登记；完成真机录制并能播放后，平台才计为已验证。
- 通知渠道逐一登记：桌面通知、钉钉、企业微信、飞书、Bark、ntfy、Server酱、Telegram、邮件。一个渠道测试通过只更新该渠道状态。
- Windows、macOS、Linux 分开验收组件安装、录制、预览和托盘。官网单独部署。上游的 Web 登录、浏览器刷新与 Docker 服务属于另一种运行方式，保留在范围清单中，是否提供远程管理端待决定。

### 平台登记

| 平台 | 链接类型 | 凭据 | 离线识别 | 画质 | 真机结果 | 进度 |
| --- | --- | --- | --- | --- | --- | --- |
| 抖音 | `live.douyin.com/{web_rid}`、`live.douyin.com/?live_web_rid={web_rid}`（从直播分类页点进去的链接，路径为空时读该参数，规范化为 `live.douyin.com/{web_rid}`；**相对 StreamCap 的有意差异**，StreamCap 不支持）、`live.douyin.com/{抖音号}`、`v.douyin.com/{短码}`（直播间或主页，跳转后区分）、`www.douyin.com/user/{sec_uid}`；另认 `www.douyin.com/root/live/{web_rid}`、`webcast.amemv.com/douyin/webcast/reflow/{room_id}?sec_user_id=…`、`www.iesdouyin.com/share/user/{sec_uid}`（**有意差异**，2026-11-24 已实现待验证）。所有平台都可以直接粘贴 App 分享文字，自动取出其中的链接 | 不需要。内置默认 Cookie；用户 Cookie 含 `ttwid=` 时网页接口改用它 | 只按域名和路径识别，不发请求：`live.douyin.com` 后为纯数字视为 web_rid，否则视为抖音号 | 原画、超清、高清、标清、流畅，依次对应 ORIGIN、FULL_HD1、HD1、SD1、SD2；每档都有 FLV 和 HLS。缺档用最后一档补齐，取流失败降一档，流畅档失败升一档 | 2026-11-23：README 中五种示例链接全部解析成功；在播直播间取到 5 档画质，FLV 前 100 KB 为有效 `FLV` 头，HLS 为有效 m3u8。尚未通过 FFmpeg 录制 | 已验证（真实直播间的自动录制和下播收尾见「上线范围」的「平台」一行） |
| 快手 | `live.kuaishou.com/u/{快手号或 3x… 加密 id}`（可带 `/{liveStreamId}` 和查询参数）；另认 `live.kuaishou.com/profile/{id}`、`www.kuaishou.com/profile/{id}` 和分享短链 `v.kuaishou.com/{短码}`（跳转后取 id；**有意差异**，2026-11-24 已实现待验证，缺直播间分享短链的真实样本） | 不需要。用户 Cookie 只用于用户信息接口预检，房间页和取流都不带 | 只按域名 `live.kuaishou.com` 和 `/u/{id}` 识别，不发请求 | H.264 FLV 按码率从高到低（实测 8000/4000/2000/1000 kbps）。原画、超清、高清分别取不超过 99999、2000、1000 kbps 的最高档，标清（800）、流畅（600）无匹配档时取最低档；HLS 只有一条，挂在对应 FLV 档上。取流失败降一档，最低档时升一档 | 2026-11-23：`u/yall1102` 识别正确（未开播）；`u/beimu0315` 原画经录制引擎录 34.9 秒，36.6 MB，1080p60 H.264 + HE-AAC，FFmpeg 检查无错误 | 已验证（真实直播间的自动录制和下播收尾见「上线范围」的「平台」一行） |
| B站 | `live.bilibili.com/{房间号}`（短号如 `320` 或长号，也认 `h5/{房间号}`、`blanc/{房间号}`，可带查询参数）；分享短链 `b23.tv/{短码}`（跳转后取房间号；**有意差异**，2026-11-24 已实现待验证） | 不需要。未登录时 B站最高只给超清（qn 250），填了登录后的 Cookie（含 `SESSDATA`）才能取原画；Cookie 只发给 `api.live.bilibili.com`，取流不带 | 只按域名 `live.bilibili.com` 和纯数字房间号识别，不发请求；短号和长号在检测后按真实房间号和主播 uid 去重 | 按上游 qn：原画 10000、超清 250、高清 150、标清和流畅 80；接口按请求返回一条 FLV，实际档位以接口的 `current_qn` 为准（未登录一律 250）。档位列表取自 `quality_description`，只有实际返回的那档带地址 | 2026-11-23：README 示例 `320` 识别为长号 286893、主播 uid 13763303（未开播）；不存在的 `999999999` 判为链接无效（60004 房间不存在）。在播的 `7777`（长号 545068）四档请求均取到超清 FLV；经录制引擎录 29.9 秒（2.6 MB），`lubobao-cli run` 自动录制约 43 秒后手动停止，TS 和转出的 MP4 各 49.2 秒、1280x720 30fps H.264 High + AAC-LC 48 kHz 立体声，各解码 1473 帧 0 错误 | 已实现待验证 |
| 虎牙 | `www.huya.com/{房间号}`、`www.huya.com/{字母标识}`（如 `lpl`，先读页面换成房间号），也认 `huya.com`、`m.huya.com`，可带查询参数 | 不需要。用户 Cookie 只发给虎牙接口和页面 | 只按域名和单段路径识别，不发请求；纯数字为房间号，否则为字母标识 | H.264 FLV 和 HLS，按直播间码率表建档：原画（不带 `ratio`）在前，其余从高到低（实测 蓝光20M/8M/4M/超清 2000/流畅 500），依次对应原画、超清、高清、标清、流畅，缺档补最后一档；优先腾讯（TX）线路。英雄联盟直播间改读网页（取第一条线路）。防盗链参数都按 `ctype=huya_live` 重算 | 2026-11-23：README 示例 `52333` 识别正确（未开播），`lpl` 解析为房间 660000，不存在的 `999999999` 判为链接无效；`13579` 五档均取到有效 FLV 头，经录制引擎录原画 34.2 秒 1080p60、高清 40.1 秒 1080p30、流畅 38.6 秒 450p，经命令行 `run` 录 45.6 秒 1080p30；英雄联盟直播间 `691406` 走网页和防盗链参数录原画 41.7 秒 1080p60；均为 H.264 + AAC，FFmpeg 检查无错误（流畅档另有源流自带的重复音频时间戳提示） | 已实现待验证 |
| 斗鱼 | `www.douyu.com/{房间号}`（可带 `dyshid` 等参数）、`www.douyu.com/topic/{专题}?rid={房间号}`、`m.douyu.com/{房间号}`、`www.douyu.com/{房间别名}`（如 `lpl`，经 `m.douyu.com` 查出房间号） | 不需要。用户 Cookie 可选，随房间页和接口请求发送，取流不带 | 按域名和路径识别，不发请求：路径首段为纯数字或查询参数带数字 `rid` 时取房间号；专题页不带 `rid` 时拒绝并说明原因；其余视为房间别名 | 按上游映射请求 `getH5PlayV1` 的 rate：原画 0、超清 3、高清 2、标清和流畅 1；房间没有的档位由斗鱼换成相近一档（实测原画可能返回蓝光4M）。只有 FLV，签名为 `getEncryption` 白名单密钥加 MD5 | 2026-11-23：README 的 `3637778` 识别正确；专题示例 `rid=4921614` 识别出房间号，该房间已被斗鱼关闭，返回「房间已被关闭」；`lpl` 解析到 288016，未开播判为未开播；`999999999` 判为不存在。在播的 `24422` 四档都取到流，原画（实为蓝光4M）经录制引擎录 36.2 秒，1920×1080 30fps H.264 High + AAC 48 kHz，FFmpeg 完整解码无错误；用 `lubobao-cli run` 添加后约 4 秒自动录制，高清档 960×540 25fps 录 73.6 秒后手动停止，解码无错误。尚未验证主播下播收尾 | 已实现待验证 |
| 小红书 | `www.xiaohongshu.com/livestream/{房间号}`（App 分享出来的链接可带 `dynpath…` 段和 `host_id` 等参数）、`xhslink.com/{短码}`（分享短链，跳转后取房间号），也认 `www.rednote.com/livestream/{房间号}`。每场直播的房间号不同，链接只在那一场有效 | 不需要。用户 Cookie 可选，只随页面和短链请求发送，取流不带 | 只按域名和路径识别，不发请求：`livestream` 后最后一段为纯数字时取房间号；`xhslink.com` 需要有短码；主页链接能识别，但添加时说明要改用直播间链接 | 只有一档原画（FLV 和 HLS），所有画质都录 `live-source-play.xhscdn.com` 上的源 FLV | 2026-11-23：README 示例 `xhslink.com/xpJpfM` 已失效（跳到首页），判为链接无效并说明原因；不存在的 `570000000000000001` 判为链接无效（「未找到直播间」）；下播的 `570555100739016375` 判为未开播并取到昵称和主播 id。在播的 `570555131224313846` 五档请求都取到同一条 FLV（有效 `FLV` 头），经录制引擎录 36.96 秒（30.9 MB），1080×1920 竖屏 23fps H.264 Main + AAC-LC 44.1 kHz 立体声，FFmpeg 完整解码无错误。未在国内网络验证 | 已实现待验证 |
| YY | `www.yy.com/{频道号}/{子频道号}`（上游 README 示例 `22490906/22490906`）、`www.yy.com/{频道号}`，也认 `yy.com`，可带查询参数 | 不需要。用户 Cookie 可选，随页面和接口请求发送，取流不带 | 只按域名和一到两段纯数字路径识别，不发请求；检测时页面为 YY 的 404 页判为不存在，取流接口没有 `avp_info_res` 判为未开播 | 只有一条 FLV（上游请求 `gear: 4`，返回 YY 默认的一档），所有画质都录这一条，档位名取接口的 `gear_info`（实测「高清」） | 2026-11-23：README 示例 `22490906/22490906` 在播，原画、高清、流畅都取到同一条 FLV；经录制引擎录 33.0 秒（12.7 MB），720×1280 24fps H.264 High + AAC-LC 44.1 kHz 立体声，FFmpeg 完整解码（只有源流自带的重复时间戳提示）；用 `lubobao-cli run` 添加后约 4 秒自动录制，录 45.5 秒后 `shutdown` 收尾，同样完整解码；`30000000` 未开播判为未开播；`1/1` 判为不存在。尚未验证主播下播收尾 | 已实现待验证 |
| 网易CC | `cc.163.com/{CC号}`（可带查询参数），也认 `h5.cc.163.com/cc/{CC号}` 和 `ds.163.com/glive/?ccid={CC号}` | 不需要。用户 Cookie 可选，只发给 CC 的接口和页面，取流不带 | 只按域名和路径识别，不发请求：CC号须为 1 到 2147483648 的数字 | 按取流接口的码率表建档（实测 原画 7999、超清 2000、高清 1000、标清 600 kbps），依次对应原画、超清、高清、标清，流畅补最后一档；非原画档用 `?vbr={码率}` 取该档 FLV，原画另有 HLS。线路由接口在火山和阿里之间轮换 | 2026-11-23：README 示例 `583946984` 识别为用户「路人6984」（uid 440395813，未开播），`ds.163.com/glive/?ccid=583946984` 结果相同；不存在的 `1` 判为链接无效。在播的 `367592480` 五档都取到有效 FLV 头；经录制引擎录原画 38.9 秒和 33.3 秒（1920×1080 60fps H.264 High + AAC-LC 44.1 kHz，分别走阿里和火山线路）、高清 35.7 秒（960×540 30fps），FFmpeg 完整解码无错误。用 `lubobao-cli run` 添加后约 3 秒自动录制，重复添加 `cc.163.com/367592480/` 被识别为同一直播间；高清档录 52.1 秒后手动停止，TS 和转出的 MP4 都是 960×540 H.264 + AAC，解码无错误。尚未验证主播下播收尾 | 已实现待验证 |
| 微博 | `weibo.com/l/wblive/p/show/{live_id}`（上游 README 示例 `1022:2321325026370190442592`，可带查询参数，也认 `www.weibo.com`）、主页 `weibo.com/u/{uid}`（需要 Cookie；也认 `weibo.com/{uid}`、`m.weibo.cn/u/{uid}`、`m.weibo.cn/profile/{uid}`，2026-11-24 已实现待验证） | 直播间链接不需要，用上游内置的游客 Cookie；主页链接需要登录后的微博 Cookie，没填时报「需要登录」。用户 Cookie 只发给微博接口，取流不带 | 只按域名和路径识别，不发请求：`live_id` 须为「数字:数字」，`uid` 须为数字；检测时直播间不存在（27401）和主播已注销（20003）判为链接无效，`status` 不是 1 判为未开播 | 原始流（接口地址去掉 `_wb720avc` 之类后缀，实测 1920×1080）为原画，接口给的转码流（实测 1280×720）为超清，高清到流畅同超清；接口地址不带后缀的直播间只有原画一档。录 HLS | 2026-11-23：README 示例的主播账号已注销，判为链接无效「主播账号不存在或已注销」；不存在的 `1022:0000` 判为链接无效；`weibo.com/u/1669879400` 未填 Cookie 判为需要登录。在播的 `1022:2321325368700659433556` 取到两档；经录制引擎录原画 42.1 秒（1920×1080 25fps H.264 High + AAC-LC 48 kHz），FFmpeg 完整解码无错误。已下播（status 3）的 `1022:2321325368711006781560` 判为未开播。用 `lubobao-cli run` 添加后约 2 秒自动录制，带查询参数重复添加被识别为同一直播间；超清档录 41.4 秒和 48.1 秒后手动停止（1280×720 25fps H.264 High + HE-AAC 44.1 kHz），TS 和转出的 MP4 都能播放，第一次在停止前约 0.6 秒处有 1 帧解码错误（同一转码流单独拉 35 秒无错误，第二次 0 错误）。主页链接（需登录）和主播下播收尾尚未验证 | 已实现待验证 |
| AcFun | `live.acfun.cn/live/{用户 id}`（上游 README 示例 `179922`，可带查询参数） | 不需要。开播时做游客登录取 `visitor_st`；用户 Cookie 可选，只发给 `userInfo` 和 `startPlay`，取流不带 | 只按域名 `live.acfun.cn` 和 `/live/{纯数字}` 识别，不发请求；检测时 `userInfo` 返回 110 判为用户不存在，`profile` 没有 `liveId` 判为未开播 | 只有 FLV，按码率从高到低建档（实测 蓝光 8M、蓝光 4M、超清 2000、高清 1000 kbps），依次对应原画、超清、高清、标清，流畅补最后一档 | 2026-11-23：README 示例 `179922` 识别为「1001Project」（未开播）；不存在的 `999999999999` 判为链接无效（用户不存在）。在播的 `2889712` 五档都取到有效 FLV 头；经录制引擎录原画 41.0 秒（1920×1080 30fps H.264 High + AAC-LC 48 kHz 立体声）、标清 40.4 秒（960×540 25fps），FFmpeg 完整解码 0 错误。用 `lubobao-cli run` 添加后约 6 秒自动录制，重复添加带查询参数的同一链接被识别为同一直播间；高清档录 73.8 秒后手动停止，TS 和转出的 MP4 都是 1280×720 30fps H.264 + AAC，解码 0 错误，随后 `shutdown` 正常退出。尚未验证主播下播收尾 | 已实现待验证 |
| 花椒 | `www.huajiao.com/user/{主播ID}`（主播主页，可长期监控）、`www.huajiao.com/l/{直播ID}`（上游 README 示例，只对应一场直播）、带 `author={主播ID}` 或 `liveid={直播ID}` 参数的分享链接；`huajiao.com` 的子域名都认 | 不需要。用户 Cookie 可选，只发给花椒的接口和主页，取流不带 | 只按域名和路径、参数识别，不发请求：`/user/` 和 `author=` 归一为主播主页，`/l/` 和 `liveid=` 归一为 `www.huajiao.com/l/{直播ID}` | 只有一条 FLV（`getUserFeeds` 的 `pull_url`，按上游加 `&codec={encode}`），所有画质都录这一条，档位标为原画 | 2026-11-23：README 示例 `l/345096174` 已结束，判为链接无效并提示改用主播主页；不存在的 `user/1` 判为链接无效；`user/268816425`（没有任何动态，昵称取自主页）和 `user/227968231` 未开播判为未开播。在播的 `l/350718917` 经 `getFeedInfo` 解析到主播 243575475，录制引擎录 33.9 秒（16.6 MB），1080×1920 30fps HEVC + AAC-LC 48 kHz；`user/273462914` 录 34.7 秒，360×640 15fps H.264 High + AAC-LC；FFmpeg 完整解码（只有源流自带的 1 条重复时间戳提示）。同一主播的源流会在 HEVC 1080p 和 H.264 低分辨率之间变化。尚未验证主播下播收尾和命令行 `run` | 已实现待验证 |
| 映客 | `www.inke.cn/liveroom/index.html?uid={主播 uid}&id={直播 id}`（上游示例 `uid=22954469&id=1720860391070904`），`id` 可省；也认其他 `inke.cn` 子域名带 `uid` 的页面，如 App 分享链接 `mlive2.inke.cn/app/hot/live?uid=…&liveid=…` | 不需要。用户 Cookie 可选，只发给 `now_publish` 和 `live_share_pc`，取流不带 | 按域名 `inke.cn` 和数字 `uid` 识别，不发请求；检测时 `now_publish` 的 `live` 为 `null` 判为未开播；`live_share_pc` 返回的 `inke_id` 与 uid 不符判为链接无效 | 只有一路签名 FLV（实测 720×1280 15fps H.264），各档都录它 | 2026-11-23：上游示例识别为「万万啊🧚🏻‍♀️」（未开播）；只有 uid 的链接未开播时显示「映客 22954469」；不存在的 `uid=999999999&id=1` 判为链接无效。在播的 `771687341`（链接带旧的直播 id）取到当前场次的 FLV，经录制引擎录 35.1 秒（720×1280 15fps H.264 Main + AAC-LC 44.1 kHz 立体声），FFmpeg 完整解码 0 错误。用 `lubobao-cli run` 添加 `774870442` 后约 9 秒自动录制，App 分享链接被识别为同一直播间；录 58.7 秒后 `shutdown`，TS 为 720×1280 H.264，解码 0 错误。尚未验证主播下播收尾 | 已实现待验证 |
| 酷狗 | `fanxing.kugou.com/{房间号}`（上游 README 示例 `fanxing2.kugou.com/50428671?refer=2177&sourceFrom=`，可带查询参数），也认 `*.kugou.com` 下带 `roomId={房间号}` 的分享页 | 不需要。用户 Cookie 可选，只发给酷狗接口，取流不带 | 只按域名和路径识别，不发请求：路径只有一段纯数字，或参数里有 `roomId`；检测时主播信息全空判为直播间不存在，`liveType` 为 -1 或没有线路判为未开播 | 只有一档 FLV（原画），所有画质都录同一条，取最后一条线路 | 2026-11-23：README 示例 `50428671` 识别为「不lele」（主播 id 1533092999，未开播）；不存在的 `1` 判为链接无效（没有找到直播间）。在播的 `51201875`、`51202136` 五档都取到同一条有效 FLV 头；经录制引擎录 37.45 秒（1080×1920 30fps H.264 High + AAC-LC 44.1 kHz 立体声，16.6 MB）和 37.91 秒（同为 1080×1920 竖屏），除文件末尾一个只含 SEI 的包外所有帧完整解码（见有意差异）。用 `lubobao-cli run` 添加后约 1 秒自动录制，重复添加同一房间的另一种写法被识别为同一直播间；录 54.7 秒后手动停止，TS 和转出的 MP4 都是 1080×1920 H.264 + AAC，随后 `shutdown` 正常退出。尚未验证主播下播收尾 | 已实现待验证 |
| 六间房 | `v.6.cn/{房间号}`（上游示例 `634435`，可带查询参数），也认 `m.v.6.cn/{房间号}` | 不需要。用户 Cookie 可选，只发给房间页和 `inroom` 接口，取流不带 | 只按域名和单段纯数字路径识别，不发请求；检测时房间页 404 判为不存在，`flvtitle` 为空判为未开播 | 只有一条 FLV，所有画质都录这一条（「原画」） | 2026-11-23：上游示例 `634435` 已不存在（HTTP 404），判为链接无效；`100` 未开播判为未开播并取到昵称和 uid。在播的 `58018` 五档都取到同一条 FLV（有效 `FLV` 头）；经录制引擎录 37.8 秒（12.0 MB），1024×768 20fps H.264 High + AAC-LC 48 kHz 单声道，FFmpeg 完整解码 0 错误。用 `lubobao-cli run` 添加后约 2 秒自动录制，重复添加 `m.v.6.cn/58018?src=x` 被识别为同一直播间，不存在的 `634435` 添加时报「没有找到直播间」；高清档录约 58 秒后手动停止，转出的 MP4 为 1024×768 H.264 + AAC，解码 0 错误，随后 `shutdown` 正常退出。尚当时未验证主播下播收尾。2026-11-30 Mac mini 上用 CLI（main `51f9d55`，标清，检测间隔 60 秒）完整走通「开播自动录 → 下播收尾 → 文件可播放」：在播的 `641719` 添加后约 3 秒开始录制；中途多次断流和网络错误，每次收尾、转 MP4 后约 5 秒接着录；19:40 记「录制结束：直播结束或断流」和「已下播」，回到「等待开播」。11 个 TS 和 11 个 MP4 完整解码没有解码错误（TS 里有源流时间戳不单调的提示，转出的 MP4 只剩个别）。 | 已验证 |
| 百度 | `live.baidu.com/…?room_id={房间号}`（上游示例 `live.baidu.com/m/media/pclive/pchome/live.html?room_id=9175031377&tab_category`，`room_id` 可在任意位置） | 不需要。用户 Cookie 可选，只发给 `mbd.baidu.com` 接口，取流不带 | 只按域名 `live.baidu.com` 和 `room_id` 纯数字识别，不发请求；检测时接口返回空判为直播间不存在，`status` 不是 `"0"` 判为未开播 | 只有 HLS（`hls.liveshow.bdstatic.com`），按接口顺序建档（实测 720p、480p），依次对应原画、超清，其余补最后一档 | 2026-11-24：上游示例 `9175031377`（甜瓜漫剧）当时是回放，判为未开播；不存在的 `room_id=1` 判为链接无效。在播的 `11690716886`（面部提升祝东升）五档都取到有效 m3u8；经录制引擎录原画 48.0 秒（HLS，输出 TS），FFmpeg 完整解码 0 错误 | 已实现待验证 |
| 知乎 | `www.zhihu.com/theater/{直播间号}`（上游示例 `…/theater/10687?drama_id=2037464603865642996`，`drama_id` 忽略） | 不需要。用户 Cookie 可选，只发给页面，取流不带 | 只按域名 `zhihu.com` 和 `/theater/{纯数字}` 识别，不发请求；检测时页面没有 `theater` 数据判为直播间不存在，`drama.status` 不是 1 判为未开播 | 只有一档（FLV + HLS），五档画质都用它，录 HLS | 2026-11-24：上游示例 `10687`（闪电新闻）已结束，判为未开播；不存在的 `99999999` 判为链接无效。在播的 `55785`（中国新闻网）五档都取到有效 m3u8；经录制引擎录 40.0 秒（H.264 High 1080p25 + AAC-LC 48 kHz），FFmpeg 解码无错误，仅开头有一条 SEI 先于 SPS 的提示（源流特性，测试里放行） | 已实现待验证 |
| 猫耳FM | `fm.missevan.com/live/{房间号}`（上游示例 `…/live/868895007`，可带查询参数） | 不需要。用户 Cookie 可选，只发给接口，取流不带 | 只按域名 `fm.missevan.com` 和 `/live/{纯数字}` 识别，不发请求；检测时接口 404 判为直播间不存在，`broadcasting` 不为真判为未开播 | 音频直播（AAC 音频加 16×16 占位视频），只有一档（FLV + HLS），五档画质都用它，录 FLV | 2026-11-24：上游示例 `868895007` 未开播，判为未开播；不存在的 `1` 判为链接无效（404）。在播的 `869138407`（李晚星_全能主播）五档都取到流；经录制引擎录 30.4 秒，FFmpeg 完整解码 0 错误 | 已实现待验证 |
| TikTok | `www.tiktok.com/@{用户名}/live`，也认 `/@{用户名}` 主页、`m.tiktok.com` 和分享短链 `vt.tiktok.com/…`、`vm.tiktok.com/…`、`www.tiktok.com/t/…`（跳转后取用户名） | 不需要。没填 Cookie 时用上游的默认 `ttwid`；用户 Cookie 只发给页面和 App 接口，取流不带。年龄限制的直播需要登录后的 Cookie。中国大陆需要 HTTP 代理 | 按域名 `tiktok.com` 和 `/@{用户名}` 识别，不发请求；检测时页面没有直播间数据再查 App 接口，`user_not_found` 判为链接无效，`user.status` 不是 2 判为未开播 | `streamData` 里有码率的档按码率从高到低建档（实测 `uhd_60` 5000、`hd_60` 3000、`uhd` 1800、`hd` 1200、`origin` 1000、`sd` 800、`ld` 600 kbps），依次对应原画到流畅；新闻类直播间常只有 `hd` 一档（1280×720）。录 FLV | 2026-11-24（经 `127.0.0.1:7890` HTTP 代理，测试用本地中转代理记录每个连接）：`@tiktok` 识别为「TikTok」（未开播）；不存在的 `@nonexistentuserzz9q8` 判为链接无效。在播的 `@nbcnews` 取到 `hd` 档，五档都选它；经录制引擎录 FLV 30 秒（1280×720 29.97fps H.264 High + AAC-LC 44.1 kHz），FFmpeg 完整解码 0 错误；中转代理记录到页面（`www.tiktok.com`）、探测（`pull-hls-f16-tt01.tiktokcdn-us.com`）和录制（`pull-f5-tt01.tiktokcdn-us.com`）都经过代理。该代理节点到 TikTok CDN 只有约 25–150 KB/s，低于这路流约 260 KB/s 的码率，30 秒只录到 4.2 秒内容。分享短链、年龄限制、主播下播收尾尚未验证 | 已实现待验证 |
| Twitch | `www.twitch.tv/{频道名}`（可带查询参数和子页面，如 `/videos`），也认 `m.twitch.tv/{频道名}` 和 `player.twitch.tv/?channel={频道名}` | 不需要。用户 Cookie 可选，只随 GQL 请求发送，取流不带。中国大陆需要 HTTP 代理 | 按域名 `twitch.tv` 和路径第一段识别，不发请求，站内页面（`directory`、`videos` 等）不算频道；检测时 GQL `user` 为空判为链接无效，`stream` 为空判为未开播 | 主播放列表按带宽从高到低建档（实测 1080p60、720p60、480p30、360p30、160p30，依次对应原画到流畅），去掉纯音频档。录 HLS | 2026-11-24（经 `127.0.0.1:7890` HTTP 代理，测试用本地中转代理记录每个连接）：不存在的 `nonexistentchannelzz9q` 判为链接无效；未开播的 `shroud` 判为未开播。在播的 `nix` 五档依次取到 1080p60 到 160p30；经录制引擎录标清档 30 秒，得到 20.0 秒 640×360 30fps H.264 Main + AAC-LC 48 kHz，FFmpeg 完整解码 0 错误；中转代理记录到 GQL、usher、媒体播放列表（`usw24.playlist.ttvnw.net`）和分片（`*.cloudfront.hls.ttvnw.net`）共 12 个连接都经过代理。插播广告、主播下播收尾当时尚未验证。2026-11-30 Mac mini 上用 CLI（main `51f9d55`，标清，检测间隔 60 秒）完整走通「开播自动录 → 下播收尾 → 文件可播放」：在播的 `alanzoka`（经代理）添加后约 6 秒开始录制；中途代理断开时记「录制结束：网络错误」，转 MP4 后接着录；17:41 记「已下播」，回到「等待开播」。8 个 TS 和 8 个 MP4 完整解码 0 错误。 | 已验证 |
| YouTube | 频道直播页 `www.youtube.com/@{名称}/live`（也认 `/channel/{UC…}`、`/c/…`、`/user/…` 和不带 `/live` 的频道链接），直播视频 `watch?v={id}`、`/live/{id}`、`youtu.be/{id}`；`m.youtube.com` 也认 | 一般不需要；代理 IP 被 YouTube 风控（「Sign in to confirm you’re not a bot」）时需要登录后的 YouTube Cookie。用户 Cookie 发给页面和 yt-dlp（临时 Netscape 文件，用完即删），取流不带。中国大陆需要 HTTP 代理 | 按域名和路径识别，不发请求；检测时 404 判为链接无效，频道主页（无播放器数据）、普通视频和已结束的直播判为未开播 | yt-dlp 给出的 HLS 音视频格式按分辨率从高到低建档（实测 1080p、720p、480p、360p、240p、144p），去掉纯音频。录 HLS | 2026-11-24（经 `127.0.0.1:7890` HTTP 代理，出口为美国 AWS IP，测试用本地中转代理记录每个连接）：从空目录下载 yt-dlp 2026.11.23 和 Deno 2.9.8 用时 38.6 秒（经代理连 `github.com`、`release-assets.githubusercontent.com`），校验、试运行后安装；另一个管理器在同一目录、用不存在的代理时立即复用（0 ms，不联网）。不存在的 `@nonexistenthandlezz9q` 判为链接无效；未开播的 `@mkbhd` 判为未开播并取到频道名。带登录后的 Cookie 时 `@LofiGirl` 识别为开播，yt-dlp 每次约 9–11 秒，取到 1080p 到 144p 六档，五档依次对应原画到流畅；不带 Cookie 时判为需要登录（机器人验证）。经录制引擎录标清档（360p）30 秒，得到 40.0 秒 640×360 30fps H.264 Main + AAC-LC 44.1 kHz，FFmpeg 完整解码 0 错误；中转代理记录到 yt-dlp、媒体播放列表（`manifest.googlevideo.com`）和两个分片主机（`rr*.googlevideo.com`）共 20 个连接都经过代理；临时 Cookie 文件用完已删除。直连住宅 IP 不带 Cookie、主播下播收尾、Docker 镜像尚未验证 | 已实现待验证 |
| SOOP | `play.sooplive.com/{主播ID}`（上游示例 `…/superbsw123/277837074`，场次号忽略），也认 `sooplive.co.kr`、`ch.sooplive.com/{主播ID}`；密码房间链接后加 `?pwd=密码` | 公开直播不需要。成人或年龄限制的直播需要登录后的 Cookie（不支持账号密码登录）。中国大陆需要 HTTP 代理 | 按域名 `sooplive.com`/`sooplive.co.kr` 和路径第一段识别，不发请求；检测时昵称接口 `RESULT` 为 0 判为链接无效，播放接口 `RESULT` 为 0 判为未开播，`-6` 判为需要登录 | 主播放列表按带宽从高到低建档（实测 1080p、720p、540p、360p，依次对应原画到流畅，流畅补 360p）。录 HLS | 2026-11-24（经系统代理访问）：不存在的 `zzzznotexist1` 判为链接无效；未开播的 `superbsw123` 判为未开播。在播的 `phonics1`（김민교）五档依次取到 1080p 到 360p；经录制引擎录 360p 档 32.0 秒（640×360 60fps H.264 High + AAC-LC 48 kHz），FFmpeg 完整解码 0 错误。成人直播、密码房间、下播收尾当时尚未验证。2026-11-30 Mac mini 上用 CLI（main `51f9d55`，标清，检测间隔 60 秒）完整走通「开播自动录 → 下播收尾 → 文件可播放」：在播的 `lshooooo`（이상호，没走代理）添加后约 13 秒开始录制，30 分钟分段正常；18:05 记「已下播」，回到「等待开播」。6 个 TS 和 6 个 MP4 完整解码 0 错误。 | 已验证 |
| CHZZK | `chzzk.naver.com/live/{频道ID}`（上游示例 `…/live/458f6ec20b034f49e0fc6d03921646d2`），也认频道主页 `chzzk.naver.com/{频道ID}`、`m.chzzk.naver.com` | 公开直播不需要。成人直播需要登录后的 Cookie；部分直播限韩国地区。中国大陆需要 HTTP 代理 | 按域名 `chzzk.naver.com` 和 32 位十六进制频道 ID 识别，不发请求；检测时接口 `code` 404 判为链接无效，`status` 不是 `OPEN` 判为未开播，成人直播无 Cookie 判为需要登录 | 主播放列表按带宽从高到低建档（实测 1080p60、720p60、480p30、360p30、144p30，依次对应原画到流畅）。录 HLS，输入加 `-extension_picky 0` | 2026-11-24（经系统代理访问）：不存在的全 0 频道判为链接无效；未开播的 `치지직`（`c42cd75e…`）判为未开播；成人直播的 `풍월량`（`7ce8032…`）判为需要登录。在播的 `울프`（`0b33823a…`）五档依次取到 1080p 到 144p；经录制引擎录原画档（含 `-extension_picky 0`）得到 20.0 秒 1920×1080 60fps H.264 High + AAC-LC 48 kHz，FFmpeg 完整解码 0 错误。带登录 Cookie 的成人直播、下播收尾当时尚未验证。2026-11-30 Mac mini 上用 CLI（main `51f9d55`，标清，检测间隔 60 秒）完整走通「开播自动录 → 下播收尾 → 文件可播放」：在播的 `강소연`（`dc7fb0d0…`，经代理）添加后约 9 秒开始录制；15:30 断流一次，收尾、转 MP4 后接着录；16:06 记「已下播」，回到「等待开播」。3 个 TS 和 3 个 MP4 完整解码 0 错误。 | 已验证 |
| TwitCasting | `twitcasting.tv/{用户名}`（也认 `/{用户名}/movie/{直播号}`、`c:` 等前缀的第三方账号） | 公开直播不需要。密码直播和成员限定直播需要登录后的 Cookie（不支持账号密码登录） | 按域名 `twitcasting.tv` 和路径第一段识别，不发请求；检测时页面跳回首页判为链接无效，`data-is-onlive` 不为 `true` 判为未开播，开播但没有 HLS 流判为需要登录 | `tc-hls` 的 `high`、`medium`、`low` 三档，依次对应原画、超清、高清，标清和流畅补 `low`。录 HLS | 2026-11-24（经系统代理访问）：不存在的 `zzzznotexist1234` 判为链接无效；未开播的 `twitcasting_jp` 判为未开播。在播的 `yabotanan12` 取到三档；经录制引擎录原画档 24.0 秒（1920×1080 60fps H.264 High + AAC-LC 48 kHz），FFmpeg 完整解码 0 错误。密码直播、成员限定、下播收尾当时尚未验证。2026-11-30 Mac mini 上用 CLI（main `51f9d55`，标清，检测间隔 60 秒）完整走通「开播自动录 → 下播收尾 → 文件可播放」：在播的 `date2o2pp`（经代理）添加后开始录制；18:16 记「已下播」，回到「等待开播」。6 个 TS 和 6 个 MP4 完整解码 0 错误。 | 已验证 |
| ShowRoom | `www.showroom-live.com/r/{房间名}`，也认 `/room/profile?room_id={房间号}`（上游示例）和单段路径 `/{房间名}` | 公开直播不需要。付费或限定直播需要登录后的 Cookie。中国大陆需要 HTTP 代理 | 按域名 `showroom-live.com` 和路径识别，不发请求；检测时找不到房间判为链接无效，`live_status` 不是 2 判为未开播，没有 `hls_all` 地址判为需要登录 | `hls_all` 主播放列表按带宽从高到低建档（实测 1080p、360p、144p，依次对应原画、超清、高清，标清和流畅补 144p）。录 HLS | 2026-11-24（经系统代理访问）：不存在的 `zzzznotexist99` 判为链接无效；未开播的 `room_id=100`（东京アイドル劇場）判为未开播。在播的 `615191698244`（房间号 130997）五档依次取到 1080p、360p、144p；经录制引擎录原画档 31.6 秒（640×360 15fps H.264 Main + AAC-LC 48 kHz），FFmpeg 完整解码，只有源流时间戳重复的提示。付费直播、下播收尾尚未验证 | 已实现待验证 |
| 17Live | `17.live/{语言}/live/{房间号}`（上游示例 `…/en/live/6302408`），也认 `17.live/live/{房间号}`、`/profile/r/{房间号}` | 不需要。用户 Cookie 只发给接口 | 按域名 `17.live` 和数字房间号识别，不发请求；检测时接口 `errorCode` 7 判为链接无效，`errorCode` 37 或 `status` 不是 2 判为未开播 | 只有一路 FLV（`urlHighQuality`），五档画质都用它。录 FLV，取流带 `Referer: https://17.live/` | 2026-11-24（经系统代理访问）：不存在的 `99999999999` 判为链接无效；已下播的 `6302408` 判为未开播。在播的 `321847`（沐辰Apo）五档都取到 FLV；经录制引擎录 43.9 秒（1080×1920 60fps H.264 High + AAC-LC 48 kHz），FFmpeg 完整解码 0 错误。HEVC 源流、下播收尾尚未验证 | 已实现待验证 |

上游项目与完整平台示例见 [StreamCap](https://github.com/ihmily/StreamCap)。录播宝的技术选型、FFmpeg 分发和验收规则见 [AGENTS.md](../../AGENTS.md)。
