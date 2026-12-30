# 參考實作（Python）

這個目錄是規格的可執行版本，用來驗證設計可行、產生題庫、提供基線數字。它不是產品程式碼，正式實作是 TypeScript。

**規範性**：演算法的常數（代價表、權重、對應表）以這裡的程式為準。正式實作的成績不得低於 `docs/08-testing.md` 的門檻。

## 檔案

| 檔案 | 內容 | 對應規格 |
|---|---|---|
| `tl.py` | 臺羅／白話字解析、查詢鍵、調符輸出、變調表 | docs/03 |
| `convert.py` | 臺羅 ↔ 白話字 ↔ 數字調；直接執行會做自我檢驗 | docs/03 |
| `ods.py` | 讀取 `.ods` 試算表（只用標準函式庫） | docs/02 |
| `dataset.py` | 載入教育部官方檔與對應華語；拆出文白註記 | docs/02 |
| `match.py` | 音節距離、漢字轉讀法、整詞比對、切分 | docs/04 |
| `check.py` | 正字檢查的第一層（對照表掃描）與字幕解析；直接執行會跑題庫 | docs/05 |
| `validate_seed.py` | 檢查俗寫對照表每一列都對得上教育部詞目與讀音 | docs/02 |
| `make_golden.py` | 由對照表產生以音找字題庫 | docs/08 |
| `eval.py` | 以音找字評測 | docs/04、docs/08 |

沒有實作的部分：資料庫與搜尋、`taigi_lookup`、`taigi_search`、正字檢查的第 2–4 層、`hint`、漢字標音、MCP 本身。

## 執行

需要 Python 3.11 以上。教育部官方檔已在版本庫內；先下載其他來源檔（約 22 MB，`convert.py` 的自我檢驗會用到）：

```bash
./scripts/fetch-sources.sh
```

```bash
pip install -r reference/requirements.txt
```

`pypinyin` 只有 `match.py` 的漢字路徑用到。

## 基線（2026-12-30，官方檔同日快照）

```bash
python3 reference/validate_seed.py
```

```
198 / 198 列通過
```

```bash
python3 reference/check.py
```

```
40 / 40 題通過，另有 5 題要斷詞，沒有執行
```

```bash
python3 reference/convert.py
```

```
tl→poj：24607 / 24608（100.00%）
poj→tl：24607 / 24608（100.00%）
tl→數字調：24604 / 24608（99.98%）
數字調→tl：24606 / 24608（99.99%）
```

```bash
python3 reference/eval.py
```

```
華語諧音字（單一詞，102 題）：前1名 79.4%　前3名 91.2%　前5名 92.2%　前10名 93.1%
華語諧音字（多詞切分，33 題）：切點正確 78.8%　各段首選全對 15.2%　各段前5名含正解 30.3%
拼音（exact，155 題）：前1名 93.5%　前5名 99.4%　前10名 100.0%
拼音（toneless，155 題）：前1名 85.8%　前5名 98.7%　前10名 100.0%
拼音（degraded，155 題）：前1名 80.6%　前5名 95.5%　前10名 97.4%
```

`eval.py` 約需一到兩分鐘（參考實作沒有做效能最佳化）。加 `-v` 會列出每一題失敗的細節。

## 注意

- 這些數字是在同一批資料上調校出來的，偏樂觀；題庫也小。細節見 `docs/04-matching.md` 第 6、7 節。
- 參考實作每次比對都逐筆計算音節距離，很慢。正式實作要照 `docs/04-matching.md` 第 4 節預先算好距離表。
- 對照表有異動時：先跑 `validate_seed.py`，再跑 `make_golden.py` 重新產生題庫，再跑 `eval.py` 更新基線。
