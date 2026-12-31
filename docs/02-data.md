# 02 資料來源、授權與資料表

## 1. 來源總覽

| 代號 | 內容 | 取得處 | 版本 | 授權 | 何時用 |
|---|---|---|---|---|---|
| `moe` | 教育部《臺灣台語常用詞辭典》官方下載檔 `kautian.ods` | `https://sutian.moe.edu.tw/media/senn/ods/kautian.ods`（官網「相關資源」頁） | 2026-12-30 下載的快照，在版本庫內 | CC BY-ND 3.0 TW | M1 主資料 |
| `chhoetaigi-moe` | ChhoeTaigi 整理的教育部辭典舊版（多了「對應華語」與白話字欄） | `ChhoeTaigi/ChhoeTaigiDatabase` | 提交 `b33c6a1`（上游最後更新 2021-08-09） | CC BY-ND 3.0 TW | M1 對應華語、轉寫測試的對照答案 |
| `itaigi` | iTaigi 華台對照典 | 同上 | 同上 | CC0 | M2 擴充詞庫 |
| `taihoa` | 台華線頂對照典 | 同上 | 同上 | CC BY-SA 4.0 | M2 擴充詞庫、挖掘俗寫候選 |
| `variants` | 本專案的俗寫對照表 | `data/variants/` | 隨版本庫 | CC BY-SA 4.0 | M2 字幕校對 |

- 官方檔的快照放在 `data/sources/moe-official/kautian.ods`，**在版本庫內**；來源資訊（下載日、雜湊值）在同目錄的 `SNAPSHOT.txt`。更新用 `scripts/update-moe.sh`。
- ChhoeTaigi 的三個檔不進版控，以 `scripts/fetch-sources.sh` 依 `data/sources/SOURCES.tsv`（鎖定提交、核對雜湊值）下載。

### 為什麼官方檔要放進版本庫

官方網址沒有版本號，檔案會定期重新產生（2026-12-30 下載時，伺服器標示的最後修改時間是前一天）。每次下載到的位元組都可能不同，無法用雜湊值鎖定。而題庫裡的詞條編號、建置報告的筆數都依賴固定的資料，所以把快照放進版本庫。檔案 4.5 MB，授權允許原樣散布。

### 明確不使用

| 資料 | 原因 |
|---|---|
| 台日大辭典、Maryknoll 台英辭典、Embree 台英辭典、甘字典 | CC BY-NC-SA，含「非商業性」限制，與公開服務的定位不合 |
| 「臺灣主權 AI 訓練語料庫」釋出的辭典版本 | 附帶額外使用條款 |
| 官網的音檔壓縮檔（`sutiau-*.zip`、`leku-*.zip`） | 不在範圍內（沒有語音功能） |
| 官網的「臺灣閩南語按呢寫」專欄（`annesia.zip`） | 授權是「姓名標示－非商業性－禁止改作 2.5 臺灣」，含非商業性限制 |
| g0v 的舊版轉檔（`g0v/moedict-data-twblg`） | 已被官方檔取代。舊版的詞條編號與現行官方編號不同，不要混用 |

### 只用來量測、不收進資料

教育部閩南語語音語料庫（TAT_MOE）的文字檔，由國家教育研究院提供：26,046 句台語文章的句子，每句有漢字與臺羅。申請條件是不得把語料的全部或部分轉給第三人，應用的成果要說明語料來源並向教育部致謝。

- 原始檔不進版本庫；句子與句子的片段不出現在測試、文件、提交訊息。
- 只拿來當考卷，量正字檢查與漢字標音在正確台語文字上的表現（[08-testing.md](08-testing.md) 第 7 節）。資料庫、詞表與服務的回傳都沒有用到它。
- 來源與致謝寫在 `NOTICE` 與 `README.md`。

## 2. 授權立場

### 教育部辭典：CC BY-ND 3.0 TW

官網「版權聲明」頁的原文（2026-12-30 查證）：

> 本網站之「文字、音檔內容」部分以創用CC姓名標示-禁止改作 3.0 臺灣 授權條款釋出，請遵守條款規範，即可自行運用資料，毋須另外申請授權。欲取得資料請到相關資源下載。

本專案的做法：

