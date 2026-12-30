#!/usr/bin/env bash
# 下載教育部官方辭典資料檔的最新版本，取代版本庫裡的快照，並更新 SNAPSHOT.txt。
# 官方網址沒有版本號，檔案會定期重新產生，所以每次下載到的位元組都可能不同。
# 更新後務必重跑：validate_seed.py、make_golden.py、check.py、eval.py，並比對建置報告。
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=data/sources/moe-official
URL=https://sutian.moe.edu.tw/media/senn/ods/kautian.ods
mkdir -p "$DIR"
curl -fsSL --retry 3 -D "$DIR/headers.tmp" -o "$DIR/kautian.ods.part" "$URL"
if ! unzip -tq "$DIR/kautian.ods.part" >/dev/null 2>&1; then
  echo "下載到的檔案不是有效的 ods" >&2
  rm -f "$DIR/kautian.ods.part" "$DIR/headers.tmp"
  exit 1
fi
mv "$DIR/kautian.ods.part" "$DIR/kautian.ods"
if command -v sha256sum >/dev/null 2>&1; then SUM=$(sha256sum "$DIR/kautian.ods" | cut -d' ' -f1); else SUM=$(shasum -a 256 "$DIR/kautian.ods" | cut -d' ' -f1); fi
LM=$(grep -i '^last-modified:' "$DIR/headers.tmp" | tail -1 | cut -d' ' -f2- | tr -d '\r' || true)
rm -f "$DIR/headers.tmp"
cat > "$DIR/SNAPSHOT.txt" <<EOT
file          kautian.ods
url           $URL
downloaded    $(date -u +%Y-%m-%d)
last-modified ${LM:-unknown}
bytes         $(wc -c < "$DIR/kautian.ods" | tr -d ' ')
sha256        $SUM
EOT
cat "$DIR/SNAPSHOT.txt"
