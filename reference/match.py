"""「以音找字」的參考實作：規格 docs/04-matching.md 的可執行版本。

輸入兩種：
  1. 鬆散拼音（臺羅或白話字，聲調可有可無）
  2. 華語諧音字（例如「母湯」），先轉成華語拼音，再換成近似的臺羅音節

輸出：依語音距離排序的辭典詞條，以及把整串音節切成數個詞的最佳切法。
華語拼音轉換使用 pypinyin（正式實作改為建置期產生的對照表，見規格）。
"""
from __future__ import annotations

import csv
import math
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field, replace
from functools import lru_cache

import tl
from dataset import Entry

# ───────────────────────── 音節距離 ─────────────────────────

def _sym(pairs: dict[tuple[str, str], float]) -> dict[tuple[str, str], float]:
    out = dict(pairs)
    for (a, b), c in pairs.items():
        out[(b, a)] = c
    return out


INI_COST = _sym({
    ("p", "ph"): 0.30, ("t", "th"): 0.30, ("k", "kh"): 0.30, ("ts", "tsh"): 0.30,
    ("p", "b"): 0.40, ("k", "g"): 0.40, ("ph", "b"): 0.60, ("kh", "g"): 0.60,
    ("b", "m"): 0.25, ("l", "n"): 0.25, ("g", "ng"): 0.25,
    ("j", "l"): 0.25, ("j", "g"): 0.50, ("j", "ts"): 0.60, ("j", "s"): 0.70, ("j", ""): 0.60,
    ("ts", "s"): 0.50, ("tsh", "s"): 0.50,
    ("l", "t"): 0.60, ("h", ""): 0.50, ("g", ""): 0.50, ("ng", ""): 0.50, ("b", ""): 0.60,
    ("h", "kh"): 0.60, ("h", "k"): 0.80, ("h", "p"): 0.70, ("h", "ph"): 0.70,
    ("ts", "k"): 0.70, ("tsh", "kh"): 0.70, ("s", "h"): 0.70,
})
# 華語諧音模式：華語沒有濁音 b/g、沒有 ng 聲母，放寬這幾組
INI_COST_MANDARIN = {**INI_COST, **_sym({
    ("b", "m"): 0.15, ("g", ""): 0.20, ("ng", ""): 0.20, ("b", ""): 0.35, ("j", "l"): 0.20, ("j", ""): 0.40,
})}

VOW_COST = _sym({
    ("o", "oo"): 0.15, ("u", "oo"): 0.30, ("o", "u"): 0.45, ("e", "ue"): 0.35, ("ue", "ui"): 0.35,
    ("e", "i"): 0.45, ("a", "ia"): 0.45, ("a", "ua"): 0.45, ("ai", "e"): 0.50, ("au", "o"): 0.50,
    ("au", "oo"): 0.45, ("io", "iu"): 0.40, ("io", "iau"): 0.45, ("io", "o"): 0.45, ("iu", "u"): 0.45,
    ("ui", "u"): 0.45, ("ui", "i"): 0.50, ("ua", "o"): 0.50, ("i", "u"): 0.50, ("ia", "e"): 0.45,
    ("ua", "ue"): 0.50, ("uai", "ue"): 0.50, ("uai", "ai"): 0.40, ("iau", "au"): 0.40, ("ia", "i"): 0.50,
    ("ua", "u"): 0.50, ("ue", "u"): 0.50, ("io", "oo"): 0.50, ("ai", "a"): 0.50, ("au", "a"): 0.50,
    ("e", "a"): 0.70, ("o", "a"): 0.70, ("oo", "a"): 0.70,
})
STOPS = ("p", "t", "k", "h")
NASALS = ("m", "n", "ng")


@dataclass(frozen=True)
class Q:
    """查詢端的一個音節讀法。tone 為 None 表示未指定。penalty 是備選讀法的微小加價。"""
    initial: str
    vowel: str
    nasal: bool
    coda: str
    tone: int | None = None
    penalty: float = 0.0
    # 照華語唸這個字的讀法才有，每個字只放在第一個讀法：（哪個字, 華語的聲調）。不影響距離
    heard: tuple[str, int] | None = field(default=None, compare=False)


def _vowel_cost(a: str, b: str) -> float:
    if a == b:
        return 0.0
    c = VOW_COST.get((a, b))
    if c is not None:
        return c
    return 0.6 if set(a) & set(b) else 1.0