- **逐字保存、逐字回傳。** 不改寫、不摘要、不翻譯。
- **格式轉換與索引不算改動內容。** 把試算表轉成資料庫、為拼音建立去調的查詢鍵、建立搜尋索引，都不改變文字本身。查詢鍵只用於比對，回傳時一律給原文。
- **每筆回傳標示出處：** 來源名稱、授權名稱、該詞條在教育部辭典的網址。
- **工具說明裡提醒呼叫端**引用時照錄原文並附出處。呼叫端的 AI 怎麼轉述不在伺服器控制範圍內，但要盡到提醒。
- 教育部官網的版權聲明寫明「毋須另外申請授權」，本專案依授權條款使用（查證見 [09-decisions.md](09-decisions.md) 的 V4）。

### 對應華語

官方下載檔**沒有**「對應華語」欄（官網的搜尋功能有用到，但下載檔不含）。`chhoetaigi-moe` 的 `HoaBun` 欄有這份資料，是「華語找台語」的關鍵。它源自教育部舊版資料；另一個上游 `g0v/moedict-data-twblg` 的說明指出，華語對照表不在教育部的授權範圍內，其散布依據是著作權法第 50 條（以機關名義公開發表之著作，在合理範圍內得重製、公開播送或公開傳輸）。

處理方式：

- 放在獨立的資料表 `mandarin_gloss`，帶自己的 `source_id`，不與辭典本文混在一起。
- 回傳時標示為「對應華語」，並註明資料來源。
- 提供建置開關 `INCLUDE_MANDARIN_GLOSS`（預設開）。關掉後這張表是空的，`taigi_search` 的華語範圍改為只搜釋義與例句的華語翻譯。
- **編號要重新對應**：ChhoeTaigi 用舊版編號，與官方檔的詞目編號不同。以「漢字＋主音讀」對回官方詞條；同字同音的詞條不只一個時（閣：樓房／又、再），再比詞目類型與舊版標的 (替)(文)(白)，否則兩個詞的意思會混在一起。實測 23,838 列有對應華語，對得上 23,746 列（99.6%），涵蓋 23,528 個官方詞條；主詞目 15,558 個裡有 14,465 個有對應華語。對不上的略過並寫進建置報告。

### 擴充詞庫

- iTaigi（CC0）：無限制。但內容是群眾貢獻，品質不一，須過濾（見第 5 節）。
- 台華線頂（CC BY-SA 4.0）：須標示、相同方式分享。由它衍生的資料（包含從中挖出來的俗寫對照）須採 CC BY-SA 4.0。因此 `data/variants/` 整個目錄採 CC BY-SA 4.0。
- 這兩個來源的用字**不是**教育部推薦用字。回傳時一律標示來源，且排在教育部詞條之後。

### 程式碼

MIT，見 `LICENSE`。只適用於程式碼與文件，資料各依上述授權。

## 3. 官方檔 `kautian.ods` 的內容

一個試算表檔，19 個工作表。以下是 2026-12-30 快照的筆數（不含標題列）。讀取方式見 `reference/ods.py`（只用標準函式庫）；注意數值儲存格的內容在屬性裡，不在文字節點。

### 主要工作表

| 工作表 | 筆數 | 欄位 |
|---|---|---|
| `詞目` | 29,592 | `詞目id, 詞目類型, 漢字, 羅馬字, 分類, 羅馬字音檔檔名` |
| `義項` | 23,298 | `詞目id, 義項id, 詞性, 解說` |
| `例句` | 17,907 | `詞目id, 義項id, 例句順序, 漢字, 羅馬字, 華語, 音檔檔名` |
| `又唸作` | 1,782 | `詞目id, 漢字, 羅馬字` |
| `俗唸作` | 55 | 同上 |
| `合音唸作` | 48 | 同上 |
| `異用字` | 3,126（2,359 個詞條） | `詞目id, 漢字, 異用字` |

### 近義與反義

| 工作表 | 筆數 | 欄位 |
|---|---|---|
| `義項tuì義項近義` | 13,676 | `義項id, 詞目漢字, 解說, 對應義項id, 對應詞目漢字, 對應解說` |
| `義項tuì義項反義` | 3,028 | 同上 |
| `義項tuì詞目近義` | 3,490 | `義項id, 詞目漢字, 解說, 對應詞目id, 對應詞目漢字` |
| `義項tuì詞目反義` | 716 | 同上 |
| `詞目tuì詞目近義` | 1,353 | `詞目id, 詞目漢字, 對應詞目id, 對應詞目漢字` |
| `詞目tuì詞目反義` | 59 | 同上 |

近反義關係有三種層級：義項對義項、義項對詞目、詞目對詞目。

### 其他

