# 06 架構與部署

## 1. 總覽

```
來源檔（CSV/JSON）──建置──▶ 正規化資料庫（SQLite 檔 ／ D1）
                     └────▶ 記憶體詞表 lexicon.json、extended.tsv（打包進程式）

AI 工具 ──MCP（Streamable HTTP，無狀態）──▶ Cloudflare Worker
                                            ├─ 工具層（五個工具）
                                            ├─ 核心（拼音、比對、檢查；純函式，不做輸入輸出）
                                            ├─ 記憶體詞表（以音找字、正字檢查用）
                                            └─ 資料存取介面 ──▶ D1（完整詞條、搜尋）

本機：同一套工具層與核心 ──▶ 資料存取介面 ──▶ SQLite 檔；傳輸改用 stdio
```

三個設計決定：

1. **核心不碰輸入輸出。** 拼音處理、音節距離、掃描、切分都是純函式，吃資料、吐結果，可以單獨測試，也不綁定任何平台。
2. **資料存取走介面。** 正式環境用 D1，測試與本機用 SQLite 檔，工具層不知道差別。
3. **比對與掃描在記憶體裡做，不讀資料庫。** 檢查一份字幕要比對上萬個位置，逐一查資料庫會把每日讀取額度用光。資料庫只用來取「最後要回傳的那幾筆」的完整內容，以及做搜尋。

## 2. 目錄結構

```
src/
  core/
    tl.ts            拼音解析、查詢鍵、輸出（對應 reference/tl.py）
    convert.ts       轉寫（對應 reference/convert.py）
    distance.ts      音節距離、代價表
    hanzi.ts         漢字 → 可能的台語讀法
    match.ts         整詞比對、切分（對應 reference/match.py）
    likeness.ts      借音的規律，只影響候選的順序（對應 reference/match.py）
    sound.ts         以音找字：對照表、教育部詞表、擴充詞庫依序查
    extended.ts      記憶體裡的擴充詞庫
    annotate.ts      漢字標音
    subtitle.ts      SRT／WebVTT 解析
    check.ts         正字檢查的各層（對應 reference/check.py）
    segment.ts       華語斷詞（執行環境內建的 Intl.Segmenter），判斷借音字是不是跨在兩個詞中間
    singles.ts       連續單字的聲音檢查
    borrowed.ts      單字借音：看前後的字判斷
    lexicon.ts       記憶體詞表的載入與查詢
    longest.ts       最長優先的詞典比對
    loose.ts         隨手拼的羅馬字、注音、夾在漢字裡的字母
    mandarin.ts      用華語找台語：去掉程度副詞、拆成幾段、釋義是不是就在說這個詞
    phrase.ts        好幾個詞連在一起的寫法
    similar.ts       用字最像的例句
    text.ts          查詢鍵、標點、全形半形
    reading.ts、lazy.ts  文白註記的型別、用到才建
  store/
    types.ts         DictStore 介面與資料型別
    d1.ts            D1 實作
    sqlite.ts        SQLite 檔實作（測試、本機）
  mcp/
    server.ts        建立伺服器、註冊五個工具
    present.ts       把詞條組成帶出處的輸出
    phrase.ts        查的是不是好幾個詞連在一起，附例句
    linked.ts        擴充詞庫把華語對到哪個教育部詞條
    sounds-like.ts   發音接近的詞目
    tools/*.ts       每個工具一個檔：輸入驗證、呼叫核心與資料存取、組回傳
    format.ts        把結果排成純文字
  account/
    login.ts         AI 工具的登入流程
    google.ts        用 Google 確認是誰；帳號代碼的雜湊
    accounts.ts      帳號資料庫：用量、上限、停用、刪除、定期清除
    login-store.ts   登入資料存放在哪裡：登入過的帳號用 KV，其他用 D1
    account-page.ts  /account：看用量、刪除資料
    pages.ts         登入與帳號頁面的 HTML（中文、英文）
    known-clients.ts 認得的 AI 工具
  limits.ts          還不知道是誰的請求，依來源計數
  pages.ts           說明頁、隱私權說明、圖示等固定的檔案
  health.ts          健康檢查：詞表、辭典資料庫、帳號資料庫各實際用一次
  env.ts             Cloudflare 的綁定、變數、密鑰
  worker.ts          Cloudflare 進入點
  stdio.ts           本機進入點
scripts/
  fetch-sources.sh   下載 ChhoeTaigi 來源檔（已完成）
  update-moe.sh      更新教育部官方檔快照（已完成）
  build-data.ts      來源檔 → 資料庫、詞表、報告
  adapters/*.ts      每個來源一支轉接器
  export-d1.ts       資料庫 → 可以匯入 D1 的 SQL 檔
  check-d1.ts        匯入後核對筆數
  check-deploy.ts    部署前檢查設定有沒有填好
  check-live.ts      從外面檢查正式服務：每小時監控、部署後檢查
  check-moe.ts       比對教育部官方檔有沒有更新
  measure.ts         量尺：每種呼叫第一次花多久、載入什麼、留住多少記憶體
  live-stats.ts      讀 Cloudflare 的統計：正式服務花多久、佔多少記憶體
  report-issue.sh    把排程檢查的結果開成 issue
  check-idle.sh      專案太久沒有更動、排程快要被 GitHub 停用時提醒
  grade-ai.ts        AI 實測：印出題目、替回答評分
  release.sh         新版上線後發布 GitHub Release
data/
  sources/           教育部官方檔快照（在版控內）、其他來源的清單（檔案不進版控）
  variants/          俗寫對照表
skills/
  taigi-subtitle/    給 AI 工具讀的字幕校對流程
reference/           Python 參考實作（保留，作為對照）
tests/
  golden/            題庫
  fixtures/          測試字幕
  ai/                AI 實測的題目
  unit/ integration/ worker/
server.json          登錄到 MCP 官方登錄處的資料（13-listing）
site/                說明頁的樣板（中文與英文）、圖示、網站地圖
.github/workflows/   ci（測試）、monitor（每小時監控）、data-watch（每月比對官方檔）、release（上線後發布版本）
CHANGELOG.md         每一版改了什麼，也是 Release 的說明
wrangler.jsonc       Cloudflare 部署設定
docs/
```

