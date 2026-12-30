"""讀取 OpenDocument 試算表（.ods）。只用標準函式庫，串流解析。

read_ods(path) → { 工作表名稱: [ {欄名: 值, …}, … ] }；第一列當欄名，空儲存格為空字串。
"""
from __future__ import annotations

import xml.etree.ElementTree as ET
import zipfile

_T = "{urn:oasis:names:tc:opendocument:xmlns:table:1.0}"
_X = "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}"
_O = "{urn:oasis:names:tc:opendocument:xmlns:office:1.0}"


def _cell_text(cell) -> str:
    paras = []
    for p in cell.iter(_X + "p"):
        parts: list[str] = []

        def walk(e) -> None:
            if e.text:
                parts.append(e.text)
            for c in e:
                if c.tag == _X + "s":                       # 連續空白
                    parts.append(" " * int(c.get(_X + "c", "1")))
                elif c.tag == _X + "line-break":
                    parts.append("\n")
                elif c.tag == _X + "tab":
                    parts.append("\t")
                else:
                    walk(c)
                if c.tail:
                    parts.append(c.tail)

        walk(p)
        paras.append("".join(parts))
    text = "\n".join(paras)
    if not text:                                            # 數值儲存格可能只有屬性值
        v = cell.get(_O + "value")
        if v is not None:
            text = v[:-2] if v.endswith(".0") else v
    return text


def read_ods(path: str) -> dict[str, list[dict[str, str]]]:
    sheets: dict[str, list[dict[str, str]]] = {}
    name = ""
    header: list[str] | None = None
    with zipfile.ZipFile(path) as z, z.open("content.xml") as f:
        for ev, el in ET.iterparse(f, events=("start", "end")):
            if ev == "start" and el.tag == _T + "table":
                name = el.get(_T + "name") or ""
                sheets[name] = []
                header = None
            elif ev == "end" and el.tag == _T + "table-row":
                row: list[str] = []
                for c in el:
                    if c.tag not in (_T + "table-cell", _T + "covered-table-cell"):
                        continue
                    rep = int(c.get(_T + "number-columns-repeated", "1"))
                    t = _cell_text(c)
                    if t or rep < 50:                       # 行尾的大量重複空格略過
                        row.extend([t] * rep)
                while row and row[-1] == "":
                    row.pop()
                if row:
                    if header is None:
                        header = row
                    else:
                        sheets[name].append({h: (row[i] if i < len(row) else "") for i, h in enumerate(header)})
                el.clear()
            elif ev == "end" and el.tag == _T + "table":
                el.clear()
    return sheets
