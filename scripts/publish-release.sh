#!/usr/bin/env bash
set -euo pipefail

repo="${GITHUB_REPOSITORY:-}"
tag="${TAG_NAME:-}"
artifact_dir="${ARTIFACT_DIR:-release-artifacts}"
platform_label="${PLATFORM_LABEL:-unknown platform}"
commit_sha="${GITHUB_SHA:-}"

if [[ -z "$repo" || -z "$tag" || -z "$commit_sha" ]]; then
  echo "错误：需要 GITHUB_REPOSITORY、TAG_NAME 和 GITHUB_SHA" >&2
  exit 2
fi
if [[ -z "${GH_TOKEN:-}" && -n "${GITHUB_TOKEN:-}" ]]; then
  export GH_TOKEN="$GITHUB_TOKEN"
fi
if [[ -z "${GH_TOKEN:-}" ]]; then
  echo "错误：缺少 GH_TOKEN/GITHUB_TOKEN" >&2
  exit 2
fi
if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$ ]]; then
  echo "错误：tag 格式无效：$tag" >&2
  exit 2
fi

shopt -s nullglob
artifacts=("$artifact_dir"/*)
if [[ ${#artifacts[@]} -eq 0 ]]; then
  echo "错误：$artifact_dir 中没有可发布的构建产物" >&2
  exit 1
fi

printf '准备发布 %s 的 %s 产物：\n' "$tag" "$platform_label"
printf '  %s\n' "${artifacts[@]}"

resolve_tag_commit() {
  local ref_json object_sha object_type tag_json
  if ! ref_json="$(gh api "repos/$repo/git/ref/tags/$tag" 2>/dev/null)"; then
    return 1
  fi
  object_sha="$(jq -r '.object.sha // empty' <<<"$ref_json")"
  object_type="$(jq -r '.object.type // empty' <<<"$ref_json")"
  if [[ -z "$object_sha" || -z "$object_type" ]]; then
    return 1
  fi
  if [[ "$object_type" == "tag" ]]; then
    if ! tag_json="$(gh api "repos/$repo/git/tags/$object_sha" 2>/dev/null)"; then
      return 1
    fi
    jq -r '.object.sha // empty' <<<"$tag_json"
  else
    printf '%s\n' "$object_sha"
  fi
}

existing_sha="$(resolve_tag_commit || true)"
if [[ -n "$existing_sha" ]]; then
  if [[ "$existing_sha" != "$commit_sha" ]]; then
    echo "错误：tag ${tag} 已存在，但指向 ${existing_sha}，不是当前提交 ${commit_sha}。不会覆盖已有 tag。" >&2
    exit 1
  fi
  echo "tag $tag 已存在且指向当前提交"
else
  create_error="$(mktemp)"
  if gh api "repos/$repo/git/refs" \
    -f ref="refs/tags/$tag" \
    -f sha="$commit_sha" >/dev/null 2>"$create_error"; then
    echo "已创建 tag $tag -> $commit_sha"
  else
    # 三个平台 workflow 并发运行时，另一个平台可能已经创建了同一个 tag。
    existing_sha="$(resolve_tag_commit || true)"
    if [[ "$existing_sha" != "$commit_sha" ]]; then
      echo "创建 tag 失败：" >&2
      cat "$create_error" >&2
      rm -f "$create_error"
      exit 1
    fi
    echo "tag $tag 已由并发任务创建"
  fi
  rm -f "$create_error"
fi

notes_file="$(mktemp)"
cat >"$notes_file" <<EOF2
HnStockView $tag 自动构建发布。

- 源代码提交：$commit_sha
- 本文件由 $platform_label 构建流水线上传
- macOS 产物未做 Apple notarize；首次打开如被 Gatekeeper 拦截，请右键选择“打开”
- Windows 产物未做代码签名；SmartScreen 可能提示未知发布者
EOF2

if ! gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
  create_release_error="$(mktemp)"
  prerelease_args=()
  if [[ "$tag" == *-* ]]; then
    prerelease_args+=(--prerelease)
  fi
  # macOS 自带 bash 3.2 在 set -u 下展开空数组会报 unbound variable；
  # 这里用占位展开兼容 GitHub runner 和本地脚本测试。
  if ! gh release create "$tag" \
    --repo "$repo" \
    --title "HnStockView $tag" \
    --notes-file "$notes_file" \
    ${prerelease_args[@]+"${prerelease_args[@]}"} >/dev/null 2>"$create_release_error"; then
    # 并发平台构建时，另一个任务可能已经创建 release。
    if ! gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
      echo "创建 Release 失败：" >&2
      cat "$create_release_error" >&2
      rm -f "$create_release_error" "$notes_file"
      exit 1
    fi
  fi
  rm -f "$create_release_error"
  echo "已创建 Release $tag"
else
  echo "Release $tag 已存在"
fi
rm -f "$notes_file"

gh release upload "$tag" "${artifacts[@]}" --repo "$repo" --clobber
release_url="$(gh release view "$tag" --repo "$repo" --json url --jq '.url')"
echo "已上传 ${#artifacts[@]} 个产物到 $release_url"

if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo "## $platform_label build published"
    echo
    echo "- Tag: \`$tag\`"
    echo "- Release: $release_url"
    echo "- Files:"
    for artifact in "${artifacts[@]}"; do
      printf '  - `%s`\n' "$(basename "$artifact")"
    done
  } >>"$GITHUB_STEP_SUMMARY"
fi