## 3. 資料存取介面

最低要求如下。方法可以增加，但每個方法都要標明最多讀取幾列，並有額度測試。

```ts
interface DictStore {
  getEntries(ids: number[]): Promise<Entry[]>;                             // 一次查詢，不逐筆
  findByHan(key: string, limit: number): Promise<{ same: Entry[]; variants: Entry[] }>;  // 詞目；沒有時才看教育部異用字
  findByReading(by: 'tonal' | 'toneless', key: string, limit: number): Promise<Entry[]>;
  findByMandarin(term: string, limit: number): Promise<MandarinHit[]>;     // 華語詞完全相同，或去掉「很」「了」之後相同
  search(q: SearchQuery): Promise<SearchResult>;
  findExtended(by: ExtendedKey, key: string): Promise<ExtendedHit[]>;  // 學科術語與擴充詞庫
  findExamples(text: string, limit: number): Promise<ExampleHit[]>;        // 原文裡有這串字的例句
  meta(): Promise<{ dataVersion: string; sources: Source[] }>;
}
```

- 所有查詢使用參數綁定，不拼接字串。
- `getEntries` 一律取完整詞條：每個詞條讀 `entry_doc` 一列，對應華語（獨立來源）另查一次。要不要只回摘要由工具決定。
- 找詞條與讀內容寫在同一次往返裡：正式環境的機房離資料庫遠時，一次往返要幾十到一百多毫秒，比查詢本身（不到 1 毫秒）久得多。直接查得到的詞只要一次往返。
- 來源資料（`meta`）附在第一次查詢裡一起讀，之後留在記憶體。所以工具先查資料，再呼叫 `meta`。
- 查詢邏輯寫在 `src/store/sql-store.ts`，D1 與 SQLite 檔共用，差別只在執行查詢的 `SqlRunner`。

## 4. 記憶體詞表

`build/lexicon.json` 在建置時產生、打包進程式，第一次有工具用到時載入一次。`taigi_search`、說明頁與登入都用不到。內容：

