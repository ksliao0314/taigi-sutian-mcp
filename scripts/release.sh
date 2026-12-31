#!/usr/bin/env bash
# 新版上線後發布 GitHub Release（.github/workflows/release.yml）。版本在 package.json，說明在 CHANGELOG.md。
# 已經發布過就不做事；線上還不是這一版就等，最多等 WAIT_MINUTES 分鐘。
#   GH_REPO=擁有者/專案 GITHUB_SHA=提交 ./scripts/release.sh
set -euo pipefail

version=$(jq -r .version package.json)
# 查詢失敗時在這裡就停下來，不當成還沒發布
published=$(gh api "repos/$GH_REPO/releases?per_page=100" --jq '.[].tag_name')
if grep -qxF "v$version" <<< "$published"; then
  echo "$version 已經發布過"
  exit 0
fi

notes=$(awk -v version="$version" '/^## /{found = ($2 == version); next} found' CHANGELOG.md)
if [ -z "${notes//[[:space:]]/}" ]; then
  echo "CHANGELOG.md 沒有 $version 的說明" >&2
  exit 1
fi

origin=$(sed -n 's/.*"PUBLIC_ORIGIN": "\([^"]*\)".*/\1/p' wrangler.jsonc)
for ((minute = 0; ; minute++)); do
  live=$(curl -fsS --max-time 15 "$origin/healthz" | jq -r .version) || live=沒有回應
  if [ "$live" = "$version" ]; then break; fi
  if ((minute >= ${WAIT_MINUTES:-50})); then
    echo "等不到 $version 上線（線上：$live），所以沒有發布。部署後到 Actions 頁面重跑這個工作" >&2
    exit 1
  fi
  echo "線上：$live。等 $version 部署……"
  sleep 60
done

gh release create "v$version" --target "$GITHUB_SHA" --title "$version" --notes "$notes"
