# 開發代理工作守則

這個專案是一個公開、唯讀的 MCP 伺服器，用 Google 帳號登入後就能使用，讓 AI 工具查詢與核對台語正字。開工前先讀 `README.md`，再依序讀 `docs/01` 到 `docs/14`。規格與你的判斷衝突時，以規格為準；規格有錯或不可行，先在 `docs/09-decisions.md` 記下問題與你的處理方式，再動手。

## 不可違反的規則

0. **教育部資料以官方檔為準。** 主資料是 `data/sources/moe-official/kautian.ods`，詞條編號用官方的詞目編號。網路上的舊版轉檔資料編號不同，不要混用。
1. **不改寫辭典文字。** 教育部辭典採「禁止改作」授權。詞目、拼音、釋義、例句、華語翻譯一律逐字保存、逐字回傳。可以做的只有：轉換檔案格式、建立索引與查詢用的鍵、擷取片段。不可以做：改寫、摘要、翻譯、合併不同來源的釋義、修正你認為的錯字。發現資料錯誤時記錄在 `data/sources/ERRATA.md`，不要改資料。其他辭典的漢字顯示成教育部的正字時，原書的寫法照存，回傳時註明（D40）。
2. **每筆回傳都帶出處。** 回傳的每個詞條必須帶來源名稱、授權、連結。
   **文讀、白讀的註記不可丟。** 官方資料在讀音上標的【文】【白】【俗】要保存，每個讀音回傳時都要帶，顯示時要標出來。
3. **來源分層，不混在一起。** 每列資料都有 `source_id`。教育部的權威在用字，不在詞彙（D40）：漢字怎麼寫以教育部為準；有沒有這個詞，其他辭典有收就算有，直接用、標明出自哪本辭典，不說成次等的寫法，也不用教育部的字自己拼一個詞代替。同音同義、只是用字不同的，直接給正字。正字只能從教育部的資料來，其他辭典的寫法不得說成教育部的。教育部學科術語對譯（`moe-terms`）是教育部的寫法，但不是辭典詞目：標示為「教育部學科術語對譯，不是辭典詞目」，不得當成辭典詞條，正字檢查也不用它。
4. **不納入非商業授權的資料。** 台日大辭典、Maryknoll、Embree、甘字典都不可使用，連測試資料也不行。
5. **不使用「臺灣主權 AI 訓練語料庫」版本的辭典資料。** 它附帶額外使用條款。
6. **正字檢查只提建議。** `taigi_check_text` 不回傳改好的全文，不更動時間碼。
7. **伺服器不留使用者內容。** 不記錄查詢內容與送來檢查的文字，只記匿名次數與每個帳號每天的次數（不含用了哪個工具）。不保存電子郵件、姓名、IP，也不儲存任何使用者的個人用字表。帳號資料的範圍見 `docs/11-accounts.md` 第 3 節，要增加任何一項，先問維護者，並同時改 `site/privacy.html` 與英文版 `site/privacy-en.html`。
8. **查詢不對外連線。** 五個工具執行期間不抓取任何外部網址，資料在建置時備妥。只有登入流程會連到 Google，以及讀取 AI 工具公開的身分文件。
9. **沒有語音功能。** 不要加入任何聲音輸入、語音辨識相關的程式或相依套件。

## 工作方式

- 語言：規格文件用繁體中文；程式的識別字用英文，註解中英文皆可；面向使用者的文字（工具說明、錯誤訊息、回傳內容、說明頁）用繁體中文。說明頁與隱私權說明另有英文版（`site/en.html`、`site/privacy-en.html`），改中文版時要一起改；辭典的釋義照放中文，不翻譯。
- 提交訊息與版本庫內的任何檔案都不要寫模型名稱。
- `reference/` 是可執行的規格：改寫成 TypeScript 時，行為要與它一致，成績不得低於 `docs/08-testing.md` 的門檻。常數表以 `reference/match.py` 為準。
- 一次做一個里程碑，依 `docs/07-roadmap.md` 的順序；每個工作項目完成時跑過對應的驗收條件。
- 套件的用法以當下的官方文件為準。`docs/06-architecture.md` 記的是 2026-12-30 查到的版本與介面，動手前先確認是否仍然正確。
- 部署、合併到 `main`、授權與隱私的決定，動手前須經維護者同意，每次都要問。需要維護者本人處理的事列在 `docs/07-roadmap.md` 文末，不要自行假設或代為決定。

## 指令

來源檔與參考實作：

```bash
./scripts/fetch-sources.sh          # 下載並核對 ChhoeTaigi 來源檔（教育部官方檔已在版本庫內）
./scripts/update-moe.sh             # 更新教育部官方檔快照（只在要更新資料時執行）
python3 reference/validate_seed.py  # 檢查俗寫對照表
python3 reference/check.py          # 正字檢查題庫
python3 reference/eval.py           # 以音找字評測（約 1 到 2 分鐘）
python3 reference/make_golden.py    # 對照表有異動時，重新產生以音找字題庫
```

正式程式（Node 22.19 以上，直接執行 TypeScript，不需編譯）：

```bash
npm run data:build                  # 來源檔 → build/taigi.sqlite 與 build/report.json
node src/stdio.ts                   # 本機伺服器（stdio）；npm run stdio 會多印一行到標準輸出，不適合給 AI 工具用
npm run lint                        # 程式碼檢查（Biome）
npm run typecheck                   # 型別檢查
npm test                            # 全部測試（本機版與雲端版）；要先跑過 data:build
npm run test:worker                 # 只跑雲端版：本機的 Workers 執行環境加模擬的 D1
npm run data:d1                     # build/taigi.sqlite → build/d1.sql，供匯入 D1
npm run data:check -- --local       # 核對 D1 的筆數與建置報告一致；正式環境用 --remote
npm run dev                         # 在本機模擬雲端版（要先匯入資料，見 docs/10-deploy.md）
npm run deploy                      # 部署，之後自動檢查線上的服務。部署前須經維護者同意
node scripts/check-live.ts          # 從外面檢查正式服務（GitHub 每小時也會跑）
node scripts/check-moe.ts           # 比對教育部官方檔有沒有更新（GitHub 每月也會跑）
npm run measure                     # 量尺：每種呼叫第一次花多久、載入什麼、留住多少記憶體（docs/08-testing.md「預算」）
npm run stats                       # 正式服務的統計：花多久、佔多少記憶體、匿名次數（docs/10-deploy.md「看效能」）
npm run score                       # 成績單：以音找字與整段檢查的全部數字，和基線比較（docs/12-optimization.md）
npm run exam:coverage               # 用法總考：五個工具的每一種用法，和基線比較（docs/14-coverage.md）
AI_MODEL=模型 npm run test:ai -- 提交 提交   # AI 實測：兩個版本各跑 8 輪再比平均（docs/08-testing.md 第 6 節）；會用到 AI 的額度
```
