#!/usr/bin/env bash
#
# 在服务器上发布或回滚官网（lubobao.xiaofany.com）。以 deploy 用户执行。见 deploy/site/install.sh 开头的说明。
# 镜像里只有网站文件（/site），不运行容器：拉取后解出到站点目录的 releases/<版本>/，再把 current 链接切过去。
# Caddy 的站点根目录是 /www/wwwroot/lubobao.xiaofany.com/current，切换链接即生效，不用重载 Caddy。
#
# 用法：
#   release.sh deploy <版本号> <镜像摘要> [--registry-login]
#       按摘要从 ACR 拉取镜像（仓库地址固定在 /opt/lubobao/bin/image-repository）并发布。部署密钥经 deploy-entry 调用这一项。
#       --registry-login：从标准输入读两行 ACR 用户名、密码，只用于这次拉取，不保存在服务器上
#   release.sh rollback   切回上一个版本

set -Eeuo pipefail

APP_HOME="${APP_HOME:-/opt/lubobao}"
BIN="$APP_HOME/bin"
SITE_ROOT="${SITE_ROOT:-/www/wwwroot/lubobao.xiaofany.com}"
RELEASES="$SITE_ROOT/releases"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
# 少了这些文件官网或一键安装就坏了，解出来后先检查
REQUIRED_FILES=(index.html styles.css site.js install.sh install-cli.sh)
# 用 sudo -u deploy 从 /root 之类 deploy 读不了的目录执行时，docker 会因读不了当前目录而报错
cd "$APP_HOME"

ACTION="${1:-}"
REGISTRY_LOGIN=false
DEPLOY_TAG=""
DEPLOY_DIGEST=""
case "$ACTION" in
    deploy)
        DEPLOY_TAG="${2:-}"
        DEPLOY_DIGEST="${3:-}"
        case "${4:-}" in
            "") ;;
            --registry-login) REGISTRY_LOGIN=true ;;
            *)
                printf '未知参数：%s\n' "$4" >&2
                exit 1
                ;;
        esac
        [[ $# -le 4 ]] || {
            echo "参数过多" >&2
            exit 1
        }
        ;;
    rollback)
        [[ $# -eq 1 ]] || {
            echo "rollback 不带参数" >&2
            exit 1
        }
        ;;
    *)
        echo "用法：release.sh deploy <版本号> <镜像摘要> [--registry-login] | rollback" >&2
        exit 1
        ;;
esac

step() {
    printf '\n==> %s\n' "$*"
}

fail() {
    printf '发布失败：%s\n' "$*" >&2
    exit 1
}

link_tag() {
    if [[ -L "$SITE_ROOT/$1" ]]; then
        basename "$(readlink "$SITE_ROOT/$1")"
    fi
}

# 先建临时链接再 rename，替换是原子的，Caddy 不会看到链接不存在的瞬间
set_link() {
    local name="$1" tag="$2"
    ln -sfn "releases/$tag" "$SITE_ROOT/.$name.new"
    mv -Tf "$SITE_ROOT/.$name.new" "$SITE_ROOT/$name"
}

switch_to() {
    local tag="$1" old
    old="$(link_tag current)"
    set_link current "$tag"
    if [[ -n "$old" && "$old" != "$tag" ]]; then
        set_link previous "$old"
    fi
}

preflight() {
    command -v docker > /dev/null || fail "未安装 Docker"
    [[ -d "$SITE_ROOT" && -w "$SITE_ROOT" ]] || fail "$(id -un) 不能写 $SITE_ROOT，请用 install.sh 安装"
    mkdir -p "$RELEASES"
}

cleanup_releases() {
    local current previous name tag count=0
    current="$(link_tag current)"
    previous="$(link_tag previous)"
    while read -r name; do
        tag="$(basename "$name")"
        count=$((count + 1))
        if [[ $count -le $KEEP_RELEASES || "$tag" == "$current" || "$tag" == "$previous" ]]; then
            continue
        fi
        rm -rf "${RELEASES:?}/$tag"
    done < <(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-)
}

