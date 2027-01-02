# 10 部署

把服務放到 Cloudflare 的步驟。開發代理可以代為執行，但每次部署前須經維護者同意。

## 事前準備

- Cloudflare 帳號，啟用 **Workers Paid**（每月 5 美元）。免費方案不夠用，原因見 [09-decisions.md](09-decisions.md) 的 V6、V11。
- 已照 [README](../README.md) 下載來源檔並執行 `npm ci`。

登入（會開瀏覽器授權，憑證只存在你的電腦上，不進版本庫）：

```bash
npx wrangler login
```

在容器或遠端機器上，加 `--device`：會印出網址與代碼，在自己的瀏覽器輸入並同意即可，5 分鐘內有效。只需要這幾項權限：

```bash
npx wrangler login --device --scopes account:read user:read zone:read workers_scripts:write workers_routes:write workers_kv:write d1:write
```

用完執行 `npx wrangler logout`。

## 第一次部署

1. 建置資料與頁面。頁面的樣板在 `site/`，聯絡信箱寫在 `site/` 與 `src/account/pages.ts`。

   ```bash
   npm run data:build
   ```

   ```bash
   npm run data:d1
   ```

2. 建立資料庫。把印出來的 `database_id` 填進 `wrangler.jsonc`。這個編號不是密鑰，可以放進版本庫。

   ```bash
   npx wrangler d1 create taigi-sutian --location apac
   ```

   到後台該資料庫的 Settings 開啟 **Read Replication**（不另外收費）。沒有開的話，服務一樣正常，但離亞洲遠的使用者會比較慢。

3. 匯入資料（約 65 MB，寫入約 189 萬列；付費方案每月含 5,000 萬列）。匯入期間資料庫可能無法查詢。

   ```bash
   npx wrangler d1 execute DB --remote --file build/d1.sql
   ```

4. 核對筆數。每個資料表都要和 `build/report.json` 一致。

   ```bash
   npm run data:check -- --remote
   ```

5. 建立帳號資料庫與存放登入憑證的 KV，把印出來的兩個編號填進 `wrangler.jsonc`。帳號資料庫放在美國西岸：Claude 與 ChatGPT 的伺服器多半在美國，每次呼叫都要寫一筆。

   ```bash
   npx wrangler d1 create taigi-accounts --location wnam
   ```

   ```bash
   npx wrangler kv namespace create OAUTH_KV
   ```

   ```bash
   npx wrangler d1 migrations apply ACCOUNTS --remote
   ```

6. 照 [11-accounts.md](11-accounts.md) 第 7 節建立 Google 登入，把 Client ID 填進 `wrangler.jsonc`。

7. 存兩個密鑰。第一個是帳號代碼用的，產生後直接存進去，不會顯示出來；**只在第一次部署時做**，之後換掉它，所有人都會變成新帳號：

   ```bash
   openssl rand -base64 32 | npx wrangler secret put ACCOUNT_KEY
   ```

   第二個是 Google 的 Client secret。在 Cloudflare 後台打開 `taigi-sutian-mcp` → Settings → Variables and Secrets，新增類型為 **Secret** 的 `GOOGLE_CLIENT_SECRET`。

8. 部署。這個指令會先檢查設定有沒有填好，部署後再檢查線上的服務。

   ```bash
   npm run deploy
   ```

9. 做下一節的「防癱瘓與額外費用的設定」。

## 防癱瘓與額外費用的設定

程式已經擋下能擋的部分（[11-accounts.md](11-accounts.md) 第 4 節）。剩下「單純的大量請求」要靠後台：

