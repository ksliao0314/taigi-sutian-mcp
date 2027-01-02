# 13 登錄到 MCP 目錄

讓不知道這個網址的人，也能在 AI 工具的目錄裡找到這個服務。各平台的規定是 2027-01-01 從官方文件查到的，送件前再看一次第 4 節的連結。

## 1. 順序與現況

| 平台 | 誰動手 | 現況 |
|---|---|---|
| MCP 官方登錄處（MCP Registry） | 自動，發版時由 GitHub 登錄 | 已登錄（2027-01-01），之後每次發版自動更新 |
| Claude 連接器目錄 | 維護者用自己的 Claude 帳號送件 | 已核准並發布（2027-01-02，標示為社群連接器）：<https://claude.ai/directory/connectors/taigi-dictionary>。網址永久不變 |
| ChatGPT 的目錄 | 還沒決定 | 先看前兩個的用量。缺什麼見第 5 節 |

## 2. MCP 官方登錄處

這是給其他目錄抓資料用的總表，不審查內容，免費，目前是預覽版，資料可能重置。

- 登錄的資料在 `server.json`。名稱是 `io.github.ksliao0314/taigi-sutian-mcp`，前半段代表 GitHub 帳號，登錄處只認這個帳號的專案。**名稱不要改**，改了就是另一筆。
- 合併到 `main`、部署上線之後，`release.yml` 先發布 Release，再登錄。身分由 GitHub 當場證明，沒有密鑰要保管。
- 登錄過的版本不能改內容。要改說明或網址，就要跟著發一個新版本。測試會核對 `server.json` 的版本、網址與圖示。
- 登錄失敗時，到 Actions 頁面按 Re-run failed jobs。紀錄裡的 `inconclusive` 是對方的選用檢查逾時，不影響登錄，第一次登錄時就有三則。
- 換新版的登錄工具：改 `release.yml` 裡的版本與雜湊值，雜湊值在該版的 `registry_版本_checksums.txt`。

