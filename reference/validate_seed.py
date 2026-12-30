"""檢查 data/variants/ 的 seed.csv 與 singles.csv：每個目標詞都必須是教育部辭典的詞目，且拼音相符。

用法：python3 reference/validate_seed.py [--emit-ids]
  --emit-ids  額外印出每列對應的教育部詞目編號（供建置流程比對）
失敗時以非零狀態碼結束。
"""
from __future__ import annotations

import csv
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tl  # noqa: E402
from dataset import by_han, load_moe  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TYPES = {"homophone", "semantic", "variant"}


def resolve(row: dict, idx) -> tuple[list[str], list[str]]:
    """回傳（各成分的詞目編號, 錯誤訊息）。"""
    hans, tls = row["target"].split("+"), row["target_tl"].split("+")
    errs: list[str] = []
    ids: list[str] = []
    if len(hans) != len(tls):
        return [], ["target 與 target_tl 的成分數不同"]
    for h, t in zip(hans, tls):
        syls = tl.parse_word(t, accept_poj=False)
        if syls is None:
            errs.append(f"{t}：拼音無法解析")
            continue
        key = tl.key_tonal(syls)
        cands = idx.get(h, [])
        hit = [e for e in cands if any(tl.key_tonal(r.syls) == key for r in e.readings)]
        if not cands:
            errs.append(f"{h}：不是教育部詞目")
        elif not hit:
            errs.append(f"{h} {t}：讀音不符，辭典為 " + " | ".join(r.raw for e in cands for r in e.readings))
        else:
            ids.append(min(hit, key=lambda e: (e.rank, not e.substitute, int(e.id))).id)
    return ids, errs


def check_singles(idx) -> int:
    """單字對照表：同一個字可以有多個目標，但不能重複；回傳有問題的列數。"""
    with open(os.path.join(ROOT, "data", "variants", "singles.csv"), newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    bad = 0
    seen: set[tuple[str, str]] = set()
    for row in rows:
        _, errs = resolve(row, idx)
        if row["type"] not in TYPES:
            errs.append(f"type 不合法：{row['type']}")
        if len(row["char"]) != 1 or len(row["target"]) != 1:
            errs.append("char 與 target 必須各是一個字")
        if row["char"] == row["target"]:
            errs.append("char 與 target 相同")
        if (row["char"], row["target"]) in seen:
            errs.append("重複")
        seen.add((row["char"], row["target"]))
        if errs:
            bad += 1
            print(f"FAIL 單字 {row['char']} → {row['target']}: " + "；".join(errs))
    print(f"單字對照表 {len(rows) - bad} / {len(rows)} 列通過", file=sys.stderr)
    return bad


def main() -> int:
    idx = by_han(load_moe(os.path.join(ROOT, "data", "sources")))
    bad = 0
    seen: set[str] = set()
    with open(os.path.join(ROOT, "data", "variants", "seed.csv"), newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    for row in rows:
        ids, errs = resolve(row, idx)
        if row["type"] not in TYPES:
            errs.append(f"type 不合法：{row['type']}")
        if row["scan_safe"] not in ("0", "1") or row["also_mandarin"] not in ("0", "1"):
            errs.append("scan_safe / also_mandarin 必須是 0 或 1")
        if row["variant"] in seen:
            errs.append("variant 重複")
        seen.add(row["variant"])
        if row["variant"] == row["target"].replace("+", ""):
            errs.append("variant 與 target 相同")
        if errs:
            bad += 1
            print(f"FAIL {row['variant']}: " + "；".join(errs))
        elif "--emit-ids" in sys.argv:
            print(f"{row['variant']}\t{'+'.join(ids)}")
    print(f"{len(rows) - bad} / {len(rows)} 列通過", file=sys.stderr)
    bad += check_singles(idx)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
