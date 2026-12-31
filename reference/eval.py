"""以黃金測試集評測參考實作，印出命中率。正式實作必須達到 docs/08-testing.md 所列的門檻。

用法：python3 reference/eval.py [-v] [--more | --new]
  --more  改測對照表第 207 到 480 列（沒有門檻，只記錄）
  --new   改測第 481 列起（沒有門檻，只記錄）
"""
from __future__ import annotations

import json
import os
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from dataset import load_moe  # noqa: E402
from match import Likeness, Matcher, query_from_hanzi, query_from_romanization  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERBOSE = "-v" in sys.argv
BANK = "sound_match" + ("_more" if "--more" in sys.argv else "_new" if "--new" in sys.argv else "")


def load(name: str) -> list[dict]:
    with open(os.path.join(ROOT, "tests", "golden", name), encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def rank_of(hits, entry_id: str, han: str) -> int | None:
    for i, h in enumerate(hits):
        if h.entry.id == entry_id or h.entry.han == han:
            return i + 1
    return None


def main() -> None:
    m = Matcher(load_moe(os.path.join(ROOT, "data", "sources")),
                Likeness(os.path.join(ROOT, "data", "variants", "seed.csv")))

    # 1. 華語諧音字
    single = multi = 0
    hit = defaultdict(int)
    seg_top1 = seg_top5 = seg_bound = 0
    for case in load(BANK + ".hanzi.jsonl"):
        q = query_from_hanzi(case["q"], m.char_readings)
        exp = case["expect"]
        if len(exp) == 1:
            single += 1
            hits = m.match(q, mandarin=True, limit=10) if q else []
            r = rank_of(hits, exp[0]["id"], exp[0]["han"])
            for k in (1, 3, 5, 10):
                hit[k] += bool(r and r <= k)
            if VERBOSE and not (r and r <= 5):
                print(f"  [諧音] {case['q']} → 預期 {exp[0]['han']}，名次 {r}；前三：" +
                      "、".join(f"{h.entry.han}({h.distance})" for h in hits[:3]))
        else:
            multi += 1
            seg = m.segment(q, mandarin=True) if q else None
            want = [e["han"] for e in exp]
            got = [[h.entry.han for h in chunk] for chunk in seg] if seg else []
            bound = len(got) == len(want) and all(
                len(c[0].entry.readings[0].syls) == len(e["tl"].replace("--", "-").split("-")) for c, e in zip(seg or [], exp))
            seg_bound += bound
            seg_top1 += bound and all(g[0] == w for g, w in zip(got, want))
            top5 = bound and all(w in g for g, w in zip(got, want))
            seg_top5 += top5
            if VERBOSE and not top5:
                print(f"  [切分] {case['q']} → 預期 {'+'.join(want)}，得到 " + " + ".join("/".join(g[:3]) for g in got))
    print(f"華語諧音字（單一詞，{single} 題）：" + "　".join(f"前{k}名 {hit[k] / single:.1%}" for k in (1, 3, 5, 10)))
    print(f"華語諧音字（多詞切分，{multi} 題）：切點正確 {seg_bound / multi:.1%}　各段首選全對 {seg_top1 / multi:.1%}　"
          f"各段前5名含正解 {seg_top5 / multi:.1%}")

    # 2. 拼音
    tot = defaultdict(int)
    ok = defaultdict(lambda: defaultdict(int))
    for case in load(BANK + ".tl.jsonl"):
        q = query_from_romanization(case["q"])
        hits = m.match(q, mandarin=False, limit=10) if q else []
        r = rank_of(hits, case["expect"]["id"], case["expect"]["han"])
        tot[case["kind"]] += 1
        for k in (1, 5, 10):
            ok[case["kind"]][k] += bool(r and r <= k)
        if VERBOSE and not (r and r <= 10):
            print(f"  [拼音/{case['kind']}] {case['q']} → 預期 {case['expect']['han']}，名次 {r}")
    for kind in ("exact", "toneless", "degraded"):
        print(f"拼音（{kind}，{tot[kind]} 題）：" + "　".join(f"前{k}名 {ok[kind][k] / tot[kind]:.1%}" for k in (1, 5, 10)))


if __name__ == "__main__":
    main()
