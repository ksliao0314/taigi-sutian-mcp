#!/usr/bin/env bash
# 依 data/sources/SOURCES.tsv 下載第三方來源檔並核對 SHA-256。
# 來源檔一律原封不動保存；不要手動修改 data/sources/ 底下的檔案。
set -euo pipefail
cd "$(dirname "$0")/.."
LIST=data/sources/SOURCES.tsv
if command -v sha256sum >/dev/null 2>&1; then SHA="sha256sum"; else SHA="shasum -a 256"; fi
fail=0
while IFS=$'\t' read -r sum bytes dest url; do
  case "$sum" in ''|\#*) continue ;; esac
  out="data/sources/$dest"
  mkdir -p "$(dirname "$out")"
  if [ -f "$out" ] && [ "$($SHA "$out" | cut -d' ' -f1)" = "$sum" ]; then
    echo "ok      $dest"
    continue
  fi
  curl -fsSL --retry 3 -o "$out.part" "$url"
  got="$($SHA "$out.part" | cut -d' ' -f1)"
  if [ "$got" != "$sum" ]; then
    echo "MISMATCH $dest (expected $sum, got $got)" >&2
    rm -f "$out.part"
    fail=1
    continue
  fi
  mv "$out.part" "$out"
  echo "fetched $dest"
done < "$LIST"
exit $fail