| 工作表 | 筆數 | 欄位 | 本專案的用途 |
|---|---|---|---|
| `語音差異` | 407 | `詞目id, 漢字`，加十個腔調各一欄 | 先不匯入 |
| `詞彙比較` | 12,270（982 個華語詞目） | `華語詞目id, 華語詞目, 腔, 漢字, 羅馬字` | 用華語找台語的補充與排序依據，見下 |
| `名` | 16,945 | `漢字, 羅馬字, 建議順序, 類型` | 人名用字讀音。先不匯入 |
| `姓` | 2,473 | 同上 | 姓氏讀音。先不匯入 |
| `漢字羅馬字對應` | 20,101 | `漢字, 羅馬字, 來源` | 各工作表出現過的「漢字—讀音」配對彙整。M2 漢字標音可參考 |
| `羅馬字清單` | 3,154 | `羅馬字, 來源` | 出現過的音節清單。可用來核對音節總表 |

### `詞彙比較`

982 個華語詞，在十個腔調（臺南、高雄、宜蘭、臺中、新竹、臺北、三峽、鹿港、馬公、金門）各怎麼說。每列一個說法，沒有詞目編號，所以用漢字與讀音對到詞條（`scripts/adapters/dialects.ts`）：

- 漢字相同，而且讀音至少有一個對得上，才算同一個詞。比對時不看聲調，泉腔的 `ir`、`er`、`or` 當作 `i`、`e`、`o`，音節結尾的 `-h` 有沒有都可以；詞目沒有標讀音的，只看漢字。聲調也相同的優先，再來是詞目類型。
- 只差漢字相同不夠：「大秤」說 `tuā-niū`，表裡寫作「大量」，和詞目「大量」`tāi-liōng` 是兩個詞。
- 華語詞後面的附註不算在查詢鍵裡：「去世（委婉）」用「去世」查；「么兒、么子」兩個都可以。回傳的 `snippet` 仍是原文。

- 漢字欄用假名寫的外來詞（ビール），用讀音對到用羅馬字當詞目的詞條（bì-lù），共 5 個。只用在說明裡，不進 `dialect_term`，搜尋結果的順序不變。

3,001 個說法裡，1,847 個對到詞條，50 個漢字相同但讀音對不上，1,104 個不是詞目（方言說法、外來語）。後兩種沒有詞條，不列進搜尋結果，但漢字、羅馬字、幾個腔調照原文存在 `dialect_word`，由 `taigi_search` 在說明裡標明「不是詞目」（[05-tools.md](05-tools.md) 第 2 節）。各腔讀音不同時，存最多腔調用的那一個；一樣多時存表裡先出現的。

### 詞目類型

| 詞目類型 | 筆數 | 備註 |
|---|---|---|
| 主詞目 | 15,558 | 有義項 |
| 臺華共同詞 | 5,548 | 沒有義項；寫法與華語相同 |
| 單字不成詞者 | 3,106 | 只有字與讀音 |
| 近反義詞不單列詞目者 | 3,017 | 其中 879 個沒有讀音 |
| 附錄 | 2,363 | 細類在 `分類` 欄：節氣、舊地名、外來詞（172）、火車線站、河川、廟宇、山脈、文教處所、行政區、俗諺等。俗諺與外來詞有義項 |

### 欄位的實際樣貌（匯入時必須處理）

**`漢字` 欄**

- 替代字註記：`一【替】`（999 筆）。註記要拆出來另存，比對用的字串不含註記。
- 外來詞的「漢字」欄是拼音：`a-lú-mih`（189 筆含拉丁字母）。
- 俗諺含標點；歇後語含雙破折號 `――`。

**`羅馬字` 欄**

- 以 `/` 並列多個讀法（3,294 筆）。每個讀法拆成一列。又唸作等工作表另有用 `、` 並列的。
- **文白註記**：讀法前面有 `【白】`（1,008 個讀法）、`【文】`（990）、`【俗】`（53）。這是台語的白話音與讀書音之分，**必須保存並在回傳時標示**，不可丟棄。拆出來存在每個讀法自己的欄位。並列多個讀法時，註記只寫在整格最前面，涵蓋同一格的全部讀法：`【白】hué/hé` 的 `hué` 與 `hé` 都是白讀（95 格，官網也是標在整組讀音前面）。套用之後，白讀 1,089 個、文讀 1,003 個、俗讀 54 個讀法。
- `--` 表示後面的音節讀輕聲（282 筆）。
- 音節之間用空格而不是連字號（1,305 筆）。
- 有大寫（2,730 筆）。保存原樣，比對時轉小寫。
- 地名的又唸作後面附漢字說明：`Báng-kah(艋舺)`。說明拆出來，不進拼音。
- 可省略的音節寫在括號裡：`siang-ko(-á)`。原樣保存；建立查詢鍵時含括號內的音節。
- 第 9 聲（`a̋`）出現在外來詞與合音。