def _coda_cost(q: str, t: str, mandarin: bool) -> float:
    if q == t:
        return 0.0
    if q in STOPS and t in STOPS:
        return 0.25
    if q in NASALS and t in NASALS:
        return 0.10 if mandarin and {q, t} == {"m", "n"} else 0.25
    if "" in (q, t):
        other = q or t
        if other in STOPS:
            if mandarin:
                return 0.10          # 華語沒有入聲尾，無從表示
            return 0.15 if other == "h" else 0.35
        return 0.60                  # 鼻音尾對零韻尾
    return 0.80                      # 鼻音尾對塞音尾


@lru_cache(maxsize=None)
def syl_dist(q: Q, t: tl.Syllable, mandarin: bool, final: bool) -> float:
    """查詢音節 q 與辭典音節 t 的距離。final：t 是否為詞的最後一個音節（變調判斷用）。"""
    ini_tab = INI_COST_MANDARIN if mandarin else INI_COST
    d_ini = 0.0 if q.initial == t.initial else ini_tab.get((q.initial, t.initial), 1.0)

    if t.syllabic:
        # 成音節鼻音：m、ng
        if q.vowel == t.vowel and q.coda == t.coda:
            d_rime = 0.0
        elif t.vowel == "ng" and q.coda in ("ng", "n"):
            d_rime = 0.30            # thng ≈ 「湯 tang」「疼 teng」
        elif t.vowel == "m" and q.vowel in ("u", "oo", "o") and not q.coda:
            d_rime = 0.30            # m̄ ≈ 「母 mu」
            if q.initial in ("m", "b") and t.initial == "":
                d_ini = 0.0
        else:
            d_rime = 1.2
    elif q.vowel in ("m", "ng"):
        d_rime = 1.2
    else:
        d_v = _vowel_cost(q.vowel, t.vowel)
        if t.nasal and not q.nasal and q.coda in NASALS and not t.coda:
            d_rime = d_v + 0.25      # 鼻化韻被寫成鼻音尾（ann ↔ an）
        elif q.nasal and not t.nasal and t.coda in NASALS and not q.coda:
            d_rime = d_v + 0.25
        else:
            d_nas = 0.0 if q.nasal == t.nasal else (0.10 if mandarin else 0.15)
            d_rime = d_v + d_nas + _coda_cost(q.coda, t.coda, mandarin)

    d_tone = 0.0
    if not mandarin and q.tone is not None and t.tone is not None and q.tone != t.tone:
        d_tone = 0.05 if (not final and q.tone in tl.sandhi_of(t)) else 0.12
    return d_ini + d_rime + d_tone + q.penalty


# ───────────────────────── 查詢的前處理 ─────────────────────────

_HAS_TONE = re.compile(r"[1-9\u0300\u0301\u0302\u0304\u030b\u030c\u030d]")


def query_from_romanization(text: str) -> list[list[Q]] | None:
    """鬆散拼音 → 每個音節一組讀法（這裡每組只有一個）。完全沒標調時視為聲調未指定。"""
    import unicodedata
    syls = tl.parse_word(text)
    if syls is None:
        return None
    has_tone = bool(_HAS_TONE.search(unicodedata.normalize("NFD", text)))
    return [[Q(s.initial, s.vowel, s.nasal, s.coda, s.tone if has_tone else None)] for s in syls]


_PY_INITIALS = ["zh", "ch", "sh", "b", "p", "m", "f", "d", "t", "n", "l", "g", "k", "h", "j", "q", "x", "r", "z", "c", "s"]
_PY_INI_TL = {"b": "p", "p": "ph", "m": "m", "f": "h", "d": "t", "t": "th", "n": "n", "l": "l", "g": "k", "k": "kh",
              "h": "h", "j": "ts", "q": "tsh", "x": "s", "zh": "ts", "ch": "tsh", "sh": "s", "r": "j", "z": "ts",
              "c": "tsh", "s": "s", "": ""}
# 華語韻母 → （臺羅母音, 韻尾）
_PY_FINAL_TL = {
    "a": ("a", ""), "o": ("o", ""), "e": ("o", ""), "ai": ("ai", ""), "ei": ("e", ""), "ao": ("au", ""), "ou": ("oo", ""),
    "an": ("a", "n"), "en": ("u", "n"), "ang": ("a", "ng"), "eng": ("i", "ng"), "ong": ("o", "ng"), "er": ("e", ""),
    "i": ("i", ""), "u": ("u", ""), "v": ("u", ""),
    "ia": ("ia", ""), "ie": ("e", ""), "iao": ("iau", ""), "iu": ("iu", ""), "ian": ("ia", "n"), "in": ("i", "n"),
    "iang": ("ia", "ng"), "ing": ("i", "ng"), "iong": ("io", "ng"),
    "ua": ("ua", ""), "uo": ("o", ""), "uai": ("uai", ""), "ui": ("ui", ""), "uan": ("ua", "n"), "un": ("u", "n"),
    "uang": ("o", "ng"), "ueng": ("o", "ng"),
    "ve": ("ue", ""), "van": ("ua", "n"), "vn": ("u", "n"),
}
# f- 聲母在台語多對應 h + 合口：發 fa ↔ huat、分 fen ↔ hun、風 feng ↔ hong
_PY_F = {"a": ("ua", ""), "an": ("ua", "n"), "ang": ("o", "ng"), "ei": ("ui", ""), "en": ("u", "n"),
         "eng": ("o", "ng"), "o": ("oo", ""), "ou": ("oo", ""), "u": ("u", "")}
