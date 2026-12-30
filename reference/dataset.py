"""載入 data/sources/ 的來源檔，供參考實作與評測使用。只依賴標準函式庫。

主資料：教育部官方下載檔 data/sources/moe-official/kautian.ods。
"""
from __future__ import annotations

import csv
import os
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field

import tl
from ods import read_ods

csv.field_size_limit(10**9)

# 詞目類型 → 排序值（數字越小越優先）
TYPE_RANK = {"主詞目": 0, "臺華共同詞": 1, "單字不成詞者": 2, "近反義詞不單列詞目者": 3, "附錄": 4}

_PUNCT = re.compile(r"[，。、；：！？,.;:!?\s]+")
_MARK = re.compile(r"【[^】]*】")        # 漢字欄的註記，如「一【替】」表示替代字


def strip_punct(s: str) -> str:
    return _PUNCT.sub("", s)


def han_key(han: str) -> str:
    """比對用的詞目字串：去掉註記與標點。"""
    return strip_punct(_MARK.sub("", han))


@dataclass
class Reading:
    raw: str                      # 原始拼音（單一讀法，已去掉【文】【白】等註記）
    syls: list[tl.Syllable]
    kind: str = "main"            # main | alt（又唸作）| colloquial（俗唸作）| contracted（合音唸作）
    register: str = ""            # 羅馬字欄的註記：文、白、俗、替…；沒有則為空


def split_readings(field: str) -> list[tuple[str, str]]:
    """把羅馬字欄拆成（讀法, 註記）。欄內以 / 或 、 並列多個讀法。
    【文】【白】【俗】註記寫在整格最前面，涵蓋同一格的全部讀法：【白】hué/hé 兩個都是白讀。"""
    out, reg = [], ""
    for alt in re.split(r"[/、]", field):
        m = re.match(r"\s*((?:【[^】]*】)*)\s*(.*)$", alt, flags=re.S)
        if m.group(1):
            reg = "".join(re.findall(r"【([^】]*)】", m.group(1)))
        text = m.group(2).strip()
        text = re.sub(r"[(（][\u3400-\U0003ffff]+[)）]\s*$", "", text).strip()   # 讀法後面的漢字說明，如 Báng-kah(艋舺)
        if text:
            out.append((text, reg))
    return out


@dataclass
class Entry:
    id: str                       # 官方檔的「詞目id」
    type: str                     # 詞目類型
    han: str                      # 漢字，已去掉【替】註記
    substitute: bool = False      # 是否標為替代字
    readings: list[Reading] = field(default_factory=list)
    freq: int = 0                 # 詞目在例句中出現的次數（常用度的替代指標）

    @property
    def rank(self) -> int:
        return TYPE_RANK.get(self.type, 5)


_cache: dict[str, dict] = {}


def load_sheets(src: str) -> dict[str, list[dict[str, str]]]:
    path = os.path.join(src, "moe-official", "kautian.ods")
    if path not in _cache:
        _cache[path] = read_ods(path)
    return _cache[path]


def load_moe(src: str) -> dict[str, Entry]:
    """回傳 詞目id → Entry。"""
    sh = load_sheets(src)
    entries: dict[str, Entry] = {}
    for r in sh["詞目"]:
        e = Entry(r["詞目id"], r["詞目類型"], _MARK.sub("", r["漢字"]), "【替】" in r["漢字"])
        for alt, reg in split_readings(r["羅馬字"]):
            syls = tl.parse_word(alt, accept_poj=False)
            if syls:
                e.readings.append(Reading(alt, syls, "main", reg))
        entries[e.id] = e
    for sheet, kind in (("又唸作", "alt"), ("俗唸作", "colloquial"), ("合音唸作", "contracted")):
        for r in sh[sheet]:
            e = entries.get(r["詞目id"])
            if not e:
                continue
            for alt, reg in split_readings(r["羅馬字"]):
                syls = tl.parse_word(alt, accept_poj=False)
                if syls:
                    e.readings.append(Reading(alt, syls, kind, reg))
    # 常用度：詞目字串在全部例句中出現的次數
    grams: Counter[str] = Counter()
    for r in sh["例句"]:
        s = strip_punct(r["漢字"])
        for i in range(len(s)):
            for n in range(1, 7):
                if i + n <= len(s):
                    grams[s[i:i + n]] += 1
    for e in entries.values():
        e.freq = grams.get(strip_punct(e.han), 0)
    return entries


def load_variants_official(src: str) -> dict[str, list[str]]:
    """教育部異用字表：詞目id → 異用字寫法清單。"""
    out: dict[str, list[str]] = defaultdict(list)
    for r in load_sheets(src)["異用字"]:
        out[r["詞目id"]].append(r["異用字"])
    return out


def mandarin_corpus(src: str) -> list[str]:
    """辭典裡的華語文字：例句的華語翻譯與義項解說。用來測試華語誤報。"""
    sh = load_sheets(src)
    return [r["華語"] for r in sh["例句"] if r["華語"]] + [r["解說"] for r in sh["義項"] if r["解說"]]


def taigi_examples(src: str) -> list[str]:
    return [r["漢字"] for r in load_sheets(src)["例句"] if r["漢字"]]


def load_hoabun(src: str, entries: dict[str, Entry]) -> tuple[dict[str, list[str]], dict[str, int]]:
    """對應華語（取自 ChhoeTaigi 整理版）。

    ChhoeTaigi 用的是舊版編號，與官方檔的詞目id 不同，所以用「漢字＋主音讀」對回官方詞條。
    同字同音的詞條不只一個時，再比詞目類型，以及舊版標在拼音後面的 (替)(文)(白)。
    回傳（詞目id → 華語詞清單, 統計）。
    """
    index: dict[tuple[str, str], list[tuple[str, str, str]]] = defaultdict(list)
    for e in entries.values():
        for r in e.readings:
            if r.kind == "main":
                mark = "替" if e.substitute else r.register
                index[(han_key(e.han), tl.key_tonal(r.syls))].append((e.id, e.type, mark))
    path = os.path.join(src, "chhoetaigi", "ChhoeTaigiDatabase", "ChhoeTaigi_KauiokpooTaigiSutian.csv")
    out: dict[str, list[str]] = {}
    stat = {"rows": 0, "with_gloss": 0, "mapped": 0}
    with open(path, newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            stat["rows"] += 1
            terms = [t.strip() for t in r["HoaBun"].split("、") if t.strip()]
            if not terms:
                continue
            stat["with_gloss"] += 1
            marked = re.search(r"\((替|文|白|俗)\)", r["KipUnicode"])
            mark = marked.group(1) if marked else ""
            kind = r["KipDictWordProperty"] or "主詞目"
            kip = re.sub(r"\([^)]*\)", "", r["KipUnicode"])
            eid = None
            for alt in kip.split("/"):
                syls = tl.parse_word(alt, accept_poj=False)
                if syls:
                    found = index.get((han_key(r["HanLoTaibunKip"]), tl.key_tonal(syls)))
                    if found:
                        eid = max(found, key=lambda c: 2 * (c[1] == kind) + (c[2] == mark))[0]
                        break
            if eid:
                stat["mapped"] += 1
                out.setdefault(eid, [])
                out[eid] += [t for t in terms if t not in out[eid]]
    return out, stat


def by_han(entries: dict[str, Entry]) -> dict[str, list[Entry]]:
    idx: dict[str, list[Entry]] = defaultdict(list)
    for e in entries.values():
        idx[han_key(e.han)].append(e)
    return idx
