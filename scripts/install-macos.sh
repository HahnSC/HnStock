#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_NAME="HnStockView"
TARGET="/Applications/${APP_NAME}.app"
BUILD_FIRST=0
LAUNCH=1
OPEN_ONLY=0
DMG_PATH=""

installed_app_pids() {
  ps -axo pid=,comm= | awk -v app="$TARGET/Contents/MacOS/hnstockview" '$2 == app {print $1}'
}

launch_and_verify() {
  open "$TARGET"
  # open 返回后，macOS 的窗口状态恢复偶尔会在 2-3 秒后才关闭进程；
  # 因此不要只检查启动瞬间，等待足够时间再复核。
  sleep 3.5
  if [[ -z "$(installed_app_pids)" ]]; then
    echo "首次启动未保持运行，重试 open..."
    open "$TARGET"
    sleep 3
  fi
  if [[ -z "$(installed_app_pids)" ]]; then
    echo "open 启动仍不稳定，改为直接后台拉起主程序..."
    nohup "$TARGET/Contents/MacOS/hnstockview" >/tmp/hnstockview-open-fallback.log 2>&1 &
    sleep 2
  fi
  if [[ -z "$(installed_app_pids)" ]]; then
    echo "错误：${APP_NAME} 启动后没有保持运行；请查看 /tmp/hnstockview-open-fallback.log" >&2
    exit 1
  fi
}

usage() {
  cat <<USAGE
用法：bash scripts/install-macos.sh [选项]

默认行为：寻找最新的 HnStockView DMG，覆盖安装到 /Applications 并启动。

选项：
  --build       先执行 npm run build:tauri，再安装新 DMG
  --dmg PATH    使用指定 DMG
  --no-launch   安装后不启动应用
  --open-only   不安装，只打开 /Applications/${APP_NAME}.app
  -h, --help    显示帮助
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --build)
      BUILD_FIRST=1
      ;;
    --dmg)
      shift
      if [[ $# -eq 0 ]]; then
        echo "错误：--dmg 后面需要 DMG 路径" >&2
        exit 2
      fi
      DMG_PATH="$1"
      ;;
    --no-launch)
      LAUNCH=0
      ;;
    --open-only)
      OPEN_ONLY=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数：$1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "错误：这个脚本只支持 macOS" >&2
  exit 1
fi

if [[ "$OPEN_ONLY" == 1 ]]; then
  if [[ ! -d "$TARGET" ]]; then
    echo "错误：尚未安装 $TARGET" >&2
    exit 1
  fi
  launch_and_verify
  echo "已启动 $TARGET"
  exit 0
fi

if [[ "$BUILD_FIRST" == 1 ]]; then
  echo "==> 重新打包 ${APP_NAME}"
  (cd "$ROOT" && npm run build:tauri)
fi

if [[ -z "$DMG_PATH" ]]; then
  arch="$(uname -m)"
  arch_suffix="aarch64"
  if [[ "$arch" == "x86_64" ]]; then
    arch_suffix="x64"
  fi
  DMG_PATH="$(ls -t "$ROOT"/src-tauri/target/release/bundle/dmg/${APP_NAME}_*_${arch_suffix}.dmg 2>/dev/null | head -n 1 || true)"
fi

if [[ -z "$DMG_PATH" || ! -f "$DMG_PATH" ]]; then
  echo "错误：没有找到 DMG。可先运行：npm run install:app:build" >&2
  exit 1
fi

if [[ ! -w "/Applications" ]]; then
  echo "错误：当前用户没有 /Applications 写入权限" >&2
  exit 1
fi

echo "==> 挂载安装包：$DMG_PATH"
ATTACH_OUTPUT="$(hdiutil attach -nobrowse -readonly "$DMG_PATH")"
MOUNT_POINT="$(printf '%s\n' "$ATTACH_OUTPUT" | sed -n 's#^.*\(/Volumes/.*\)$#\1#p' | tail -n 1)"
if [[ -z "$MOUNT_POINT" || ! -d "$MOUNT_POINT/$APP_NAME.app" ]]; then
  echo "错误：DMG 中没有找到 $APP_NAME.app" >&2
  exit 1
fi

cleanup() {
  hdiutil detach "$MOUNT_POINT" >/dev/null 2>&1 || true
  if [[ -n "${STAGE_DIR:-}" && -d "${STAGE_DIR:-}" ]]; then
    rm -rf "$STAGE_DIR"
  fi
}
trap cleanup EXIT

echo "==> 拷贝并校验应用"
STAGE_DIR="$(mktemp -d /tmp/hnstockview-install.XXXXXX)"
ditto "$MOUNT_POINT/$APP_NAME.app" "$STAGE_DIR/$APP_NAME.app"
xattr -dr com.apple.quarantine "$STAGE_DIR/$APP_NAME.app" 2>/dev/null || true
codesign --verify --deep --strict "$STAGE_DIR/$APP_NAME.app"

RUNNING_PIDS="$(installed_app_pids)"
if [[ -n "$RUNNING_PIDS" ]]; then
  echo "==> 关闭正在运行的已安装版本"
  # 只优雅结束 /Applications 里的正式版本，不影响开发版进程。
  echo "$RUNNING_PIDS" | xargs kill 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    RUNNING_PIDS="$(installed_app_pids)"
    [[ -z "$RUNNING_PIDS" ]] && break
    sleep 0.3
  done
  if [[ -n "$RUNNING_PIDS" ]]; then
    echo "错误：旧版本没有在 3 秒内退出；请先手动退出 ${APP_NAME} 后重试" >&2
    exit 1
  fi
fi

if [[ -d "$TARGET" ]]; then
  BACKUP="$HOME/.Trash/${APP_NAME}.app.backup.$(date +%Y%m%d-%H%M%S)-$$"
  echo "==> 旧版本移入废纸篓：$BACKUP"
  mv "$TARGET" "$BACKUP"
fi

echo "==> 安装到 $TARGET"
ditto "$STAGE_DIR/$APP_NAME.app" "$TARGET"
xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null || true
codesign --verify --deep --strict "$TARGET"

VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$TARGET/Contents/Info.plist" 2>/dev/null || echo unknown)"
echo "安装完成：${TARGET}（版本 ${VERSION}）"

if [[ "$LAUNCH" == 1 ]]; then
  launch_and_verify
  echo "已启动 ${APP_NAME}"
fi