_PY_YW = {"yi": "i", "ya": "ia", "ye": "ie", "yao": "iao", "you": "iu", "yan": "ian", "yin": "in", "yang": "iang",
          "ying": "ing", "yong": "iong", "yu": "v", "yue": "ve", "yuan": "van", "yun": "vn", "yo": "o",
          "wu": "u", "wa": "ua", "wo": "uo", "wai": "uai", "wei": "ui", "wan": "uan", "wen": "un", "wang": "uang",
          "weng": "ueng"}


def pinyin_to_q(py: str) -> list[Q]:
    """一個華語拼音音節（無調）→ 近似的臺羅讀法（主要讀法在前，備選讀法帶 penalty）。"""
    py = py.lower().replace("ü", "v")
    glide = ""
    if py in _PY_YW:
        glide, ini, fin = py[0], "", _PY_YW[py]
    else:
        ini = next((i for i in _PY_INITIALS if py.startswith(i)), "")
        fin = py[len(ini):]
        if ini in ("j", "q", "x") and fin.startswith("u"):
            fin = "v" + fin[1:]
        fin = {"iou": "iu", "uei": "ui", "uen": "un"}.get(fin, fin)
    if fin not in _PY_FINAL_TL:
        return []
    vowel, coda = _PY_F.get(fin, _PY_FINAL_TL[fin]) if ini == "f" else _PY_FINAL_TL[fin]
    out = [Q(_PY_INI_TL[ini], vowel, False, coda)]
    alt = 0.05
    if fin == "eng" and ini in ("b", "p", "m"):  # 唇音後的 eng 聽起來近 ong：碰 peng ↔ phòng
        out.append(Q(_PY_INI_TL[ini], "o", False, "ng", None, alt))
    if fin in ("eng", "en") and ini != "f":      # 最像成音節的 ng：崩 beng ↔ pn̄g、悶 men ↔ mn̂g、等 deng ↔ tńg
        out.append(Q(_PY_INI_TL[ini], "ng", False, "", None, alt))
    if glide == "w":            # 我 wo ↔ guá、未 wei ↔ buē、萬 wan ↔ bān
        out.append(Q("g", vowel, False, coda, None, alt))
        out.append(Q("b", vowel[1:] if len(vowel) > 1 and vowel[0] == "u" else vowel, False, coda, None, alt))
        out.append(Q("b", vowel, False, coda, None, alt))
    if glide == "y":            # 月 yue ↔ gue̍h、銀 yin ↔ gîn
        out.append(Q("g", vowel, False, coda, None, alt))
    if ini in ("j", "q", "x"):  # 華語顎化音在台語常是舌根音：金 jin ↔ kim、氣 qi ↔ khì
        out.append(Q({"j": "k", "q": "kh", "x": "h"}[ini], vowel, False, coda, None, alt))
    if fin == "e" and not glide:  # 華語 e（ㄜ）也常被拿來記台語的 e
        out.append(Q(_PY_INI_TL[ini], "e", False, coda, None, alt))
    return out


def query_from_hanzi(text: str, char_readings: dict[str, list[tl.Syllable]] | None = None) -> list[list[Q]] | None:
    """漢字 → 每個字一組近似讀法。

    每個字的讀法有兩個來源，取距離最小者：
      1. 華語讀音換成的近似臺羅（多音字取前兩個讀音）——諧音借字，如「母湯」
      2. 這個字本身在辭典裡的台語讀音（char_readings）——混寫時有些字本來就是正字，如「逗陣」的「陣」
    """
    from pypinyin import Style, pinyin
    out: list[list[Q]] = []
    for ch in text:
        if not ("\u4e00" <= ch <= "\u9fff" or "\u3400" <= ch <= "\u4dbf" or ord(ch) > 0x1FFFF):
            continue
        readings = pinyin(ch, style=Style.NORMAL, heteronym=True, errors="ignore")
        qs: list[Q] = []
        for i, py in enumerate((readings[0] if readings else [])[:2]):
            for q in pinyin_to_q(py):
                qs.append(Q(q.initial, q.vowel, q.nasal, q.coda, None, q.penalty + 0.05 * i))
        for s in (char_readings or {}).get(ch, []):
            qs.append(Q(s.initial, s.vowel, s.nasal, s.coda, None, 0.0))
        if not qs:
            return None
        qs = list(dict.fromkeys(qs))
        if readings:                # 有華語讀音時，第一個讀法就是照華語唸的
            qs[0] = replace(qs[0], heard=(ch, _mandarin_tone(ch)))
        out.append(qs)
    return out or None