- 音節總表：2,442 個帶調音節的數字調寫法（去調後 872 個），載入時拆成聲母、母音、鼻化、韻尾。
- 每個教育部詞條：編號、詞目、類型排序值、常用度、分類、各讀法（拼音原文、種類、文白註記、漢字說明、音節序號）、對應華語、釋義、異用字。
- 俗寫對照表（含旗標與目標詞條編號）。
- 漢字標音用的常用讀音：272 個詞目，例句裡最常用的不是第一個讀音（「人」多半唸 lâng）。
- 漢字標音時在句子裡拆開來看的詞目（`apart`）：31 個，例句多半不唸成那個詞（「有通食」的「有通」唸 ū thang）。
- 辭典沒收、整個詞的唸法和逐段標的不同的詞（`whole`）：1,970 個，存成文字，第一次標音才建索引。
- 連續單字檢查用的統計（`singles`）：每個單字詞目在例句裡單獨成詞幾次；一到三個字的詞目在例句裡前後各接過哪些字（存成文字，用到哪個詞才讀那一行）；例句裡就這樣寫、聲音卻剛好像別的詞的片段。
- 拼出來的寫法例句也這樣講的華語詞（`spoken`），以及要不要排在辭典的詞條前面（是不是 → 是毋是）。
- 單字借音檢查用的統計（`borrowed`）：單字對照表；表裡用到的字單獨成詞時，前後各接什麼字、各幾次；例句就這樣寫、規則卻會誤報的地方。
- 整段檢查直接認得的其他辭典的詞（`elsewhere`），以及其他辭典的寫法對到哪個教育部詞條（`proper`），見 [02-data.md](02-data.md) 第 5 節「換成正字」。
- `scan` 模式也檢查的異用字與單字借音寫法（`spelled`）：華語文字與例句裡會出現的，建置時已經去掉。

索引：詞目、異用字、對應華語 → 詞條；讀法依音節數分組，供整詞比對。每一種都等第一次用到才建（`src/core/lexicon.ts`），標音不會去建以音找字的，反過來也是。

大小：5.3 MB，壓縮後 1.9 MB（實測）。含對應華語與釋義，是為了意思提示與正字檢查的華語反查，也讓這兩個工具列出候選時不必讀資料庫。

華語斷詞用 JavaScript 執行環境內建的 `Intl.Segmenter`（背後是 ICU 的詞典），不佔打包大小，也不必載入詞庫。已在 Workers 的本機執行環境（workerd，2026-12-27 版）實測可用，2,882 句的斷詞結果與 Node 完全相同。執行環境沒有這項功能時，程式當作沒有跨詞，不會出錯。

學科術語對譯與擴充詞庫另外放在 `build/extended.tsv`，只供以音找字使用：56,801 個詞（與教育部詞條相同的不放；漢字與讀音都相同的併成一筆；漢字是正字，原書寫法不同的另外存），3.2 MB。和教育部詞表分開，不會影響教育部候選的排序；`INCLUDE_EXTENDED=0` 時沒有這個檔。一行一個詞（格式見 `src/core/extended.ts`），載入時只記每一行的位置與讀音，用到哪個詞才讀那一行；解析成物件的話要多佔 24 MB。

載入時間與佔用的記憶體（`npm run measure`，開發容器，2027-01-02）：第一次標音約 0.07 秒、第一次以音找字約 0.15 秒；詞表 24 到 37 MB，看用到哪些索引；加上三個資料檔的文字 12 MB，各種呼叫都做過之後一共約 82 MB（Node；含協定與資料庫程式）。改之前是 0.19 秒、0.33 秒、116 MB，那時正式環境的兩份詞表都載入之後是 72 到 79 MB（`npm run stats`）。Workers 每個執行個體的記憶體上限是 128 MB。

另一個打包檔 `build/hanzi-pinyin.json`：漢字 → 華語拼音（第一個讀音帶聲調），建置時由華語拼音套件產生，涵蓋 CJK 基本區。

## 5. 執行環境

### 正式：Cloudflare Workers 加 D1

