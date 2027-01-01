"""拼音轉寫的參考實作：臺羅 ↔ 白話字 ↔ 數字調。規格見 docs/03-romanization.md。

用法：python3 reference/convert.py          # 以 ChhoeTaigi 整理版的對照欄位自我檢驗
"""
from __future__ import annotations

import csv
import os
import re
import sys
import unicodedata

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tl  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_VOWELS = "aeiou"


def tl_to_poj_letters(s: tl.Syllable) -> tuple[str, str, str]:
    """回傳白話字的（聲母, 韻母主體, 尾綴）。尾綴是鼻化符 ⁿ 與其後的韻尾。"""
    ini = {"ts": "ch", "tsh": "chh"}.get(s.initial, s.initial)
    v = s.vowel
    if not s.syllabic:
        v = v.replace("ua", "oa").replace("ue", "oe")
        if v == "oo":
            v = "o\u0358"
        if v == "i" and s.coda in ("ng", "k"):
            v = "e"                               # ing → eng、ik → ek
    if s.nasal:
        return ini, v, "ⁿ" + s.coda                # 鼻化加喉塞尾寫成 ⁿh（輸入時 hⁿ 也接受）
    return ini, v + s.coda, ""


def _poj_mark_index(body: str) -> int:
    """白話字標調位置（body 是韻母主體，含韻尾，不含 ⁿ）。"""
    letters = [(i, ch) for i, ch in enumerate(body) if ch != "\u0358"]
    vow = [(i, ch) for i, ch in letters if ch in _VOWELS]
    if not vow:                                   # 成音節鼻音：標在 m 或 n
        return next(i for i, ch in letters if ch in "mn")
    if len(vow) == 1:
        return vow[0][0]
    chars = "".join(ch for _, ch in vow)
    if len(letters) >= 3 and len(vow) >= 2:       # 韻母三個字母以上：標第二個母音
        if chars in ("iu", "ui"):
            return vow[chars.index("u")][0]
        if len(vow) == 2 and chars[1] in "iu" and chars[0] not in "iu":
            return vow[0][0]                      # ai、au 加韻尾：仍標主要母音
        return vow[1][0]
    if chars in ("iu", "ui"):
        return vow[chars.index("u")][0]
    if "o" in chars and chars in ("oa", "oe"):
        return vow[0][0]
    for i, ch in vow:                             # 含 i 或 u 的雙母音：標另一個
        if ch not in "iu":
            return i
    return vow[0][0]


def to_poj(s: tl.Syllable) -> str:
    ini, body, suffix = tl_to_poj_letters(s)
    mark = tl.MARK_OF_TONE.get(s.tone or 0)
    if mark:
        k = _poj_mark_index(body)
        body = body[:k + 1] + mark + body[k + 1:]
    return unicodedata.normalize("NFC", ini + body + suffix)


def to_numeric(s: tl.Syllable, *, explicit_14: bool = False) -> str:
    """數字調。explicit_14=False 時第 1、4 調不寫數字（常見的輸入式寫法）。"""
    if s.tone in (1, 4) and not explicit_14:
        return s.toneless()
    return s.numbered()


# 數字後面還有數字的（如年份）不算聲調
_TOKEN = re.compile(r"[A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f\u1e00-\u1eff\u0300-\u036fⁿ]+(?:[1-9](?![0-9]))?")
# 用連字號連起來的音節是一個詞；是不是全部大寫，看整個詞
_WORD = re.compile(rf"{_TOKEN.pattern}(?:--?{_TOKEN.pattern})*")


def convert(text: str, to: str) -> str:
    """逐音節轉換，其餘字元（漢字、標點、連字號、空白）原樣保留。無法解析的音節原樣保留。

    to：'tl'（臺羅調符）｜'poj'（白話字調符）｜'tl-numeric'（臺羅數字調）
    """
    def one(m: re.Match, all_caps: bool) -> str:
        raw = m.group(0)
        syl = tl.parse_syllable(raw)
        if syl is None:
            return raw
        out = {"tl": tl.to_unicode, "poj": to_poj, "tl-numeric": to_numeric}[to](syl)
        if all_caps:
            return unicodedata.normalize("NFC", out.upper())       # 全部大寫的維持全部大寫
        if raw[0].isupper():
            out = unicodedata.normalize("NFC", out[0].upper() + out[1:])
        return out

    def word(m: re.Match) -> str:
        raw = m.group(0)
        caps = len(re.findall(r"[A-Za-z]", unicodedata.normalize("NFD", raw))) >= 2 and raw == raw.upper()
        return _TOKEN.sub(lambda s: one(s, caps), raw)
    return _WORD.sub(word, text)


def selftest() -> int:
    path = os.path.join(ROOT, "data", "sources", "chhoetaigi", "ChhoeTaigiDatabase", "ChhoeTaigi_KauiokpooTaigiSutian.csv")
    csv.field_size_limit(10**9)
    n = {"tl→poj": [0, 0], "poj→tl": [0, 0], "tl→數字調": [0, 0], "數字調→tl": [0, 0]}
    shown = 0
    strip = lambda x: unicodedata.normalize("NFC", re.sub(r"\([^)]*\)", "", x)).strip()
    with open(path, newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            kip, poj, kin = strip(r["KipUnicode"]), strip(r["PojUnicode"]), strip(r["KipInput"])
            if not kip:
                continue
            for name, src, to, want in (("tl→poj", kip, "poj", poj), ("poj→tl", poj, "tl", kip),
                                         ("tl→數字調", kip, "tl-numeric", kin), ("數字調→tl", kin, "tl", kip)):
                got = convert(src, to)
                n[name][0] += 1
                ok = got == want
                n[name][1] += ok
                if not ok and shown < 12 and "-v" in sys.argv:
                    shown += 1
                    print(f"  {name}: {src} → {got}　預期 {want}")
    bad = 0
    for name, (total, ok) in n.items():
        print(f"{name}：{ok} / {total}（{ok / total:.2%}）")
        bad += ok / total < 0.999
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(selftest())
