#!/usr/bin/env bash
#
# 安装或更新服务器上官网（lubobao.xiaofany.com）的部署环境（root 执行，只在首次和本目录脚本有改动时执行）。
# 照搬 remi、umi 等项目的做法（同一台服务器，同一个 deploy 用户和 deploy-gate）。
# 在本机仓库根目录（Git Bash）运行，经 ssh 以 root 在服务器上执行：
#
#   INSTALL_HOST=root@121.199.68.115 \
#   IMAGE_REPOSITORY=<ACR VPC 地址>/seansongx/lubobao-site \
#   bash deploy/site/install.sh
#
# 可选：DEPLOY_PUBKEY='ssh-ed25519 AAAA… lubobao-deploy'  把这把公钥加给 deploy 用户，并限定只能部署 lubobao
#
# 在服务器上做的事（都可以重复执行）：
#   - deploy 用户：不设密码、只能用密钥登录、无 sudo，加入 docker 组
#   - /usr/local/bin/deploy-gate：所有项目共用的部署入口（root 所有），和其他项目仓库里的保持一字不差
#   - /opt/lubobao：归 deploy，放发布锁；/opt/lubobao/bin 放发布脚本和镜像仓库地址，归 root，deploy 只能执行不能改
#   - /www/wwwroot/lubobao.xiaofany.com：归 deploy，下面是 releases/<版本>/ 和指向当前版本的 current 链接。
#     第一次安装时把目录里原有的网站文件复制成 releases/initial 并指向它，原文件不动。
# Caddy 的站点根目录要设成 /www/wwwroot/lubobao.xiaofany.com/current（一次性，改 /opt/caddy/conf/Caddyfile 后
# validate、reload），之后可以删掉站点目录顶层的旧文件。
# 本目录的脚本改了以后要重新执行一次，Actions 不会更新它们。
#
# 发布流程：main 上 website/ 有改动 → GitHub Actions 把 website/ 打成镜像推到 ACR → SSH 以 deploy 登录执行
#   deploy <版本号> <镜像摘要> → deploy-entry → release.sh：按摘要拉镜像、解出文件、检查、切换 current；保留 5 个版本
#
# GitHub 仓库的 Actions 变量和密钥（.github/workflows/deploy-site.yml 用）：
#   变量 ACR_REGISTRY（ACR 公网地址，不带 -vpc）、ACR_NAMESPACE；可选 ACR_REPOSITORY（默认 lubobao-site）、
#        SITE_DEPLOY_PORT（默认 22）、SITE_URL
#   密钥 ACR_USERNAME、ACR_PASSWORD、SITE_DEPLOY_HOST、SITE_DEPLOY_SSH_KEY（部署私钥，设完删掉本机那份）、
#        SITE_DEPLOY_KNOWN_HOSTS（ssh-keyscan <服务器> 的输出）
# 生成部署密钥：ssh-keygen -t ed25519 -N '' -C lubobao-deploy -f lubobao-deploy，公钥经 DEPLOY_PUBKEY 传给本脚本
#
# 运维（在服务器上以 root 登录后，用 deploy 的身份执行，免得留下 root 所有的文件）：
#   sudo -u deploy bash /opt/lubobao/bin/release.sh rollback   # 切回上一版本
#   ls -l /www/wwwroot/lubobao.xiaofany.com                    # current、previous 指向哪个版本
# 作废部署密钥：删掉 /home/deploy/.ssh/authorized_keys 里 deploy-gate lubobao 那一行。

set -Eeuo pipefail

APP=lubobao
SITE_ROOT=/www/wwwroot/lubobao.xiaofany.com
FILES=(deploy-gate deploy-entry release.sh install.sh)

# ---------------- 本机：打包脚本，传到服务器执行 ----------------
if [[ "${1:-}" != --on-server ]]; then
    HOST="${INSTALL_HOST:?请设置 INSTALL_HOST，如 root@1.2.3.4}"
    REPO="${IMAGE_REPOSITORY:?请设置 IMAGE_REPOSITORY，如 crpi-xxx-vpc.cn-hangzhou.personal.cr.aliyuncs.com/seansongx/lubobao-site}"
    cd "$(dirname "$(readlink -f "$0")")"
    # 参数用 base64 传，避免远端 shell 解析空格和括号
    key_b64="$(printf '%s' "${DEPLOY_PUBKEY:-}" | base64 -w0)"
    tar -cf - "${FILES[@]}" | ssh "$HOST" \
        "set -e; d=\$(mktemp -d); trap 'rm -rf \"\$d\"' EXIT; tar -xf - -C \"\$d\"; bash \"\$d/install.sh\" --on-server '$REPO' '$key_b64'"
    exit