- 傳輸：MCP 的 Streamable HTTP，**無狀態**（不建立工作階段、不需要持久物件）。端點 `/mcp`。
- `/mcp` 要登入才能用，流程與程式庫見 [11-accounts.md](11-accounts.md)。部署步驟見 [10-deploy.md](10-deploy.md)。
- 所有請求都先進程式：正式網址以外的一律轉址；說明頁、隱私權說明與圖示也打包進程式（`build/site.json`，由 `src/pages.ts` 回傳），不用平台的靜態檔服務（P48）。
- 詞表以文字打包進程式（`#data/*`），每個執行個體在第一次用到時解析一次，不放在啟動階段（[09-decisions.md](09-decisions.md) 的 P43）。
- 主資料庫在亞太區，開啟唯讀複本；程式用 `withSession('first-unconstrained')` 讀離使用者最近的一份（D26）。
- 其他路徑：`/` 說明頁（連線方式、資料來源與授權）；`/privacy` 隱私權說明；`/en`、`/privacy-en` 是這兩頁的英文版；`/account` 看用量與刪除資料；`/healthz` 健康檢查（詞表、辭典資料庫、帳號資料庫各實際用一次，回程式與資料的版本；有問題回 503 並指出是哪一部分，P50）；`/share.png` 社群分享時的預覽圖（原稿 `scripts/share/share.html`）；`/icon.png` 給 MCP 目錄用的圖示（由 `favicon.svg` 轉成 512×512）。登入用的路徑見 11-accounts。
- 跨來源請求：允許任何來源對 `/mcp` 與登入端點發出請求；憑證由呼叫端帶在標頭裡，不靠 Cookie。
- 工具不發出任何對外請求。只有登入流程會連到 Google，以及讀取 AI 工具公開的身分文件。

### 本機

`node src/stdio.ts` 啟動 stdio 傳輸，讀 `build/taigi.sqlite`（可用環境變數 `TAIGI_DATABASE` 指定其他位置）。提供給想自己跑、或想離線使用的人。`npm run stdio` 做同一件事，但 npm 會先在標準輸出印一行訊息，AI 工具的設定請直接用 `node`。

### 套件（2026-12-30 查到的狀況，動手前請重新確認）

| 套件 | 版本 | 備註 |
|---|---|---|
| `@modelcontextprotocol/server` | 2.6.0 | 新一代伺服器套件。匯出 `McpServer`、`createMcpHandler(factory, options)`（預設無狀態）、`WebStandardStreamableHTTPServerTransport`；stdio 在 `@modelcontextprotocol/server/stdio`。需要 Node 20 以上 |
| `@modelcontextprotocol/sdk` | 1.32.3 | 上一代套件，仍在維護 |
| `@cloudflare/workers-oauth-provider` | 1.5.0 | MIT，沒有其他相依套件。核發與檢查登入憑證 |
| `agents`（Cloudflare） | 0.38.1 | `agents/mcp/server` 匯出 `createMcpHandler`（無狀態，選項含 `route`、`corsOptions`）；需另外安裝 `@modelcontextprotocol/server` |
| `wrangler` | 4.177.0 | 需要 Node 22.19 以上 |
| `zod` | 4.6.7 | 輸入與輸出的結構定義 |
| `vitest` | 5.1.2 | |
| `@cloudflare/vitest-pool-workers` | 0.23.0 | **不使用**：需要 vitest 4，與本專案的 5 不相容。改用 `wrangler` 內建的 `createTestHarness()` 在 Workers 執行環境裡跑測試 |
| `typescript` | 7.1.2 | `typescript-eslint` 尚不支援，程式碼檢查改用 `@biomejs/biome` |
| `pinyin-pro` | 3.29.5 | MIT。只在建置時使用 |
| `better-sqlite3` | 13.2.0 | 建置與測試用；也可以改用 Node 內建的 SQLite 模組 |

2026-12-30 已對照官方文件並實際跑過最小伺服器。選定的寫法（[09-decisions.md](09-decisions.md) 的 D17、D18）：