在自己的電腦檢查 `server.json`（[工具的安裝方式](https://modelcontextprotocol.io/registry/quickstart)）：

```bash
mcp-publisher validate server.json --offline
```

查登錄結果：

```bash
curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.ksliao0314/taigi-sutian-mcp"
```

撤下（先拿掉 `release.yml` 的 `registry` 工作，不然下次合併會因為版本已撤下而失敗）。撤下後查不到，但紀錄會留著：

```bash
mcp-publisher login github
```

```bash
mcp-publisher status --status deleted --all-versions --message "No longer listed" io.github.ksliao0314/taigi-sutian-mcp
```

## 3. Claude 連接器目錄

### 送件前

- Claude 付費方案（Pro、Max、Ultra、Team、Enterprise）。免費帳號不能送。Team 與 Enterprise 由 Owner 送。
- `/en`、`/privacy-en`、`/icon.png` 都已經上線。
- 用要送件的帳號接上這個服務，把第 4 步的五個問題各問一次。
- 草稿只留在開著的分頁裡，**送出前不要關掉**。測試工具時另開分頁。

到 [claude.ai/directory/manage](https://claude.ai/directory/manage)，選 Submit new，再選 MCP connector。下面是 2027-01-02 送出時實際看到的七步（官方文件寫的是十步），英文可以直接貼上。

### 第 1、2 步 連線、驗證與工具

```
https://taigi.taiwandreamer.com.tw/mcp
```

- URL 設定：所有人都使用相同的 URL。
- 驗證要求：一律需要。OAuth 用戶端：用戶端 ID 中繼資料文件（CIMD）。這兩項系統會自動偵測，不用改。服務也支援自動登記（DCR）。Client ID、Client Secret 有出現的話留空。
- 自動連接：要上架並取得「已驗證」之後才能設定，跳過。管理員設定指南：留空。
- 工具自動讀取，不用填。應該看到五個工具，全部歸在唯讀，沒有缺標題或標註的警告。

### 第 3 步 上架資訊

Server name（上限 100 字）：

```
Taigi Dictionary (台語正字查詢)
```

One-liner（上限 200 字）：

```
Look up Taiwanese (Taigi) words, find the standard characters for sound-alike spellings, and check your text against the dictionary published by Taiwan's Ministry of Education.
```

Description（上限 2,000 字）：

```
AI tools often write Taiwanese (Taigi, also called Taiwanese Hokkien) with characters that only sound right. This connector lets Claude check the words against the Taiwanese dictionary published by Taiwan's Ministry of Education, 《臺灣台語常用詞辭典》, so it can use the standard characters and show the romanization and the source.

What it does:
- Look up a word by its characters or romanization: readings, definitions, examples, synonyms. Literary and colloquial readings are marked as in the dictionary.
- Find the Taiwanese word for a Mandarin word.
- Find the standard characters for something written by sound. For example, 母湯 should be 毋通 (m̄-thang, "don't").
- Check a passage or subtitles and list suggestions. It never changes your text.
- Convert between Tâi-lô, Pe̍h-ōe-jī and tone numbers, and add romanization to characters.

Good to know:
- Dictionary text comes back in Chinese, exactly as published, with a link to the source entry.
- Words the Ministry's dictionary does not have may come from other openly licensed dictionaries. Each one names its source, and characters follow the Ministry's standard.
- Matching by sound is approximate, so please review the suggestions. Results for song lyrics are for reference only.
- It does not translate whole sentences or handle audio.

Free to use. Sign in with a Google account, which is only used to count usage. What you look up and the text you check are never stored.

This is an independent, open-source project. It is not affiliated with or endorsed by the Ministry of Education. Dictionary content is copyright of the Ministry of Education and used under CC BY-ND 3.0 TW.
```

作者：姓名或名稱，加一個網址，由維護者決定。它列在上架資訊裡，很可能公開顯示。

類別（1 到 5 個）：送出時選的是 Education。

| 欄位 | 填 |
|---|---|
| Documentation URL | `https://taigi.taiwandreamer.com.tw/en` |
| Privacy policy URL | `https://taigi.taiwandreamer.com.tw/privacy-en` |
| Support contact | `liao@taiwandreamer.com.tw` |
| Icon | `site/icon.png`（512×512）；要填網址就用 `https://taigi.taiwandreamer.com.tw/icon.png` |
| URL slug | `taigi-dictionary`。**發布後不能改** |

### 第 4 步 測試與啟動

使用案例最多三項，每項分成「使用案例」和「範例提示詞」兩格。只給審核者看，不公開。

| 使用案例 | 範例提示詞 |
|---|---|
| `Find the standard Taiwanese characters and romanization for a word` | `How do you say 不好意思 in Taiwanese?` |
| `Turn sound-alike spellings into the standard characters` | `What are the standard Taiwanese characters for 母湯?` |
| `Proofread Taiwanese in articles or subtitles` | `Check the Taiwanese characters in this line and list the problems first: 母湯啦，真拍謝` |

先決條件：

```
A Google account to sign in. The service is free. No paid plan, API key or other setup is needed. The sign-in page is shown in English unless the browser's language list includes Chinese.
```

讀取/寫入功能：唯讀。

表單要確認每個工具都跑過。接上服務後，各問一次：

| 工具 | 問 Claude | 應該看到 |
|---|---|---|
| `taigi_lookup` | 毋通怎麼唸、什麼意思？ | m̄-thang，詞目 1060 |
| `taigi_search` | 用台語辭典查「不好意思」台語怎麼說 | 第一個是歹勢 pháinn-sè |
| `taigi_sound_match` | 用以音找字查「母湯」的正字 | 毋通 |
| `taigi_check_text` | 檢查這句的台語用字：母湯啦，真拍謝 | 母湯 → 毋通、拍謝 → 歹勢 |
| `taigi_convert` | 把 Guá m̄-thang khì 轉成白話字 | Góa m̄-thang khì |

不要在表單裡填任何帳號密碼。列為 Community 不需要測試帳號。

### 第 5 步 資料處理

| 題目 | 選 | 理由 |
|---|---|---|
| API 擁有權 | 我們擁有此 API | 資料在自己的資料庫，查詢時不對外連線 |
| 個人健康資料 | 否 | 不特別處理，送來的文字也不保存 |
| 贊助或推廣內容 | 否 | 工具的回傳內容沒有。中文說明頁有贊助連結，不會出現在 Claude 裡 |

### 第 6 步 合規

公司名稱、網站與主要聯絡人**由維護者決定**。官方文件寫明，個人的 Pro、Max、Ultra 帳號不需要公司身分，公司名稱可以填個人姓名。全名與信箱會從 Claude 帳號帶入，記得檢查。聯絡信箱和 Claude 帳號的網域不同時會有一則提醒，不影響送件。

其他資訊：

```
The server answers from its own database, built in advance from openly licensed dictionary data. It does not call any third-party API when a tool runs. Dictionary content is copyright of Taiwan's Ministry of Education and used under CC BY-ND 3.0 TW. This is an independent project, not affiliated with or endorsed by the Ministry.
```

七項聲明都要勾，由維護者看過原文再決定。和每一項有關的事實：

| 主題 | 這個服務的情況 |
|---|---|
| 目錄準則 | 五個工具都有標題與唯讀標註，名稱不超過 64 字，說明寫的就是實際做的事 |
| 自己的 API | 是，資料在自己的資料庫 |
| 金融交易 | 沒有 |
| AI 產生圖片、影片、聲音 | 沒有 |
| 提示注入 | 說明裡只提到自己的五個工具。有一句要求處理歌詞時附上警語，和工具的功能直接相關，沒有隱藏的指示，也不推銷 |
| 收集對話資料 | 只收到工具參數裡的文字，用完就丟，不讀對話紀錄 |
| 公開文件 | `/en` |

### 第 7 步 檢查並提交

看完再送出。送出後先自動掃描，有些還會由人審核，畫面上寫可能要數週，且不保證通過。狀態有 In review、Changes requested、Not approved、Approved、Published。**Approved 還沒有上架，要自己再按 Publish**。

審核期間不要增減工具、改工具名稱或說明，免得審核的內容和線上的不一樣。

### 上架之後

- 工具有增減或改名：部署之後，到目錄改工具清單，要再審一次。只改查詢結果或速度不用。
- 改顯示名稱要重新審查。
- 有問題或要下架：寄信到 `mcp-review@anthropic.com`。
- 「Verified」（已驗證）由對方決定，不是上架的必要條件。官方文件說不能申請，送件畫面則寫可以寄信到 `directory@anthropic.com` 申請審查，需要時再問。審查時可能來信要測試帳號，用另外開的 Google 帳號，不要給自己的。

## 4. 依據的官方文件

- MCP Registry：[發布步驟](https://modelcontextprotocol.io/registry/quickstart)、[遠端伺服器](https://modelcontextprotocol.io/registry/remote-servers)、[用 GitHub Actions 發布](https://modelcontextprotocol.io/registry/github-actions)
- Claude：[送件](https://claude.com/docs/connectors/building/submission)、[審查標準](https://claude.com/docs/connectors/building/review-criteria)、[上架之後](https://claude.com/docs/connectors/building/after-publishing)、[送件狀態](https://claude.com/docs/directory/submission-status)
- OpenAI：[送件](https://developers.openai.com/plugins/deploy/submission)、[伺服器的要求](https://developers.openai.com/plugins/deploy/app-review)、[準則](https://developers.openai.com/plugins/plugin-guidelines)

## 5. ChatGPT 的目錄：還缺什麼

- **審查用的帳號**：要給一組帳號密碼，直接登入，不能有兩步驟驗證或寄驗證碼。現在只有 Google 登入，Google 對陌生裝置常會多一道驗證。要解決就得另外做一條登入方式，會動到登入設計與隱私說明，由維護者決定。
- **「非官方連接器」條款**：不核准主要功能是連到第三方服務的非官方連接器。這個服務用的是自己的資料庫，不轉接教育部的網站；會不會被認定，無法保證。
- 維護者在 OpenAI 平台完成個人或公司的身分驗證。
- 驗證網域：在 `/.well-known/openai-apps-challenge` 放對方給的代碼。
- 五個正面、三個反面的測試案例，和一段示範影片。
