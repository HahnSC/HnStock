#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "用法: parse-release-request.sh <windows|macos-intel|macos-arm64>" >&2
  exit 2
fi
platform_key="$1"

normalize_and_output() {
  local raw="$1"
  if [[ ! "$raw" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$ ]]; then
    echo "无效版本号：${raw}。示例：/build ${platform_key} v0.1.8" >&2
    exit 2
  fi
  local tag="$raw"
  [[ "$tag" == v* ]] || tag="v$tag"
  printf 'tag=%s\n' "$tag"
  printf 'version=%s\n' "${tag#v}"
}

if [[ "${GITHUB_EVENT_NAME:-}" == "workflow_dispatch" ]]; then
  normalize_and_output "${INPUT_VERSION:-}"
  exit 0
fi

if [[ "${GITHUB_EVENT_NAME:-}" != "issue_comment" ]]; then
  echo "不支持的事件：${GITHUB_EVENT_NAME:-<empty>}" >&2
  exit 2
fi

first_line="$(jq -r '.comment.body // ""' "$GITHUB_EVENT_PATH" | sed -n '1p' | tr -d '\r')"
read -r command platform version extra <<<"$first_line"

if [[ "$command" != "/build" ]]; then
  echo "不是构建命令：$first_line" >&2
  exit 2
fi
if [[ "$platform" != "$platform_key" && "$platform" != "all" ]]; then
  echo "评论平台 ${platform} 不匹配当前 workflow ${platform_key}" >&2
  exit 2
fi
if [[ -z "${version:-}" || -n "${extra:-}" ]]; then
  echo "命令格式应为：/build ${platform_key} v0.1.8，或 /build all v0.1.8" >&2
  exit 2
fi

normalize_and_output "$version"
