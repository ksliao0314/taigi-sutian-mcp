"""「正字檢查」第一層（對照表掃描）的參考實作，並用 tests/golden/check_text.jsonl 驗證。

只實作 docs/05-tools.md 中 taigi_check_text 的「對照表掃描」與字幕檔解析；
異用字、華語對應、語音比對三層，以及華語斷詞由正式實作完成；題庫裡 needs 是 segment 的要斷詞才會過，這裡跳過。
用法：python3 reference/check.py
"""
from __future__ import annotations

import csv
import json
import os
import re
import sys
from dataclasses import dataclass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ORDER = {"low": 0, "medium": 1, "high": 2}


@dataclass
class Row:
    variant: str
    target: str          # 去掉「+」的建議寫法
    scan_safe: bool
    also_mandarin: bool

    @property
    def confidence(self) -> str:
        if not self.scan_safe:
            return "low"
        return "medium" if self.also_mandarin else "high"


def load_rows() -> dict[str, Row]:
    with open(os.path.join(ROOT, "data", "variants", "seed.csv"), newline="", encoding="utf-8") as f:
        return {r["variant"]: Row(r["variant"], r["target"].replace("+", ""), r["scan_safe"] == "1",
                                  r["also_mandarin"] == "1") for r in csv.DictReader(f)}


_TIME = re.compile(r"^\s*\d{1,2}:\d{2}(:\d{2})?[,.]\d{1,3}\s*-->")


def split_lines(text: str, fmt: str) -> list[tuple[int | None, int, str]]:
    """回傳（字幕句序號, 句內第幾行, 文字）。純文字時句序號為 None、行號為全文行號。"""
    if fmt == "auto":
        fmt = "srt" if any(_TIME.match(l) for l in text.splitlines()[:20]) else "plain"
    lines = text.splitlines()
    if fmt == "plain":
        return [(None, i + 1, l) for i, l in enumerate(lines)]
    out: list[tuple[int | None, int, str]] = []
    cue = 0
    n = 0
    in_cue = False
    for i, l in enumerate(lines):
        if _TIME.match(l):
            cue += 1
            n = 0
            in_cue = True
            continue
        if not l.strip():
            in_cue = False
            continue
        nxt = lines[i + 1] if i + 1 < len(lines) else ""
        if l.strip().isdigit() and _TIME.match(nxt):
            continue                         # 序號行
        if in_cue:
            n += 1
            out.append((cue, n, l))
    return out


def scan(text: str, rows: dict[str, Row], *, mode: str = "scan", fmt: str = "auto",
         min_confidence: str | None = None) -> list[dict]:
    floor = ORDER[min_confidence or ("medium" if mode == "scan" else "low")]
    max_len = max(map(len, rows))
    found: dict[tuple[str, str], dict] = {}
    for cue, line_no, line in split_lines(text, fmt):
        i = 0
        while i < len(line):
            hit = None
            for ln in range(min(max_len, len(line) - i), 0, -1):      # 最長優先
                r = rows.get(line[i:i + ln])
                if r:
                    hit = r
                    break
            if hit is None:
                i += 1
                continue
            if ORDER[hit.confidence] >= floor:
                f = found.setdefault((hit.variant, hit.target), {
                    "found": hit.variant, "suggest": hit.target, "confidence": hit.confidence, "occurrences": []})
                f["occurrences"].append({"cue": cue, "line": line_no, "column": i + 1})
            i += len(hit.variant)
    return list(found.values())


def main() -> int:
    rows = load_rows()
    bad = 0
    with open(os.path.join(ROOT, "tests", "golden", "check_text.jsonl"), encoding="utf-8") as f:
        every = [json.loads(l) for l in f if l.strip()]
    cases = [c for c in every if c.get("needs") != "segment"]
    for c in cases:
        got = scan(c["text"], rows, mode=c["mode"], fmt=c.get("format", "auto"))
        errs = []
        if len(got) != len(c["expect"]):
            errs.append(f"回報數 {len(got)} ≠ 預期 {len(c['expect'])}")
        for e in c["expect"]:
            g = next((x for x in got if x["found"] == e["found"]), None)
            if not g:
                errs.append(f"缺 {e['found']}")
                continue
            if g["suggest"] != e["suggest"]:
                errs.append(f"{e['found']} 建議 {g['suggest']} ≠ {e['suggest']}")
            if "confidence" in e and g["confidence"] != e["confidence"]:
                errs.append(f"{e['found']} 信心 {g['confidence']} ≠ {e['confidence']}")
            if "count" in e and len(g["occurrences"]) != e["count"]:
                errs.append(f"{e['found']} 次數 {len(g['occurrences'])} ≠ {e['count']}")
            for k in ("cue", "line"):
                if k in e and g["occurrences"][0][k] != e[k]:
                    errs.append(f"{e['found']} {k} {g['occurrences'][0][k]} ≠ {e[k]}")
        if errs:
            bad += 1
            print(f"FAIL {c['id']}: " + "；".join(errs) + f"　實得 {[(x['found'], x['suggest'], x['confidence']) for x in got]}")
    print(f"{len(cases) - bad} / {len(cases)} 題通過，另有 {len(every) - len(cases)} 題要斷詞，沒有執行", file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