def _mandarin_tone(ch: str) -> int:
    """第一個華語讀音的聲調；輕聲是 0。"""
    from pypinyin import Style, pinyin
    last = pinyin(ch, style=Style.TONE3, heteronym=True)[0][0][-1]
    return int(last) if last.isdigit() else 0


# ───────────────────────── 借音的規律 ─────────────────────────
# 借音字挑哪個字，除了聲音接近，還有三個規律。只影響候選的順序，不算進聲音的距離。
# 切分時不用：切得越碎，單字越容易剛好合乎規律。

USUAL_SOUND = 0.0175    # 對照表裡常見的聲母、韻母對應：對數機率乘上這個數
SAME_TONE = 0.023       # 華語的聲調和變調後的台語聲調聽起來相同
SAME_CHAR = 0.035       # 同一個位置就是同一個字
OTHER_LENGTH = 0.07     # 字數和音節數不同時沒有位置可以比，一律扣這麼多

_SANDHI = {1: 7, 2: 1, 3: 2, 4: 8, 5: 7, 7: 3, 8: 4}      # 本調 → 後面還有字時的調
# 台語的調 → 調值最接近的華語聲調：高平、降、低、低、升、中、高（短）
_HEARD_AS = {1: (1,), 2: (4,), 3: (3,), 4: (3,), 5: (2,), 7: (3,), 8: (1, 4)}


def _rime(t: tl.Syllable) -> str:
    return t.vowel + ("nn" if t.nasal else "") + t.coda


class Likeness:
    """華語的聲母、韻母實際對到台語的哪些聲母、韻母，用俗寫對照表統計。每個字只看第一個華語讀音。"""

    def __init__(self, seed_csv: str):
        self.initials: dict[str, Counter[str]] = defaultdict(Counter)
        self.rimes: dict[str, Counter[str]] = defaultdict(Counter)
        with open(seed_csv, newline="", encoding="utf-8-sig") as f:
            for row in csv.DictReader(f):
                spoken = [s for part in row["target_tl"].split("+") for s in tl.parse_word(part, accept_poj=False)]
                # 借義的不是借音；字數和音節數不同的對不起來
                if row["type"] == "semantic" or len(spoken) != len(row["variant"]):
                    continue
                for ch, t in zip(row["variant"], spoken):
                    qs = query_from_hanzi(ch)
                    if qs:
                        q = qs[0][0]
                        self.initials[q.initial][t.initial] += 1
                        self.rimes[q.vowel + q.coda][_rime(t)] += 1

    @staticmethod
    def _chance(counts: dict[str, Counter[str]], a: str, b: str) -> float:
        """對數機率；沒看過的給很低、但不是零的機率。"""
        row = counts.get(a, Counter())
        return math.log((row[b] + 0.1) / (sum(row.values()) + 2))

    @lru_cache(maxsize=None)
    def _sound(self, initial: str, rime: str, tone: int, t: tl.Syllable, final: bool) -> float:
        spoken = t.tone if final else _SANDHI.get(t.tone, t.tone)
        usual = self._chance(self.initials, initial, t.initial) + self._chance(self.rimes, rime, _rime(t))
        return USUAL_SOUND * usual + (SAME_TONE if tone in _HEARD_AS.get(spoken, ()) else 0.0)

    def adjust(self, query: list[list[Q]], han: str, syls: list[tl.Syllable]) -> float:
        """加進排序分數的量，越小越前面。拼音查詢是 0。"""
        n = len(query)
        if not any(qs[0].heard for qs in query):
            return 0.0
        if len(syls) != n:
            return OTHER_LENGTH
        same = han if len(han) == n else None
        total = 0.0
        for i, (qs, t) in enumerate(zip(query, syls)):
            q = qs[0]
            if q.heard:
                char, tone = q.heard
                total += self._sound(q.initial, q.vowel + q.coda, tone, t, i == n - 1)
                total += SAME_CHAR if same and same[i] == char else 0.0
        return -total / n