**`義項` 的 `詞性`**：名詞、動詞、形容詞、副詞、熟語、量詞、時間詞、代詞、連詞、方位詞、介詞、助詞、數詞、擬聲詞、疑問詞、嘆詞、擬態詞、助動詞；2,483 筆為空。照原文存。

**`分類` 欄**：以逗號並列多個分類，共 199 種。照原文存。

### 解析結果

用 `reference/tl.py` 解析：四個讀音工作表共 34,058 個讀法，**全部解析成功**。有讀音的詞條 28,713 個。去調音節 872 種、韻母 88 種。不同的帶調讀音 29,088 種。

### 詞條網址

2026-12-30 查證：

- 詞條頁：`https://sutian.moe.edu.tw/zh-hant/su/{詞目id}/`（例：1060 是「毋通」）。
- 指到特定義項：同上網址加 `#{義項id}`。
- 以詞目搜尋：`https://sutian.moe.edu.tw/zh-hant/tshiau/?lui=tai_su&tsha={詞目}`。

## 4. 正規化資料表

所有來源匯入同一套資料表。正式環境是 Cloudflare D1，測試與本機是 SQLite 檔，兩者結構相同。以下是最低要求，可以加欄位與索引，不可以減。

```sql
-- 資料來源
CREATE TABLE source (
  id            TEXT PRIMARY KEY,      -- 'moe', 'moe-gloss', 'itaigi', 'taihoa', 'variants'
  name          TEXT NOT NULL,         -- 顯示用名稱
  license       TEXT NOT NULL,
  license_url   TEXT NOT NULL,
  upstream      TEXT NOT NULL,         -- 取得處
  version       TEXT NOT NULL,         -- 快照日期或提交雜湊
  is_moe        INTEGER NOT NULL       -- 1 = 教育部用字
);

-- 教育部詞條
CREATE TABLE entry (
  id            INTEGER PRIMARY KEY,   -- 官方檔的「詞目id」
  han           TEXT NOT NULL,         -- 漢字，原文（含【替】註記）
  han_key       TEXT NOT NULL,         -- 去註記、去標點的比對用字串
  is_substitute INTEGER NOT NULL,      -- 是否標為替代字
  type          TEXT NOT NULL,         -- 詞目類型，原文
  categories    TEXT,                  -- 分類，原文
  freq          INTEGER NOT NULL,      -- 常用度（見下）
  source_id     TEXT NOT NULL REFERENCES source(id)
);
CREATE INDEX entry_han_key ON entry(han_key);

-- 讀音：主音讀、又唸作、俗唸作、合音唸作，每個讀法一列
CREATE TABLE reading (
  id            INTEGER PRIMARY KEY,
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  seq           INTEGER NOT NULL,
  kind          TEXT NOT NULL,         -- 'main' | 'alt' | 'colloquial' | 'contracted'
  register      TEXT NOT NULL,         -- 文白註記：'文' | '白' | '俗' | ''（沒有註記）
  tl            TEXT NOT NULL,         -- 拼音原文（不含註記與漢字說明）
  note          TEXT,                  -- 讀法後面的漢字說明，如「艋舺」
  key_tonal     TEXT NOT NULL,         -- 例：m7-thang1
  key_toneless  TEXT NOT NULL,         -- 例：m-thang
  syl_count     INTEGER NOT NULL
);
CREATE INDEX reading_tonal ON reading(key_tonal);
CREATE INDEX reading_toneless ON reading(key_toneless);
CREATE INDEX reading_entry ON reading(entry_id);

-- 義項
CREATE TABLE sense (
  id            INTEGER PRIMARY KEY,   -- 官方檔的「義項id」，全檔唯一
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  seq           INTEGER NOT NULL,      -- 在該詞條內的順序（依檔案出現順序，從 1 起）
  pos           TEXT,                  -- 詞性，原文
  definition    TEXT NOT NULL          -- 解說，原文
);
CREATE INDEX sense_entry ON sense(entry_id);

-- 例句
CREATE TABLE example (
  id            INTEGER PRIMARY KEY,
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  sense_id      INTEGER NOT NULL REFERENCES sense(id),
  seq           INTEGER NOT NULL,      -- 例句順序
  han           TEXT NOT NULL,
  tl            TEXT NOT NULL,
  mandarin      TEXT
);
CREATE INDEX example_entry ON example(entry_id);

-- 教育部收錄的異用字
CREATE TABLE han_variant (
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  han           TEXT NOT NULL
);
CREATE INDEX han_variant_han ON han_variant(han);

-- 近義、反義（三種層級合成一張表）
CREATE TABLE relation (
  kind            TEXT NOT NULL,       -- 'synonym' | 'antonym'
  entry_id        INTEGER NOT NULL REFERENCES entry(id),
  sense_id        INTEGER REFERENCES sense(id),        -- 義項層級才有
  target_entry_id INTEGER NOT NULL REFERENCES entry(id),
  target_sense_id INTEGER REFERENCES sense(id)         -- 對到義項才有
);
CREATE INDEX relation_entry ON relation(entry_id);

-- 對應華語（獨立來源，建置時可以不納入，表就是空的）
CREATE TABLE mandarin_gloss (
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  term          TEXT NOT NULL,
  source_id     TEXT NOT NULL REFERENCES source(id)
);
CREATE INDEX mandarin_gloss_entry ON mandarin_gloss(entry_id);

-- 華語詞 → 詞條，供「用華語找台語」。只存查詢鍵，回傳的文字一律取原文
CREATE TABLE mandarin_term (
  term_key      TEXT NOT NULL,
  seq           INTEGER NOT NULL,      -- 同一個華語詞之下的順序，建置時排好
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  kind          TEXT NOT NULL,         -- 'gloss' 對應華語 | 'common'、'local' 只在「詞彙比較」裡，至少 5 個、不到 5 個腔調這樣說 | 'def' 釋義裡獨立成句的短語 | 'char' 對應華語，但詞條是「單字不成詞者」 | 'usage' 對應華語只是包含這個華語詞，但辭典例句多半用它來說（見下）
  dialects      INTEGER NOT NULL,      -- 「詞彙比較」的十個腔調裡有幾個這樣說；沒有調查到是 0
  PRIMARY KEY (term_key, seq)
);

-- 「詞彙比較」裡用這個詞條來說的華語詞，存原文
CREATE TABLE dialect_term (
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  term          TEXT NOT NULL,
  PRIMARY KEY (entry_id, term)
);

-- 「詞彙比較」裡一個華語詞的每一種說法，含不是詞目的；漢字與羅馬字照原文
CREATE TABLE dialect_word (
  term_key      TEXT NOT NULL,         -- 查詢鍵，附註不算在內
  seq           INTEGER NOT NULL,      -- 越多腔調這樣說的越前面
  term          TEXT NOT NULL,         -- 華語詞原文
  han           TEXT NOT NULL,
  tl            TEXT NOT NULL,         -- 最多腔調用的讀音
  dialects      INTEGER NOT NULL,      -- 十個腔調裡有幾個這樣說
  is_headword   INTEGER NOT NULL,
  PRIMARY KEY (term_key, seq)
);

-- 搜尋索引：二字組倒排表
CREATE TABLE gram (
  gram          TEXT NOT NULL,         -- 連續兩個字；單字詞另存一字
  field         TEXT NOT NULL,         -- 'han' | 'gloss' | 'def' | 'ex'
  entry_id      INTEGER NOT NULL
);
CREATE INDEX gram_lookup ON gram(field, gram);

-- 俗寫對照表（M2）
CREATE TABLE variant (
  id            INTEGER PRIMARY KEY,
  variant       TEXT NOT NULL UNIQUE,
  type          TEXT NOT NULL,         -- 'homophone' | 'semantic' | 'variant'
  scan_safe     INTEGER NOT NULL,
  also_mandarin INTEGER NOT NULL,
  note          TEXT
);
CREATE TABLE variant_target (
  variant_id    INTEGER NOT NULL REFERENCES variant(id),
  seq           INTEGER NOT NULL,
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  han           TEXT NOT NULL,         -- 對照表寫的正字（與詞目相同，但不含「西瓜倚大爿。」句末的標點）
  tl            TEXT NOT NULL          -- 這個成分該用哪個讀音
);

-- 擴充詞庫（M2）。每列一個讀音
CREATE TABLE ext_entry (
  id            INTEGER PRIMARY KEY,
  source_id     TEXT NOT NULL REFERENCES source(id),
  upstream_id   TEXT NOT NULL,
  han           TEXT NOT NULL,
  tl            TEXT NOT NULL,         -- 這一列的讀音
  readings      TEXT NOT NULL,         -- 同一筆資料的全部讀音，JSON 字串陣列
  key_tonal     TEXT NOT NULL,
  key_toneless  TEXT NOT NULL,
  mandarin      TEXT,
  moe_entry_id  INTEGER                -- 漢字與讀音都和某個教育部詞條相同時填入
);
CREATE INDEX ext_tonal ON ext_entry(key_tonal);
CREATE INDEX ext_mandarin ON ext_entry(mandarin);
```

