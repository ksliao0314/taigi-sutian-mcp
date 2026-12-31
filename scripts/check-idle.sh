#!/usr/bin/env bash
# 公開專案連續 60 天沒有更動，GitHub 會停掉排程，監控就不跑了，而且不會有任何通知。
# 這裡在那之前提醒：目前這個分支最後一次提交超過 LIMIT_DAYS 天，就印出說明並以 3 結束。
#   ./scripts/check-idle.sh        由 .github/workflows/monitor.yml 每小時執行
set -euo pipefail
limit=${LIMIT_DAYS:-45}
now=${NOW:-$(date +%s)}
last=$(git log -1 --format=%ct)
days=$(((now - last) / 86400))
if [ "$days" -lt "$limit" ]; then
  echo "最後一次提交是 $days 天前，還不用處理。"
  exit 0
fi
cat <<EOF
這個專案已經 $days 天沒有新的提交。公開專案連續 60 天沒有更動，GitHub 會自動停掉排程，
每小時的線上監控與每月的資料更新檢查都會跟著停，停了不會另外通知。

處理方式（擇一）：
- 合併任何一個更新，例如 Dependabot 開的 PR。有新的提交就會重新起算。
- 如果排程已經停了：到 Actions 頁面，分別點左邊的 monitor 與 data-watch，按 Enable workflow。
EOF
exit 3
