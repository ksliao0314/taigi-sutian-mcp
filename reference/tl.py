"""臺羅（Tâi-lô）與白話字（POJ）處理的參考實作。

這是規格 docs/03-romanization.md 的可執行版本，僅供對照與測試基準，不是正式產品程式碼。
正式實作（TypeScript）的行為必須與本檔一致；不一致時以規格文件為準並回頭修正本檔。

只依賴 Python 標準函式庫。
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

# 聲調附加符號（NFD 分解後的 combining mark）→ 調號
TONE_MARKS = {
    "\u0301": 2,  # á
    "\u0300": 3,  # à
    "\u0302": 5,  # â
    "\u030c": 6,  # ǎ
    "\u0304": 7,  # ā
    "\u030d": 8,  # a̍
    "\u030b": 9,  # a̋
}
MARK_OF_TONE = {v: k for k, v in TONE_MARKS.items()}

# 聲母，長的在前（比對時先試長的）
INITIALS = ["tsh", "ts", "ph", "th", "kh", "ng", "p", "b", "m", "t", "n", "l", "k", "g", "h", "s", "j"]
STOP_CODAS = ("p", "t", "k", "h")

# 韻母：母音串 +（鼻化 nn）+（韻尾）；或成音節鼻音 m / ng（可帶 h）
# 母音字母含方言用的 r（ir、er）；oo 是一個母音。
_RIME_VOWEL = re.compile(r"^(?P<v>[aeiour]+)(?P<nas>nn)?(?P<coda>ng|m|n|p|t|k|h)?$")
_RIME_SYLLABIC = re.compile(r"^(?P<v>m|ng)(?P<coda>h)?$")


@dataclass(frozen=True)
class Syllable:
    initial: str      # 聲母；零聲母為 ""
    vowel: str        # 母音串；成音節鼻音時為 "m" 或 "ng"
    nasal: bool       # 鼻化（nn）
    coda: str         # 韻尾："" m n ng p t k h
    tone: int | None  # 1–9；無法判斷時為 None
    neutral: bool = False  # 位於輕聲符「--」之後

    @property
    def syllabic(self) -> bool:
        return self.vowel in ("m", "ng")

    def toneless(self) -> str:
        return f"{self.initial}{self.vowel}{'nn' if self.nasal else ''}{self.coda}"

    def numbered(self) -> str:
        """完整數字調形式，1、4 調也寫出（索引鍵用）。"""
        return self.toneless() + (str(self.tone) if self.tone else "")


def poj_to_tl(s: str) -> str:
    """白話字拼寫 → 臺羅拼寫（作用於已去調、小寫的單一音節）。"""
    s = s.replace("\u0358", "o")           # o͘ 的右上點：o͘ → oo（前一個字母是 o）
    s = s.replace("ⁿ", "nn").replace("ou", "oo")
    if s.endswith("hnn"):                  # POJ 的 ahⁿ → 臺羅 annh
        s = s[:-3] + "nnh"
    s = re.sub(r"^chh", "tsh", s)
    s = re.sub(r"^ch", "ts", s)
    s = s.replace("oa", "ua").replace("oe", "ue")
    s = re.sub(r"eng$", "ing", s)
    s = re.sub(r"ek$", "ik", s)
    return s


def split_initial(toneless: str) -> tuple[str, str] | None:
    """把去調音節拆成（聲母, 韻母）；無法解析回 None。"""
    for ini in INITIALS + [""]:
        if not toneless.startswith(ini):
            continue
        rime = toneless[len(ini):]
        if _RIME_VOWEL.match(rime) or _RIME_SYLLABIC.match(rime):
            return ini, rime
    return None


def parse_syllable(raw: str, *, neutral: bool = False, accept_poj: bool = True) -> Syllable | None:
    """解析單一音節。接受調符（Unicode）或數字調；接受臺羅，並可接受白話字。

    回 None 表示不是合法音節。
    """
    s = unicodedata.normalize("NFD", raw.strip().lower())
    tone: int | None = None
    m = re.search(r"([1-9])$", s)
    if m:
        tone = int(m.group(1))
        s = s[:-1]
    out = []
    for ch in s:
        if ch in TONE_MARKS:
            if tone is None:
                tone = TONE_MARKS[ch]
        elif ch == "\u0358":
            out.append(ch)
        elif unicodedata.combining(ch):
            return None
        else:
            out.append(ch)
    body = "".join(out)
    if not body or not re.fullmatch(r"[a-zⁿ\u0358]+", body):
        return None
    if accept_poj:
        body = poj_to_tl(body)
    parts = split_initial(body)
    if parts is None:
        return None
    ini, rime = parts
    mm = _RIME_SYLLABIC.match(rime) or _RIME_VOWEL.match(rime)
    assert mm is not None
    vowel = mm.group("v")
    nasal = bool(mm.groupdict().get("nas"))
    coda = mm.group("coda") or ""
    if tone is None:
        tone = 4 if coda in STOP_CODAS else 1
    if tone == 4 and coda not in STOP_CODAS:
        return None  # 第 4 調只有入聲才有：「A4 紙」的 A4 不是拼音
    return Syllable(ini, vowel, nasal, coda, tone, neutral)


_SEP = re.compile(r"(--|-|\s+)")


def parse_word(text: str, *, accept_poj: bool = True) -> list[Syllable] | None:
    """解析一個詞或片語的拼音。任何一個音節無法解析就回 None。

    分隔符：連字號、空白、輕聲符「--」。標點會先去掉。
    """
    t = unicodedata.normalize("NFC", text).strip()
    t = re.sub(r"[,.;:!?，。；：！？、「」『』\"'()（）─―—–…]+", " ", t).strip()
    if not t:
        return None
    syls: list[Syllable] = []
    neutral = False
    for tok in _SEP.split(t):
        if not tok or tok.isspace() or tok == "-":
            if tok and tok.isspace():
                neutral = False
            continue
        if tok == "--":
            neutral = True
            continue
        syl = parse_syllable(tok, neutral=neutral, accept_poj=accept_poj)
        if syl is None:
            return None
        syls.append(syl)
    return syls or None


def key_tonal(syls: list[Syllable]) -> str:
    """索引鍵：完整數字調，音節以 - 連接。"""
    return "-".join(s.numbered() for s in syls)


def key_toneless(syls: list[Syllable]) -> str:
    """索引鍵：去調。"""
    return "-".join(s.toneless() for s in syls)


def to_unicode(syl: Syllable) -> str:
    """Syllable → 調符形式的臺羅音節。"""
    base = syl.toneless()
    mark = MARK_OF_TONE.get(syl.tone or 0)
    if not mark:
        return base
    # 標調位置：a > oo > e、o > 其餘依「iu 標 u、ui 標 i」> 成音節鼻音
    v = syl.vowel
    start = len(syl.initial)
    if syl.syllabic:
        pos = start if v == "m" else start  # ng 標在 n
    elif "a" in v:
        pos = start + v.index("a")
    elif "oo" in v:
        pos = start + v.index("oo")
    elif "e" in v and "r" not in v:
        pos = start + v.index("e")
    elif "o" in v:
        pos = start + v.index("o")
    elif v.endswith("iu"):
        pos = start + len(v) - 1
    elif v.endswith("ui"):
        pos = start + len(v) - 1
    else:
        pos = start
        for i, ch in enumerate(v):
            if ch in "iue":
                pos = start + i
                break
    return unicodedata.normalize("NFC", base[: pos + 1] + mark + base[pos + 1:])


# 連讀變調：本調 → 變調（優勢腔；5 調北部多變 3、南部多變 7）
def sandhi_of(syl: Syllable) -> set[int]:
    t = syl.tone
    if t == 1:
        return {7}
    if t == 7:
        return {3}
    if t == 3:
        return {2}
    if t == 2:
        return {1}
    if t == 5:
        return {7, 3}
    if t == 4:
        return {2} if syl.coda == "h" else {8}
    if t == 8:
        return {3} if syl.coda == "h" else {4}
    return set()