fi

# ---------------- 服务器：root 执行 ----------------
REPO="$2"
PUBKEY="$(base64 -d <<< "${3:-}")"
SRC="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
APP_HOME="/opt/$APP"

fail() {
    printf '安装失败：%s\n' "$*" >&2
    exit 1
}

[[ "$(id -u)" == 0 ]] || fail "需要 root"
[[ "$REPO" =~ ^[a-z0-9][a-z0-9.-]*\.aliyuncs\.com/[a-z0-9][a-z0-9_.-]*/[a-z0-9][a-z0-9_.-]*$ ]] \
    || fail "IMAGE_REPOSITORY 格式不对：$REPO"
getent group docker > /dev/null || fail "没有 docker 组"

echo "==> deploy 用户"
if ! id deploy > /dev/null 2>&1; then
    useradd --create-home --shell /bin/bash --groups docker deploy
    echo "  已创建"
fi
usermod -aG docker deploy
passwd -l deploy > /dev/null # 不能用密码登录
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
touch /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 600 /home/deploy/.ssh/authorized_keys

if [[ -n "$PUBKEY" ]]; then
    [[ "$PUBKEY" =~ ^ssh-(ed25519|rsa)\ [A-Za-z0-9+/=]+( .*)?$ ]] || fail "DEPLOY_PUBKEY 格式不对"
    body="$(awk '{print $2}' <<< "$PUBKEY")"
    if grep -qF "$body" /home/deploy/.ssh/authorized_keys; then
        echo "  公钥已存在"
    else
        printf 'command="/usr/local/bin/deploy-gate %s",restrict %s\n' "$APP" "$PUBKEY" >> /home/deploy/.ssh/authorized_keys
        echo "  已添加公钥，限定只能部署 $APP"
    fi
fi

echo "==> 部署入口 /usr/local/bin/deploy-gate"
if [[ -f /usr/local/bin/deploy-gate ]] && ! cmp -s "$SRC/deploy-gate" /usr/local/bin/deploy-gate; then
    fail "服务器上的 deploy-gate 和本仓库的不一样。它是各项目共用的，先确认哪份是新的，再让两边一致"
fi
install -m 755 -o root -g root "$SRC/deploy-gate" /usr/local/bin/deploy-gate

echo "==> $APP_HOME"
install -d -m 750 -o deploy -g deploy "$APP_HOME"
install -d -m 755 -o root -g root "$APP_HOME/bin"
for f in deploy-entry release.sh; do
    install -m 644 -o root -g root "$SRC/$f" "$APP_HOME/bin/$f"
done
printf '%s\n' "$REPO" > "$APP_HOME/bin/image-repository"
chmod 644 "$APP_HOME/bin/image-repository"
echo "  镜像仓库：$REPO"
if [[ -e "$APP_HOME/.release.lock" ]]; then
    chown deploy:deploy "$APP_HOME/.release.lock"
fi

echo "==> $SITE_ROOT"
install -d -m 755 "$SITE_ROOT"
chown deploy:deploy "$SITE_ROOT"
install -d -m 755 -o deploy -g deploy "$SITE_ROOT/releases"
if [[ ! -L "$SITE_ROOT/current" && -s "$SITE_ROOT/index.html" ]]; then
    # 原来直接放在站点目录顶层的文件：复制一份作为第一个版本，原文件留给 Caddy 继续用，改完 Caddy 再删
    initial="$SITE_ROOT/releases/initial"
    rm -rf "$initial"
    mkdir "$initial"
    find "$SITE_ROOT" -mindepth 1 -maxdepth 1 ! -name releases ! -name '.*' -exec cp -a {} "$initial/" \;
    chown -R deploy:deploy "$initial"
    ln -sfn releases/initial "$SITE_ROOT/current"
    chown -h deploy:deploy "$SITE_ROOT/current"
    echo "  原有文件已复制到 releases/initial，current 指向它"
fi
chown -R deploy:deploy "$SITE_ROOT/releases"
for link in current previous; do
    if [[ -L "$SITE_ROOT/$link" ]]; then
        chown -h deploy:deploy "$SITE_ROOT/$link"
    fi
done

if ! grep -qF "root * $SITE_ROOT/current" /opt/caddy/conf/Caddyfile 2> /dev/null; then
    echo "  注意：Caddy 的站点根目录还不是 $SITE_ROOT/current，见本脚本开头的说明"
fi

echo "==> 完成"