1. **花費上限**：Billing → Spend Management → Workers 那一列的 **Edit the spending limit** → 填每月金額 → Save limit（[官方說明](https://developers.cloudflare.com/workers/platform/spend-management/)）。
   - 只算超出內含額度的**請求數與運算時間**，不含 KV 等其他產品。必須大於 0。依自己能承受的金額設。
   - 到了上限，新的請求會被拒絕（錯誤 1103）而且不計費，下一個計費週期恢復；也可以自己調高。生效不是立即的，帳單可能略為超過。
   - **上限是整個 Cloudflare 帳號共用**，不能只設給這個服務。用量加在一起，到了上限，帳號裡其他 Worker 也會一起停。介意的話，把本服務放在另一個 Cloudflare 帳號（多一份每月 5 美元）。
   - 說明頁也要經過程式（舊網址才能轉址），所以會一起停。
2. **花費通知**：同一頁設定寄信通知，金額設得比上限低，才來得及處理。通知只提醒，不會擋。
3. **依來源限制次數的防火牆規則**：打開入口網域 → Security → Security rules → 新增 Rate limiting rule。免費方案有一條，固定每 10 秒計算、擋 10 秒（[官方說明](https://developers.cloudflare.com/waf/rate-limiting-rules/)）。
   - 條件：讓所有路徑都符合（URI Path starts with `/`）。依 IP 計算，10 秒 300 次，動作 Block。
   - 免費方案的條件不能指定主機名稱，所以整個網域都會套用。正常瀏覽到不了 10 秒 300 次。
   - 被這條規則擋下的請求不會進到程式，不產生請求費。設定後用「部署後檢查」的方法確認：連續送很多次時，回應要變成 Cloudflare 的錯誤頁。
   - 已經用掉這一條額度的話，看現有的規則能不能涵蓋。

### 被攻擊時

依狀況選一個，由輕到重：

| 狀況 | 處理 |
|---|---|
| 少數帳號用量異常 | 停用那個帳號（「管理帳號」一節） |
| 登入頁一直顯示「現在登入的人太多」（每分鐘 150 次用完了；已經登入的人不受影響） | 新增 Custom rule：URI Path equals `/authorize`，動作 **Managed Challenge**。只有瀏覽器會開這個網址，AI 工具不受影響 |
| 請求數暴增、快到花費上限 | 把限制次數的規則調嚴 |
| 還是擋不住 | 後台打開 `taigi-sutian-mcp` → Settings → Domains & Routes，停用兩個網址。請求不再進到程式，費用立即停止，其他服務不受影響；重新部署就恢復 |

## 部署後檢查

`npm run deploy` 做完會自動檢查一次（`scripts/check-live.ts --deployed`）：先等一分鐘，因為新版同步到各地之前，同一個網址可能一下子是新版、一下子是舊版；再核對線上的程式版本、資料版本、詞表與兩個資料庫（`/healthz`）、說明頁、隱私頁、帳號頁、登入設定、未登入時的 `/mcp`（401）與舊網址轉址。有一項不對，指令就以失敗結束。

要登入才能做的，另外檢查：

- 從兩種以上的 AI 工具照說明頁的步驟連線、登入，問「毋通怎麼唸」。
- 用部署**之前**就連著的 AI 工具，不重新連線，五個工具各呼叫一次。它拿的是舊的輸出結構，回傳不相容時會在這裡出錯。
- 到 `/account` 登入，看得到剛才的次數。
- 後台的 CPU 時間：`taigi_sound_match` 查 12 個音節、`taigi_check_text` 查 300,000 字，結果填進 `09-decisions.md`。
- 後台確認沒有開啟請求紀錄（Workers Logs、Logpush）。
- 限流：同一條連線連續送 400 次，後面約 100 次應該是 429。要用同一條連線，因為限流依來源位址計數。

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' 'https://taigi.taiwandreamer.com.tw/healthz?[1-400]' | sort | uniq -c
  ```

## 監控

GitHub 每小時從外面檢查一次正式服務（`.github/workflows/monitor.yml`，每小時的 23 分）。項目和部署後檢查相同，但不核對版本，因為版本庫可能比線上新。

- 每一項失敗後，隔 20 秒、60 秒各再試一次，還是不行才算故障。
- 故障時開一則標籤為「線上監控」的 issue，指派給專案擁有者，GitHub 會依個人的通知設定寄信或推播。已經有一則開著就不重複開；恢復後自動關閉。
- 檢查不登入、不送任何查詢內容，不碰任何使用者的資料。`/healthz` 由伺服器自己用對照表的第一列查一次辭典資料庫，再讀一列帳號資料庫（P50）。所以查得出「服務停了、詞表載不起來、辭典資料庫或帳號資料庫不能用、登入設定壞了」，issue 裡會寫是哪一部分；查不出「某個工具的答案不對」。
- GitHub 的排程可能延後幾分鐘到幾十分鐘，忙的時候也可能跳過一次。公開專案連續 60 天沒有任何更動，[排程會自動停用](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)，停了不會通知，要到 Actions 頁面重新啟用。所以滿 45 天沒有新的提交時，監控會開一則標籤為「排程提醒」的 issue（`scripts/check-idle.sh`），合併任何一個更新就會重新起算、issue 自動關閉。

收到通知時，先在自己的電腦跑一次：

```bash
node scripts/check-live.ts
```

一樣失敗的話，看 [Cloudflare 的狀態頁](https://www.cloudflarestatus.com/)是不是平台的問題，再看後台有沒有碰到花費上限（錯誤 1103）。剛部署過就照下面「回復」一節退回上一版。

## 掛在自己的網域

`*.workers.dev` 可以直接用，但 Cloudflare 建議正式服務用自己的網域，而且 `workers.dev` 上的 Browser Integrity Check 關不掉，會擋下一些程式預設的 User-Agent（錯誤 1010）。

依網域的狀況選一種，三種都不用另外付費。

### 網域已經在這個 Cloudflare 帳號裡

最簡單。部署時會自動建立 DNS 紀錄與憑證（本專案的舊網址用這一種）：

```jsonc
"workers_dev": false,
"routes": [{ "pattern": "taigi.example.com", "custom_domain": true }],
```

第一次部署前先在後台確認：這個主機名稱沒有現成的 CNAME 紀錄，網域既有的轉址規則與 Worker 路由（例如 `*/*`）不會攔到它。

### 網域在別處，但帳號裡有另一個網域

不必搬 DNS。把帳號裡的網域當成入口，用 Cloudflare for SaaS 的自訂主機名稱（免費方案含 100 個）。本專案的正式網址 `taigi.taiwandreamer.com.tw` 用這一種。下面用 `example.com` 代表帳號裡的網域：

1. 先照上一節，讓服務掛在帳號裡的網域（`taigi.example.com`）。
2. 後台打開 `example.com` → SSL/TLS → Custom Hostnames → **Add Custom Hostname**，填 `taigi.taiwandreamer.com.tw`，憑證的驗證方式（Certificate validation method）選 **HTTP**，其他保持預設。選 HTTP 的話，下一步的 CNAME 加好就會[自動驗證](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/security/certificate-management/issue-and-validate/validate-certificates/http/)；選 TXT 要再多加驗證紀錄。**已經有 Fallback Origin 的話不要改**，同一個網域上的其他服務可能正在用它。
3. 在原本的 DNS 供應商加一筆 CNAME，名稱 `taigi`、指向 `taigi.example.com`。後台的狀態變成 Active 就完成了，通常幾分鐘。
4. 路由 `taigi.taiwandreamer.com.tw/*` 已經寫在 `wrangler.jsonc`，部署時建立。只有這個主機名稱會進到本服務。

舊網址由程式轉到 `PUBLIC_ORIGIN`。登入憑證綁定網址，所以以後要換網址，所有人都要重新登入。

### 網域在別處，帳號裡沒有網域

要把整個網域的 DNS 搬到 Cloudflare（免費方案即可）；只搬子網域需要企業方案。搬移前先做這幾件事，漏掉會影響信箱與既有網站：

1. 抄下所有現有紀錄：網站（A、AAAA、CNAME）、信箱（MX）、寄件驗證（SPF、DKIM、DMARC）、各種服務的 TXT 驗證碼。Cloudflare 會自動掃描，但不保證找齊，要逐筆核對。
2. 如果 DNSSEC 是開的，先在註冊商關掉，等生效再換名稱伺服器。
3. 註冊商提供的轉址功能，搬走後會失效，要在 Cloudflare 用轉址規則重建。
4. 在 Cloudflare 補齊紀錄後，才到註冊商把名稱伺服器改過去。改完寄一封、收一封信確認。

### 共通設定

對這個主機名稱關閉 Browser Integrity Check（用設定規則，不要關整個網域）。不要開 Bot Fight Mode：它會擋下 AI 工具的連線，而且不能只排除一個主機名稱。

## 更新教育部資料

GitHub 每月 3 日比對一次官方檔（`.github/workflows/data-watch.yml`，`scripts/check-moe.ts`）。內容有變動時，開一則標籤為「資料更新」的 issue 指派給專案擁有者，列出哪些工作表、哪些詞目變了；版本庫的快照更新之後自動關閉。官方檔每天重新產生，位元組每次都不同，所以比的是內容。同一次檢查也看教育部學科術語的彙整檔有沒有換版（檔名帶版本日期，下載頁上的檔名和快照不同就是換了），換了一樣開 issue；更新步驟在 [02-data.md](02-data.md) 第 7 節，資料庫照下面的步驟換新的。

資料表的結構改變時（增減資料表或欄位），也照下面的步驟換新的資料庫。

1. 照 [06-architecture.md](06-architecture.md) 第 9 節取得新快照、重跑建置與全部測試。
2. 建立**新的**資料庫，名稱加上日期（例如 `taigi-sutian-20270401`），把 `wrangler.jsonc` 的 `database_name` 與 `database_id` 換成新的，再照上面第 3 到 5 步做。
3. 確認正常後，舊資料庫再留一版，以便回復。

詞表打包在程式裡，資料庫則是另外匯入，兩者必須是同一次建置的產物，所以更新時一定要一起換。

## 發布版本

每次上線都編一個版本，`/healthz` 會顯示，查問題時才知道線上跑的是哪一版。

1. 在要上線的提交裡改版本：`npm version 0.3.0 --no-git-tag-version`，再把 `src/mcp/server.ts` 的 `SERVER_INFO.version` 與 `server.json` 的 `version` 改成一樣（測試會核對）。修錯加第三個數字，有新功能或換資料加第二個。在 `CHANGELOG.md` 最上面加一節，寫用哪一版教育部資料、改了什麼；沒寫的話測試不會過。
2. 合併、部署，確認部署後檢查全部通過。
3. 跑一次 AI 實測（`docs/08-testing.md` 第 6 節），結果記在那一節的表裡。
4. 標籤與 Release 會自動發布（`.github/workflows/release.yml`）：合併後開始等，線上換成新版就發布，說明取自 `CHANGELOG.md`。50 分鐘內沒有部署，工作會失敗並通知合併的人；部署之後到 Actions 頁面按 Re-run jobs 即可。發布之後，同一個流程會把這一版登錄到 MCP 官方登錄處（[13-listing.md](13-listing.md) 第 2 節）。

## 回復

只改了程式時，退回上一版：

```bash
npx wrangler rollback
```

同時換過資料庫時，舊資料庫必須還在，否則平台會拒絕退回。比較保險的做法是切回上一版的版本庫內容（包含 `wrangler.jsonc` 的舊 `database_id`），重跑 `npm run data:build`，再執行 `npm run deploy`。

## 在本機模擬

不需要帳號，資料放在 `.wrangler/`（不進版本庫）：

```bash
npx wrangler d1 execute DB --local --file build/d1.sql
```

```bash
npx wrangler d1 migrations apply ACCOUNTS --local
```

在專案資料夾建立 `.dev.vars`（不進版本庫），把正式網址換成本機的。要測 Google 登入，再加上自己的 `GOOGLE_CLIENT_ID` 與 `GOOGLE_CLIENT_SECRET`，並在 Google 登記回呼網址 `http://localhost:8787/auth/google/callback`：

```
PUBLIC_ORIGIN=http://localhost:8787
ACCOUNT_KEY=local-only
```

```bash
npm run dev
```

## 管理帳號

每個帳號只有代碼，看不出是誰。使用者來信時，請對方附上 `/account` 頁面上的帳號代碼。

最近 7 天用量最高的帳號，以及被每日上限擋下的次數：

```bash
npx wrangler d1 execute ACCOUNTS --remote --command "SELECT account, MAX(points) AS highest_day, SUM(points) AS points, SUM(refused) AS refused FROM usage WHERE account <> '' AND day > date('now', '+8 hours', '-7 days') GROUP BY account ORDER BY highest_day DESC LIMIT 20"
```

調整一個帳號的每日上限（改成 `NULL` 就恢復預設）：

```bash
npx wrangler d1 execute ACCOUNTS --remote --command "UPDATE account SET daily_limit = 20000 WHERE code = '帳號代碼'"
```

停用（改成 `0` 就恢復）：

```bash
npx wrangler d1 execute ACCOUNTS --remote --command "UPDATE account SET disabled = 1 WHERE code = '帳號代碼'"
```

因為每分鐘上限被擋下的次數，在下一節的匿名次數裡：`outcome` 是 `limited`，`error` 是 `minute`（每分鐘）、`day`（每日）、`busy`（整個服務用量特別大）或 `disabled`（停用）。

整個服務每天的合計，記在代碼是空字串的那一列：

```bash
npx wrangler d1 execute ACCOUNTS --remote --command "SELECT day, calls, points FROM usage WHERE account = '' ORDER BY day DESC LIMIT 30"
```

平常就接近 50,000 點，表示使用的人變多了，不是攻擊：把 `src/account/accounts.ts` 的 `BUSY_LIMITS` 調高再部署。

## 看效能

```bash
export CLOUDFLARE_ACCOUNT_ID=帳號代號 CLOUDFLARE_API_TOKEN=金鑰
npm run stats        # 最近 7 天
npm run stats -- 1   # 最近 1 天
```

印出三張表：每種結果各幾次、花多久、佔多少記憶體；成功的請求依機房分；匿名次數。只讀不寫，金鑰只要「Account Analytics：Read」權限。

- 「運算」是真正在算的時間，「等待」是從收到到回完的時間，包括等資料庫與網路。
- 剛啟動的執行個體第一次用到詞表時，運算時間會多出載入的部分，看 P90 以上就看得出來。
- `clientDisconnected` 是對方先斷線。等待時間有三到五分鐘的，是 AI 工具把連線開著等通知。

## 看匿名次數

次數存在 Workers Analytics Engine 的 `taigi_sutian_counts`，保留三個月。登入的結果是 `login`，第二欄是 `ok`、`cancelled`（在同意頁按取消）、`declined`（在 Google 按取消）、`undecided`（送出時沒有按鈕的值）、`google`（Google 沒有確認，或 Google 那邊出錯）、`too_many`（這個帳號登入太多次）等。0.3.5 以前，前三種和 Google 出錯全都記成 `declined`，也包含沒有驗證過的請求，所以舊的數字看不出有多少人真的取消。每個執行個體每分鐘最多記 200 筆，被灌量時的數字會偏低。工具的第五欄是花的時間（毫秒）的區間，從 0.3.0 開始記，之前的是空的；看得出哪個工具慢，平台的統計分不出工具。`npm run stats` 的第三張表就是這些次數。要自己下條件時，用一個只有「Account Analytics：Read」權限的 API 權杖：

```bash
curl "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/analytics_engine/sql" -H "Authorization: Bearer $API_TOKEN" -d "SELECT blob1 AS tool, blob2 AS outcome, blob3 AS error, blob4 AS size, blob5 AS time, SUM(_sample_interval) AS calls FROM taigi_sutian_counts WHERE timestamp > NOW() - INTERVAL '30' DAY GROUP BY tool, outcome, error, size, time ORDER BY calls DESC"
```