- 一個 `createServer()` 工廠函式建立伺服器並註冊工具。HTTP 用 `createMcpHandler(createServer)`，本機用 `serveStdio(createServer)`。每個請求建一個新的伺服器實例，無狀態；資料庫連線等共用的東西放在工廠外面。
- `createMcpHandler` 本身不檢查 `Host` 與 `Origin`，也不處理路由與跨來源標頭，由 `src/worker.ts` 處理。
- 不使用 `agents`。資料庫用 Node 內建的 `node:sqlite`，不用 `better-sqlite3`。
- 官方文件：伺服器架設 `https://ts.sdk.modelcontextprotocol.io/v2/serving/http`、測試 `https://ts.sdk.modelcontextprotocol.io/v2/testing.html`。

## 6. 額度與預算

免費方案的限制（2026-12 查到；上線前重新確認）：

| 項目 | 限制 |
|---|---|
| Workers 請求數 | 每日 100,000 |
| Workers 運算時間 | 每次請求 10 毫秒 |
| D1 讀取列數 | 每日 5,000,000（2026-09-01 起強制執行） |
| D1 單一資料庫大小 | 500 MB |
| Worker 打包大小 | 未壓縮 64 MiB（沒有壓縮後的大小限制） |
| Worker 啟動時間 | 1 秒 |

每個工具的設計預算：

| 工具 | 資料庫讀取列數（上限） | 記憶體運算 |
|---|---|---|
| `taigi_lookup` | 200；漢字查不到時另外找例句，至多 3,000（逐一算過每個字組，最多的「代誌」是 2,628；短語裡有否定詞時可能再找一次）。8 個字以內的華語說法再拆開來找，抽 779 句最多 859。往返最多 15 次，其中有幾次同時送出；更長的整句不拆，平均 69 列、6 次（P119） | 幾乎沒有 |
| `taigi_search` | 3,000（刻意把最常見的字組接成 50 個字來查，最多 2,303；一般整句話平均 346），至多 5 次往返 | 幾乎沒有 |
| `taigi_convert`（拼音） | 0 | 與文字長度成正比 |
| `taigi_convert`（漢字標音） | 0 | 與文字長度成正比 |
| `taigi_sound_match` | 200（只取回傳的詞條）；漢字不在對照表與詞目裡時另外找例句，同上 | 一次整詞比對 |
| `taigi_check_text` | 400（只取回報的詞條） | 與文字長度成正比 |

以平均每次 300 列計，每日讀取額度可支撐約 16,000 次呼叫。

### 運算時間是最大的風險

免費方案每次請求只有 10 毫秒運算時間，而「以音找字」要掃三萬多個讀法，多詞切分還要做很多次。對策：

1. 預先算好「查詢音節 → 872 種辭典音節」的距離表，整詞比對只做查表與加總。
2. 切分時，每個「起點加長度」的片段只比對一次，結果快取在該次請求內。
3. 查詢長度上限 12 個音節。
4. `taigi_check_text` 的第 4 層（以音找字）每次呼叫最多處理 50 個未知片段，超過的標示為未檢查。

M3 的本機量測顯示，長查詢與正字檢查超過 10 毫秒（數字見 [09-decisions.md](09-decisions.md) 的 M3 紀錄），匯入資料也超過免費方案每日的寫入量，所以要用付費方案（每月 5 美元）。`wrangler.jsonc` 把單次請求的運算時間上限設為 10 秒，防止失控。不要為了擠進免費額度而犧牲比對品質。

## 7. 隱私與紀錄

- **不記錄內容。** 查詢字串、送來檢查的文字、回傳內容都不寫入任何紀錄。錯誤紀錄只記錯誤類型與工具名稱。
- **匿名次數**：每個工具被呼叫幾次、成功或失敗、內部錯誤的類型、輸入長度的區間、花的時間的區間，以及登入成功或失敗。Workers 的時鐘只在等外部回應時前進，每次呼叫開頭送出的用量紀錄幾乎都最後才回來，所以量得到整次呼叫；最後一次等待之後的運算不會算進去。不記 IP、不記使用者代理字串的完整內容。
- **帳號用量**：每個帳號每天的次數與點數，不含用了哪個工具。和匿名次數是分開的兩份，無法互相對照（[11-accounts.md](11-accounts.md) 第 3 節）。
- 平台的請求紀錄（含來源 IP 與標頭）全部關閉（`wrangler.jsonc` 的 `observability`）。
- `/privacy` 要把以上寫清楚；改了保存的資料，就要一起改。

