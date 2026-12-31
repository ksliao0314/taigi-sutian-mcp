#!/usr/bin/env bash
# 排程檢查的結果寫成 GitHub issue：有狀況就開一則並指派給專案擁有者（指派才會收到通知），
# 已經有一則開著就不重複開；恢復正常後自動關閉。
#   OUTCOME=success|failure RUN_URL=… ./scripts/report-issue.sh <標籤> <標題> <說明檔>
set -euo pipefail
label=$1 title=$2 details=$3

number=$(gh api --method GET "repos/$GH_REPO/issues" -f labels="$label" -f state=open --jq '.[0].number // empty')
if [ "$OUTCOME" = success ]; then
  if [ -n "$number" ]; then gh issue close "$number" --comment "再次檢查已經正常，自動關閉。檢查紀錄：$RUN_URL"; fi
  exit 0
fi
if [ -n "$number" ]; then
  echo "已經有一則還開著：$number"
  exit 0
fi
gh label create "$label" --color d93f0b --description '排程檢查自動開的 issue' --force
{
  cat "$details"
  printf '\n檢查紀錄：%s\n處理方式見 docs/10-deploy.md。恢復正常後，這則 issue 會自動關閉。\n' "$RUN_URL"
} | gh issue create --title "$title" --label "$label" --assignee "$GITHUB_REPOSITORY_OWNER" --body-file -