# 按摘要拉取镜像，把 /site 解到 $2，然后删掉镜像（回滚只用解出来的文件，不需要镜像）
extract_image() {
    local image="$1" dest="$2" user password cfg cid status=0
    if $REGISTRY_LOGIN; then
        IFS= read -r user || true
        IFS= read -r password || true
        [[ -n "$user" && -n "$password" ]] || fail "--registry-login 需要从标准输入读两行：ACR 用户名、密码"
        # 临时登录目录，拉完就删，凭据不留在服务器上
        cfg="$(mktemp -d)"
        printf '%s' "$password" | DOCKER_CONFIG="$cfg" docker login "${image%%/*}" --username "$user" --password-stdin > /dev/null \
            && DOCKER_CONFIG="$cfg" docker pull -q "$image" > /dev/null || status=$?
        rm -rf "$cfg"
    else
        docker pull -q "$image" > /dev/null || status=$?
    fi
    [[ $status -eq 0 ]] || fail "拉取镜像失败：$image"

    # 镜像没有可执行文件，只建容器不启动，命令随便给一个
    cid="$(docker create "$image" none)" || fail "无法从镜像创建容器：$image"
    docker cp -q "$cid:/site/." "$dest/" || status=$?
    docker rm "$cid" > /dev/null || true
    docker image rm "$image" > /dev/null 2>&1 || true
    [[ $status -eq 0 ]] || fail "镜像里没有 /site：$image"
}

deploy() {
    local tag="$DEPLOY_TAG" digest="$DEPLOY_DIGEST" repository image tmp f
    [[ "$tag" =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$ ]] || fail "版本号无效：$tag"
    [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || fail "镜像摘要无效：$digest"
    repository="$(tr -d '[:space:]' < "$BIN/image-repository" 2> /dev/null || true)"
    [[ "$repository" =~ ^[a-z0-9][a-z0-9.-]*\.aliyuncs\.com/[a-z0-9][a-z0-9_.-]*/[a-z0-9][a-z0-9_.-]*$ ]] \
        || fail "$BIN/image-repository 应为 <ACR 地址>/<命名空间>/<仓库>，请用 install.sh 安装"
    image="$repository@$digest"

    step "拉取并解出 $tag"
    tmp="$(mktemp -d "$RELEASES/.incoming-XXXXXX")"
    trap 'rm -rf "$tmp"' EXIT
    extract_image "$image" "$tmp"

    # 隐藏文件不发布（和原来 rsync --exclude='.*' 一致）；权限统一，Caddy 容器以 root 读，但不留可写位
    find "$tmp" -mindepth 1 -name '.*' -prune -exec rm -rf {} +
    find "$tmp" -type d -exec chmod 755 {} +
    find "$tmp" -type f -exec chmod 644 {} +
    for f in "${REQUIRED_FILES[@]}"; do
        [[ -s "$tmp/$f" ]] || fail "镜像里没有 $f 或为空，线上仍是原版本"
    done
    echo "$digest" > "$tmp/.image-digest"
    chmod 755 "$tmp"

    if [[ "$(link_tag current)" == "$tag" ]]; then
        # 同一版本重新发布：当前目录正在被访问，不能原地替换，换个名字再切
        tag="$tag-$(date +%Y%m%d%H%M%S)"
    fi
    rm -rf "${RELEASES:?}/$tag"
    mv -T "$tmp" "$RELEASES/$tag"
    trap - EXIT

    step "切换到 $tag"
    switch_to "$tag"

    step "清理旧版本"
    cleanup_releases
    printf '\n发布完成：%s\n' "$tag"
}

rollback() {
    local target
    target="$(link_tag previous)"
    [[ -n "$target" && -d "$RELEASES/$target" ]] || fail "没有可回滚的上一版本"
    step "回滚到 $target"
    switch_to "$target"
    printf '\n回滚完成：%s\n' "$target"
}

preflight

# 防止两次发布同时执行
[[ -e "$APP_HOME/.release.lock" ]] || : > "$APP_HOME/.release.lock"
exec 9< "$APP_HOME/.release.lock"
flock -n 9 || fail "另一个发布正在进行"

case "$ACTION" in
    deploy) deploy ;;
    rollback) rollback ;;
esac