## 8. 流量限制

- 登入後依帳號：每分鐘 120 點、每天 5,000 點，理由與估算見 [11-accounts.md](11-accounts.md) 第 4 節。
- 每分鐘的連線次數：登入後每個帳號 600 次，登入前每個來源 300 次（其中登入的每一個步驟 30 次），用 Cloudflare Workers 的 Rate Limiting 綁定。長的請求算多次：每 20 KB 多算一次；一個請求裡有很多則訊息時，有幾則算幾次。計數的服務本身故障時放行。
- 登入相關的網址不必登入就能送，所以只收 24 KB 以內、50 個欄位以內的表單，在交給登入程式庫之前就擋（`src/limits.ts`，P83）。
- 沒有登入的人造成的寫入一律進 D1，不進 KV（`src/account/login-store.ts`）。KV 的費用不在 Cloudflare 的花費上限內。
- 整個服務一天的點數特別大時，每個帳號的上限自動調低，費用不會隨帳號數無限增加，一般人仍然能用。
- 每分鐘的計數是各節點分開的近似值，只用來擋濫用；每日用量是準確的。請求數與運算時間的花費上限在 Cloudflare 後台設定（[10-deploy.md](10-deploy.md)）。
- 超過連線次數時回 HTTP 429；超過點數時由工具回一句中文，AI 可以直接轉告使用者。
- IP 只用於當下的限流判斷，不保存。
- 輸入長度上限見 [05-tools.md](05-tools.md)；HTTP 請求本體上限 2 MB（P27），超過回 413 與中文說明。

## 9. 版本與資料更新

- 伺服器版本遵循語意化版本。工具的輸入輸出欄位只增不減；必須移除或改名時升主版號。
- 資料版本獨立標示（`meta.data_version`），格式 `來源代號@版本`。
- 更新教育部資料的流程：執行 `scripts/update-moe.sh` 取得新快照 → 重跑建置 → 比對 `build/report.json` 與前一版的差異（新增、刪除、改動的詞條）→ 重跑對照表檢查與全部測試（詞條編號若有變動，題庫要重新產生）→ 匯入新的 D1 資料庫 → 切換綁定。舊資料庫保留一版以便回復。建議每季更新一次；官網「改版修訂」頁會公告用字與音讀的修訂。

## 10. 設定值

| 名稱 | 用途 | 預設 |
|---|---|---|
| `ENTRY_URL_TEMPLATE` | 詞條網址樣板 | `https://sutian.moe.edu.tw/zh-hant/su/{id}/` |
| `INCLUDE_MANDARIN_GLOSS` | 建置時是否納入對應華語 | 開 |
| `INCLUDE_EXTENDED` | 建置時是否納入擴充詞庫 | M2 起開 |
| `wrangler.jsonc` 的 `ratelimits` | 每分鐘的上限：登入前的連線次數、點數、登入後的連線次數、開始登入、無效憑證 | 300、120、600、30、300 |
| `src/account/accounts.ts` 的 `DAILY_LIMIT` | 每天的點數上限 | 5,000 |
| 同上的 `BUSY_LIMITS` | 整個服務的合計到多少時，每個帳號的上限降為多少 | 50,000 → 500；100,000 → 100 |
| 同上的 `DAILY_LOGINS` | 每個帳號每天登入與換發憑證的次數 | 200 |
| 同上的 `PER_MINUTE` | 整個服務每分鐘的上限：開始登入、登記 AI 工具、換發憑證 | 150、50、50 |
| `PUBLIC_ORIGIN` | 正式網址。登入憑證綁定它 | `https://taigi.taiwandreamer.com.tw` |
| `GOOGLE_CLIENT_ID` | Google 登入的用戶端編號，不是密鑰 | |
| `GOOGLE_CLIENT_SECRET`、`ACCOUNT_KEY` | 密鑰，只存在 Cloudflare | |

密鑰不放進程式或版本庫，設定方式見 [10-deploy.md](10-deploy.md)。