說明：

- **實作的結構在 `scripts/schema.sql`**，比上面多了：
  - `ord`：詞條的固定排序（詞目類型、常用度、編號），在 `entry` 計算一次，複製到 `reading`、`han_variant`、`gram`。查詢依 `ord` 取前幾筆時，只會讀到那幾列。
  - `gram.field` 多一種 `exm`（例句的華語翻譯），因為 `mandarin` 範圍要搜它。`han` 與 `gloss` 除了二字組，也存每一個單字，單字查詢才查得到「包含」這個字的詞。
  - `gram_common`：詞條數達 50 的二字組及其詞條數，較長的查詢用它挑最少見的字組當起點。
  - `entry_doc`：每個詞條的完整內容組成一列 JSON，查詞時每筆只讀一列。內容由各表組成，文字相同。
  - `ext_entry` 多了查詢鍵 `han_key`、`mandarin_key` 與對應的索引。
- **查詢鍵把全形與半形的英數字視為同一字**，欄位同下一項。官方釋義寫「Ｔ字形」「二十四Ｋ金」，使用者多半打半形；注音輸入法則常打出全形的拼音，所以連字號也一起轉換（包括看起來一樣的 U+2010、U+2011，排版軟體和部分 AI 工具會用），其他標點不動。
- **查詢鍵把「台」與「臺」視為同一字**（`entry.han_key`、`han_variant.han_key`、`mandarin_term.term_key`、`gram.gram`）。官方詞目與釋義寫「臺灣」，對應華語寫「台中市」，使用者兩種都會打。只影響比對，回傳的文字仍是原文。
- **`entry.id` 用官方檔的詞目編號**，與官網網址一致。不要使用舊版資料的編號。
- **文白註記存在讀音上**（`reading.register`），因為同一個字的文讀與白讀在官方檔裡常是不同的詞條（「九」的 `káu` 是白讀、`kiú` 是文讀，各有編號），也可能並列在同一個詞條裡。
- **近反義**：官方檔已經給了編號，直接用，不必再用文字對回去。「義項對詞目」那兩張表的來源欄是義項編號，要先查出它屬於哪個詞條。
- **搜尋索引為什麼用二字組**：資料庫內建的全文索引對二字的中文詞支援不佳，而「%字串%」式的查詢會掃整張表，耗掉每日讀取額度。二字組倒排表讓每次搜尋只讀到相關的列。查詢時把查詢字串拆成二字組，取交集，再回原文確認是否真的連續出現。
- **`mandarin_term.seq` 參考辭典例句實際用哪個詞條**（`scripts/lib/usage.ts`，[09-decisions.md](09-decisions.md) P71）。每個例句都有華語翻譯，等於辭典自己示範了「這個華語詞，台語怎麼說」。建置時逐句數：華語翻譯裡有這個華語詞（用查得到的華語詞把翻譯切開，長的優先），台語那一句用到哪些詞條（寫法與讀音都要對得上；寫法與讀音都相同的詞條分不出來，都算）。只數句數，不保存句子，回傳的文字不受影響。
  - 詞條自己名下的例句不算。每個詞條都有幾句自己的例句，算進去只是在比誰的例句多。
  - 只在同一種、同是主詞目（或同不是）的詞條之間調整：佐證至少是前一個的 2 倍才超過它；詞目和華語詞寫法相同的（「建議」的建議）一句就算，其他的要 3 句。對應華語照樣排在釋義的短語前面。
  - **補連結。** 例句這樣用、辭典卻沒有把這個華語詞列成對應華語的詞條，補一列 `usage`（P74）。只看「這個華語詞原有的連結一個都沒用上」的句子；同一句裡別的華語詞已經連到這個詞條的，分不出是在說哪一個，不算（「一件事情」切成「件事＋情」，那個「代誌」是「事情」，不是「情」）。分兩種：
    - **辭典文字裡看得到的**：這個詞條的對應華語或釋義的短語包含這個華語詞（「予」的釋義「給予」→ 給；「代誌」的對應華語「事情」→ 事；「囡仔」的對應華語「小孩子」→ 小孩）。多出來的字有否定的不算（「不舒服」不算包含「舒服」）；前面是「的」的也不算，那是在說它是哪一種（粗糠的釋義「稻穀脫下來的外殼」不表示粗糠就是外殼）。剩下的句子至少一半用它、而且至少 3 句（華語詞只有一個字的要 10 句）。35 列。
    - **辭典文字裡看不到的**：釋義寫的是別的華語詞（「莫」的釋義是「不要」，例句的翻譯卻常寫「別」）。只有例句當依據，所以嚴得多：至少 20 句、至少一半用它、這個比例是它平常出現機會的 10 倍以上；這個華語詞自己裡面的字連得到的不算（「個人」的「人」是「人」，例外見下一種）；否定要一致（「曉得」的例句多半是「不曉得」，不會補「毋知」）；拿掉最常接在前面或後面的那個字以後仍然成立（「話說」的例句幾乎都是「俗話＋說」，不會補「俗語」）。11 列。
    - **去掉程度副詞或語尾就是它的對應華語的**（P75）：「很多」的例句幾乎都用「濟」，而「濟」的對應華語是「多」。「很多」就是「很」加上「多」，所以這是上一種「自己裡面的字連得到的不算」的例外。哪些字算程度副詞與語尾，和搜尋「換一個說法」用同一套（`src/core/mandarin.ts` 的 `simpler`）；門檻和只有例句的那一種一樣。5 列：很多 → 濟、很好 → 好、我的 → 我、自己的 → 家己、好的 → 好。
    - 三種都適用：寫法只是某個已經連結的詞條多幾個字的（讀冊 ⊃ 冊、咱人 ⊃ 咱），例句裡要比那個詞條更常用才補（「事」的例句用代誌的遠比單用「代」的多，補；「書」的例句多半單用冊，不補讀冊）。兩個以上寫法不同的詞條都過半，是幾個台語詞一起說（「日本」的例句同時有日和本），都不補。詞類和這個華語詞原有的對應詞條都不一樣的，例句裡要比原有的每一個都常用才補（P75）：「落塗」是動詞，釋義「掉在地上」不表示它就是「地上」，「地上」原有的「塗跤」是名詞、例句也更常用，不補；「食老」標的是名詞、「年老」原有的「老倒勼」是形容詞，但例句幾乎都用食老，照補。詞類用辭典各義項標的，兩邊有一邊沒標就不比。
    - 補進來的排在哪裡，和其他連結一樣照佐證（它在這個華語詞的全部例句裡出現幾句），所以不一定是第一個（「健康」先列健康，再列勇健）。
    - 全部 51 列，測試裡逐條列出，官方檔更新後有變動要看過。
  - 「詞彙比較」調查過的華語詞不看例句，照腔調數（P44）：十個腔調的調查比幾個例句可靠。
