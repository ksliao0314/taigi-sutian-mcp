# 資料來源

## `moe-official/`：教育部官方檔（在版本庫內）

- 檔案：`kautian.ods`，教育部《臺灣台語常用詞辭典》的官方文字資料下載檔
- 取得處：<https://sutian.moe.edu.tw/media/senn/ods/kautian.ods>（官網「相關資源」頁 <https://sutian.moe.edu.tw/zh-hant/siongkuantsuguan/>）
- 快照資訊：見 `moe-official/SNAPSHOT.txt`（下載日、位元組數、雜湊值）
- 授權：創用 CC 姓名標示－禁止改作 3.0 臺灣（[摘要](https://creativecommons.org/licenses/by-nd/3.0/tw/)、[條款全文](https://creativecommons.org/licenses/by-nd/3.0/tw/legalcode)）
- 授權聲明原文：官網「版權聲明」頁 <https://sutian.moe.edu.tw/zh-hant/piantsip/pankhuan-singbing/>，載明文字內容依此條款釋出，毋須另外申請授權（2026-12-30 查證）
- 著作權人：教育部

這個檔案原封不動保存，**不可修改**。官方網址沒有版本號，檔案會定期重新產生，所以快照放進版本庫。要更新時執行：

```bash
./scripts/update-moe.sh
```

更新後要重跑對照表檢查與全部測試，流程見 `docs/06-architecture.md` 第 9 節。

## `moe-terms/`：教育部學科術語臺灣台語對譯（在版本庫內）

- 檔案：`ttg_20241219.ods`，教育部「學科術語臺灣台語／臺灣客語對譯查詢」網站的臺灣台語彙整檔，4,650 個術語
- 取得處：<https://stti.moe.edu.tw/.galleries/file-download/ttg_20241219.ods>（網站「檔案下載」頁 <https://stti.moe.edu.tw/file-download/newsData/?lang=sutgi>）
- 快照資訊：見 `moe-terms/SNAPSHOT.txt`（版本日期、下載日、位元組數、雜湊值）；建置時核對雜湊值
- 授權：教育部學科術語資源交流平台「網站資料開放宣告」<https://stti.moe.edu.tw/website-information-opening-announcement/?lang=sutgi>（2027-01-01 查證）：無償、非專屬、得再授權，可重製、改作、編輯、公開傳輸，使用時應註明出處；不得惡意變更資訊
- 著作權人：教育部

這個檔案原封不動保存，**不可修改**。它是教育部的寫法，但不是《臺灣台語常用詞辭典》的詞目，在資料庫裡另立來源 `moe-terms`。怎麼讀進來、怎麼更新，見 `docs/02-data.md` 第 7 節。

## `pts-taigi/`：公視台語台「台語新詞辭庫」（在版本庫內）

`scrape-20260618T093605Z.json`，取自 <https://github.com/kemdict/kemdict-data-pts-taigitv>（Kemdict 從公視的網站整理），CC BY 4.0（[條款全文](https://creativecommons.org/licenses/by/4.0/legalcode)）。擴充詞庫，不是教育部用字。提交、日期與雜湊值在同目錄的 `SNAPSHOT.txt`。怎麼讀見 `docs/02-data.md` 第 8 節。

## `places/`：台灣地名台語讀音（在版本庫內）

`places_and_address.txt`，取自 <https://github.com/moztw/cc0-sentences>（Supaplextw 整理自 Wikidata），CC0 1.0（[條款全文](https://creativecommons.org/publicdomain/zero/1.0/legalcode)）。擴充詞庫，不是教育部用字。提交、日期與雜湊值在同目錄的 `SNAPSHOT.txt`。怎麼讀見 `docs/02-data.md` 第 9 節。

## `chhoetaigi/`：ChhoeTaigi 資料庫（不在版本庫內）

取得處：<https://github.com/ChhoeTaigi/ChhoeTaigiDatabase>，提交 `b33c6a1fcc2d11a2962e76b6055d528d11677c3b`。依 `SOURCES.tsv` 下載並逐檔核對 SHA-256：

```bash
./scripts/fetch-sources.sh
```

`SOURCES.tsv` 每列四欄，以定位字元分隔：雜湊值、位元組數、存放路徑、下載網址。網址鎖定在特定的提交，內容不會變動。

這個版本庫彙整了多部辭典，各自授權不同。本專案只取三個檔。各檔的授權以同時下載的 `chhoetaigi/README.md`（上游的說明文件，逐部列出授權）為準：

| 檔案 | 內容 | 授權 | 用途 |
|---|---|---|---|
| `ChhoeTaigi_KauiokpooTaigiSutian.csv` | 教育部辭典舊版的整理版，含對應華語與白話字欄 | CC BY-ND 3.0 TW（[條款全文](https://creativecommons.org/licenses/by-nd/3.0/tw/legalcode)） | 對應華語；轉寫測試的對照答案 |
| `ChhoeTaigi_iTaigiHoataiTuichiautian.csv` | iTaigi 華台對照典 | CC0 1.0（[條款全文](https://creativecommons.org/publicdomain/zero/1.0/legalcode)） | 擴充詞庫 |
| `ChhoeTaigi_TaihoaSoanntengTuichiautian.csv` | 台華線頂對照典 | CC BY-SA 4.0（[條款全文](https://creativecommons.org/licenses/by-sa/4.0/legalcode)） | 擴充詞庫 |

注意：

- 第一個檔的編號是舊版編號，與官方檔的詞目編號**不同**。要用「漢字＋主音讀」對回官方詞條。
- 同一個版本庫裡的其他檔案（台日大辭典、Maryknoll、Embree、甘字典等）採 CC BY-NC-SA，**不可下載使用**。

## 規則

- 不要手動修改來源檔。發現資料有錯，記在 `ERRATA.md`。
- 新增來源前，先確認授權不含「非商業性」條款，並把授權寫進這裡與 `docs/02-data.md`。