# ───────────────────────── 比對 ─────────────────────────

@dataclass
class Hit:
    entry: Entry
    reading: str
    distance: float      # 每音節平均距離（未含常用度加分）
    score: float         # 排序用：distance − 常用度加分 − 借音的規律


def _pos_dist(qs: list[Q], t: tl.Syllable, mandarin: bool, final: bool) -> float:
    return min(syl_dist(q, t, mandarin, final) for q in qs)


def _align(query: list[list[Q]], target: list[tl.Syllable], mandarin: bool, gap: float = 1.0) -> float:
    """音節數不同時的對齊距離（編輯距離），回傳每音節平均距離。"""
    n, m = len(query), len(target)
    prev = [j * gap for j in range(m + 1)]
    for i in range(1, n + 1):
        cur = [i * gap] + [0.0] * m
        for j in range(1, m + 1):
            sub = prev[j - 1] + _pos_dist(query[i - 1], target[j - 1], mandarin, j == m)
            cur[j] = min(sub, prev[j] + gap, cur[j - 1] + gap)
        prev = cur
    return prev[m] / max(n, m)


class Matcher:
    def __init__(self, entries: dict[str, Entry], likeness: Likeness | None = None, *, freq_k: float = 0.04,
                 freq_cap: float = 0.30):
        self.likeness = likeness
        self.freq_k, self.freq_cap = freq_k, freq_cap
        self.by_len: dict[int, list[tuple[Entry, str, list[tl.Syllable]]]] = {}
        self.char_readings: dict[str, list[tl.Syllable]] = {}   # 單字詞目 → 該字的全部台語讀音
        for e in entries.values():
            for r in e.readings:
                self.by_len.setdefault(len(r.syls), []).append((e, r.raw, r.syls))
                if len(e.han) == 1 and len(r.syls) == 1:
                    self.char_readings.setdefault(e.han, []).append(r.syls[0])

    def match(self, query: list[list[Q]], *, mandarin: bool, limit: int = 10, max_distance: float = 0.6,
              allow_len_diff: bool = True, use_likeness: bool = True) -> list[Hit]:
        """整串音節當成一個詞去比對。"""
        likeness = self.likeness if use_likeness else None
        n = len(query)
        best: dict[str, Hit] = {}
        lens = [n] + ([n - 1, n + 1] if allow_len_diff and n >= 2 else [])
        for ln in lens:
            for e, raw, syls in self.by_len.get(ln, []):
                if ln == n:
                    d = sum(_pos_dist(query[i], syls[i], mandarin, i == n - 1) for i in range(n)) / n
                else:
                    d = _align(query, syls, mandarin)
                if d > max_distance:
                    continue
                score = d - min(self.freq_cap, self.freq_k * math.log2(1 + e.freq)) + 0.01 * e.rank
                if likeness:
                    score += likeness.adjust(query, e.han, syls)
                h = best.get(e.id)
                if h is None or score < h.score:
                    best[e.id] = Hit(e, raw, round(d, 4), round(score, 4))
        return sorted(best.values(), key=lambda h: (h.score, int(h.entry.id)))[:limit]

    def segment(self, query: list[list[Q]], *, mandarin: bool, max_chunk: int = 4, chunk_penalty: float = 0.20,
                max_distance: float = 0.6, per_chunk: int = 5) -> list[list[Hit]] | None:
        """把整串音節切成數個詞，使總距離最小。

        回傳各段的候選詞條（每段最多 per_chunk 筆，依分數排序）；切不出來回 None。
        單音節的段落同音字很多，所以每段都回多筆候選，由呼叫端依語意挑選。
        """
        n = len(query)
        INF = float("inf")
        cost = [INF] * (n + 1)
        back: list[tuple[int, list[Hit]] | None] = [None] * (n + 1)
        cost[0] = 0.0
        for i in range(n):
            if cost[i] == INF:
                continue
            for ln in range(1, min(max_chunk, n - i) + 1):
                hits = self.match(query[i:i + ln], mandarin=mandarin, limit=per_chunk, max_distance=max_distance,
                                  allow_len_diff=False, use_likeness=False)
                if not hits:
                    continue
                c = cost[i] + hits[0].score * ln + chunk_penalty
                if c < cost[i + ln]:
                    cost[i + ln] = c
                    back[i + ln] = (i, hits)
        if cost[n] == INF:
            return None
        out: list[list[Hit]] = []
        k = n
        while k > 0:
            prev = back[k]
            assert prev is not None
            out.append(prev[1])
            k = prev[0]
        return out[::-1]