- **`freq`（常用度）**：辭典沒有詞頻。以「這個詞目在全部 17,907 句例句裡出現幾次」當替代指標，用來在同音詞之間排序。這是權宜做法，有開放的詞頻資料後可以換掉。

### 建置時另外產生的檔案

| 檔案 | 內容 | 用途 |
|---|---|---|
| `build/taigi.sqlite` | 上述全部資料表 | 測試、本機執行 |
| `build/d1/*.sql` | 同樣內容的匯入指令，分批 | 匯入 D1 |
| `build/lexicon.json` | 詞條編號、詞目、類型排序值、常用度、分類、各讀法（原文、種類、文白註記、音節序號）、對應華語、釋義；音節總表；異用字；俗寫對照表；單字在例句裡單獨成詞的次數（`singles`）；漢字標音用的常用讀音（`usual`）與前後的字決定的讀音（`nearby`）；單字對照表與前後字的統計（`borrowed`）；`scan` 模式也檢查的異用字與單字借音寫法（`spelled`，3,840 個）；對照表裡華語的聲母、韻母各對到台語的哪些音（`sounds`）；照辭典例句調整過順序的華語詞各對到哪些詞條（`usage`，911 個，和 `mandarin_term` 的順序相同） | 打包進程式，供以音找字與正字檢查在記憶體內比對（不讀資料庫） |
| `build/extended.tsv` | 擴充詞庫，一行一個詞（格式見 `src/core/extended.ts`） | 打包進程式，供以音找字 |
| `build/hanzi-pinyin.json` | 常用漢字 → 華語拼音（含多音字的前兩個讀音，第一個帶聲調） | 打包進程式，供諧音字比對 |
| `build/report.json` | 各表筆數、解析失敗清單、對不上的關聯數、對應華語的對應率 | 建置驗證 |

