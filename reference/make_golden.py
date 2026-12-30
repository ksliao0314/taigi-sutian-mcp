"""由 data/variants/seed.csv 產生「以音找字」的黃金測試集（tests/golden/）。

產出兩個檔案，每行一筆 JSON：
  sound_match.hanzi.jsonl  華語諧音字 → 預期詞條（只取 type=homophone 的列）
  sound_match.tl.jsonl     拼音 → 預期詞條；每個目標詞出三種寫法：exact（完整調符）、toneless（去調）、degraded（去調、去鼻化、去喉塞尾）
用法：python3 reference/make_golden.py
"""
from __future__ import annotations

import csv
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tl  # noqa: E402
from dataset import by_han, load_moe  # noqa: E402
from validate_seed import resolve  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main() -> None:
    entries = load_moe(os.path.join(ROOT, "data", "sources"))
    idx = by_han(entries)
    with open(os.path.join(ROOT, "data", "variants", "seed.csv"), newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    out_dir = os.path.join(ROOT, "tests", "golden")
    seen_tl: set[str] = set()
    with open(os.path.join(out_dir, "sound_match.hanzi.jsonl"), "w", encoding="utf-8") as fh, \
         open(os.path.join(out_dir, "sound_match.tl.jsonl"), "w", encoding="utf-8") as ft:
        for row in rows:
            ids, errs = resolve(row, idx)
            assert not errs, (row, errs)
            hans, tls = row["target"].split("+"), row["target_tl"].split("+")
            expect = [{"id": i, "han": h, "tl": t} for i, h, t in zip(ids, hans, tls)]
            if row["type"] == "homophone":
                fh.write(json.dumps({"q": row["variant"], "expect": expect}, ensure_ascii=False) + "\n")
            for e in expect:
                if e["id"] in seen_tl or " " in e["tl"]:
                    continue
                seen_tl.add(e["id"])
                syls = tl.parse_word(e["tl"], accept_poj=False)
                toneless = tl.key_toneless(syls)
                degraded = "-".join(re.sub(r"h$", "", s.toneless().replace("nn", "")) or s.toneless() for s in syls)
                for kind, q in (("exact", e["tl"]), ("toneless", toneless), ("degraded", degraded)):
                    ft.write(json.dumps({"q": q, "kind": kind, "expect": e}, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
