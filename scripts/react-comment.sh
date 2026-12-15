#!/usr/bin/env bash
set -euo pipefail

reaction="${1:-}"
if [[ "${GITHUB_EVENT_NAME:-}" != "issue_comment" ]]; then
  exit 0
fi
case "$reaction" in
  eyes|rocket|confused) ;;
  *) echo "不支持的 reaction：$reaction" >&2; exit 2 ;;
esac

if [[ -z "${GH_TOKEN:-}" && -n "${GITHUB_TOKEN:-}" ]]; then
  export GH_TOKEN="$GITHUB_TOKEN"
fi
if [[ -z "${GH_TOKEN:-}" || -z "${GITHUB_REPOSITORY:-}" ]]; then
  exit 0
fi

comment_id="$(jq -r '.comment.id // empty' "$GITHUB_EVENT_PATH")"
if [[ -z "$comment_id" ]]; then
  exit 0
fi

# reaction 只是交互反馈，不能影响真实构建结果。
gh api "repos/$GITHUB_REPOSITORY/issues/comments/$comment_id/reactions" \
  -f content="$reaction" >/dev/null 2>&1 || true