`lexicon.json` 實際大小 4.7 MB，壓縮後 1.6 MB。比最初估計的大，因為多放了分類、對應華語與釋義：`hint`（意思提示）與正字檢查的華語反查要用到，而且這樣兩個工具列出的詞條摘要都不必再讀資料庫。

## 5. 擴充詞庫的過濾規則（M2）

兩個擴充來源都很雜，只收全部符合下列條件的列。不合格的整列不收，不做修補。

1. `KipInput` 有填，`KipUnicode` 與 `KipInput` 都能被拼音解析器完整解析，而且是同一個音。以 `/` 並列的讀音逐一解析。
2. `HanLoTaibunKip` 不含拉丁字母（漢羅混寫），至少有一個漢字，沒有假名，也沒有代替缺字的記號（`規|髟`、`赤&#399`）。
3. 漢字的字數與拼音的音節數相同。

其他欄位：

- `HoaBun` 作為華語對應。
- iTaigi 的 `DataProvidedBy` 是貢獻者的名字，**轉接器不讀取**，所以不會進資料庫，也不會出現在任何輸出。需要追查時用 `upstream_id` 回來源檔找。
- 台華線頂的「其他講法」欄當成同一筆的另一個讀音；解析不了的 3 筆略過。

建置結果（2026-12-30，數字在 `build/report.json`，自動測試會核對）：

| | iTaigi | 台華線頂 |
|---|---|---|
| 來源列數 | 19,775 | 91,339 |
| 沒有拼音 | 12 | 3,669 |
| 漢字夾拼音 | 588 | 6,788 |
| 拼音無法解析，或兩個拼音欄不一致 | 123 | 1 |
| 沒有漢字，或含缺字記號、假名 | 41 | 28 |
| 字數與音節數不同 | 56 | 58 |
| **收錄** | **18,955** | **80,795** |
| 其中與教育部詞條相同（填 `moe_entry_id`） | 3,799 | 29,666 |

一列有好幾個原因時，只計第一個（依表列順序的 1、2、3、4、5）。

與教育部詞條的關係：

- 漢字與讀音都和某個教育部詞條相同 → 填 `moe_entry_id`，查詢時直接回教育部詞條，不重複列出。
- 讀音相同但漢字不同 → 是「同一個詞的另一種寫法」的候選，輸出到 `build/variant-candidates.csv` 供人工審閱。**不得自動併入俗寫對照表。** 已經是教育部異用字、或已經在對照表裡的不列。

`build/variant-candidates.csv` 的欄位：

| 欄位 | 說明 |
|---|---|
| `variant`、`target`、`target_tl` | 與 `data/variants/seed.csv` 的前三欄相同，審閱通過後可以直接搬過去 |
| `shared_meaning` | `gloss` 對應華語完全相同（643 列）；`definition` 華語意思出現在教育部釋義裡（144 列）；`none` 沒有相同的意思，多半只是同音（4,371 列）。檔案依這個順序排列，先看前兩種 |
| `variant_mandarin`、`target_mandarin` | 兩邊的對應華語 |
| `mandarin_hits` | 這個寫法在辭典的華語文字（例句翻譯與釋義）裡出現幾次，用來判斷 `scan_safe` |
| `variant_is_headword` | `1`：這個寫法本身也是別的教育部詞目，改字的風險較高 |
| `entry_id`、`sources` | 教育部詞目編號、這個寫法出自哪個擴充來源 |

## 6. 俗寫對照表（`data/variants/`）

格式與貢獻規則見 `data/variants/README.md`。重點：

- 每一列的目標寫法都必須是教育部詞目，且讀音相符。建置程式（`scripts/adapters/variants.ts`）逐列檢查，有任何一列不符就停止、不產出資料，所以持續整合會擋下錯的對照表。檢查項目與 `reference/validate_seed.py` 相同。
- `scan_safe` 與 `also_mandarin` 兩個欄位決定回報時的信心等級（見 [05-tools.md](05-tools.md)）。
- `seed.csv` 目前 494 列，都是人工編寫：首批 161 列，後來依真實字幕、歌詞與日常寫法裡漏抓的補了 333 列。其中「可安全掃描且非華語通行寫法」的 306 列，拿辭典裡的 41,205 句華語文字（例句的華語翻譯加義項解說，約 57 萬字）測試，誤中 0 次（字面上有一次：「合作夥伴」的「作夥」，由斷詞降為低信心）；拿 17,907 句正字台語例句測試，誤中 0 次。
- `singles.csv` 是單字對照表，143 列，給 `taigi` 模式看前後的字判斷用（[05-tools.md](05-tools.md) 第 4 節第 6 層）。同一個字可以有好幾個目標（甲 → 共、佮）。它不進資料庫，只放進 `lexicon.json`。檢查方式與 `seed.csv` 相同。
