# 13 登錄到 MCP 目錄

讓不知道這個網址的人，也能在 AI 工具的目錄裡找到這個服務。各平台的規定是 2027-01-01 從官方文件查到的，送件前再看一次第 4 節的連結。

## 1. 順序與現況

| 平台 | 誰動手 | 現況 |
|---|---|---|
| MCP 官方登錄處（MCP Registry） | 自動，發版時由 GitHub 登錄 | 已登錄（2027-01-01），之後每次發版自動更新 |
| Claude 連接器目錄 | 維護者用自己的 Claude 帳號送件 | 內容備妥（第 3 節），英文頁已上線，等維護者送件 |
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
- 用要送件的帳號接上這個服務，把第 8 步的五個問題各問一次。

到 [claude.ai/directory/manage](https://claude.ai/directory/manage)，選 Submit new，再選 MCP connector。下面照表單的十步排列，英文可以直接貼上。

### 第 1 步 Connection

```
https://taigi.taiwandreamer.com.tw/mcp
```

不要選「Users connect to different URLs」。

### 第 2 步 Tools

自動讀取，不用填。應該看到五個工具，全部歸在唯讀，沒有缺標題或標註的警告。

### 第 3 步 Listing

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
- Words the Ministry's dictionary does not have may come from other openly licensed dictionaries. They are clearly marked as not the Ministry's recommended characters.
- Matching by sound is approximate, so please review the suggestions. Results for song lyrics are for reference only.
- It does not translate whole sentences or handle audio.

Free to use. Sign in with a Google account, which is only used to count usage. What you look up and the text you check are never stored.

This is an independent, open-source project. It is not affiliated with or endorsed by the Ministry of Education. Dictionary content is copyright of the Ministry of Education and used under CC BY-ND 3.0 TW.
```

Categories（1 到 5 個，文件沒有列出選項）：照這個順序，選最接近的：教育、參考資料或研究、寫作。

| 欄位 | 填 |
|---|---|
| Documentation URL | `https://taigi.taiwandreamer.com.tw/en` |
| Privacy policy URL | `https://taigi.taiwandreamer.com.tw/privacy-en` |
| Support contact | `liao@taiwandreamer.com.tw` |
| Icon | `site/icon.png`（512×512）；要填網址就用 `https://taigi.taiwandreamer.com.tw/icon.png` |
| URL slug | `taigi-dictionary`。**發布後不能改** |

### 第 4 步 Use cases

Primary use cases：

```
1. Writing in Taiwanese: find the standard characters and romanization for a word instead of guessing. Example: "How do you say 不好意思 in Taiwanese?"
2. Correcting sound-alike spellings: turn what people type by ear into the standard characters. Example: "What are the standard characters for 母湯?"
3. Proofreading subtitles and articles: list the words that may need correcting, with the source of each suggestion, for the user to approve. Example: "Check the Taiwanese in these subtitles. List the problems first and don't change anything yet."
4. Learning: see how a word is pronounced and used, with literary and colloquial readings marked. Example: "How do you pronounce 毋通, and what does it mean?"
5. Romanization: convert between Tâi-lô and Pe̍h-ōe-jī, or add romanization to characters. Example: "Add romanization to 我欲去臺北食飯."
```

What users need before they can connect：

```
A Google account to sign in. The service is free. No paid plan, API key or other setup is needed. The sign-in page is shown in English unless the browser's language list includes Chinese.
```

Reads or writes：只讀取（reads data）。

### 第 5 步 Company

發布者的名稱、網站與主要聯絡人，**由維護者決定**，這裡只列文件有寫的規定：

- 以個人的 Pro、Max、Ultra 帳號送件，不需要公司身分；表單仍然有公司名稱與網站這兩欄。
- 審查標準要求伺服器的網域和服務相符。用 `TaiwanDreamer` 與 `https://www.taiwandreamer.com.tw` 的話，和服務是同一個網域。
- 主要聯絡人會收到審查的通知。文件沒有說會不會公開顯示，送出前在預覽裡看一下。

### 第 6 步 Authentication

- 需要登入（required）。
- 方法選 OAuth。服務支援用網址識別的客戶端（CIMD），也支援自動登記（DCR）。
- OAuth client ID 與 secret **留空**。

### 第 7 步 Data handling

- API 是自己的（own API）。要補充說明時：

```
The server answers from its own database, built in advance from openly licensed dictionary data. It does not call any third-party API when a tool runs.
```

- 健康資料：沒有。贊助或廣告內容（sponsored content）：沒有。中文說明頁有贊助連結，工具的回傳內容沒有。

### 第 8 步 Test & launch

表單要確認每個工具都跑過。接上服務後，各問一次：

| 工具 | 問 Claude | 應該看到 |
|---|---|---|
| `taigi_lookup` | 毋通怎麼唸、什麼意思？ | m̄-thang，詞目 1060 |
| `taigi_search` | 用台語辭典查「不好意思」台語怎麼說 | 第一個是歹勢 pháinn-sè |
| `taigi_sound_match` | 用以音找字查「母湯」的正字 | 毋通 |
| `taigi_check_text` | 檢查這句的台語用字：母湯啦，真拍謝 | 母湯 → 毋通、拍謝 → 歹勢 |
| `taigi_convert` | 把 Guá m̄-thang khì 轉成白話字 | Góa m̄-thang khì |

不要在表單裡填任何帳號密碼。列為 Community 不需要測試帳號。

### 第 9 步 Compliance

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

### 第 10 步 Review and submit

看完警告再送出。通過自動掃描後是 Approved，**還要自己按 Publish 才會上架**。狀態有 In review、Changes requested、Not approved、Approved、Published；沒有公布要多久。

### 上架之後

- 工具有增減或改名：部署之後，到目錄改工具清單，要再審一次。只改查詢結果或速度不用。
- 改顯示名稱要重新審查。
- 有問題或要下架：寄信到 `mcp-review@anthropic.com`。
- 「Verified」不能申請，由對方挑選後測試。屆時會來信要測試帳號，用另外開的 Google 帳號，不要給自己的。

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
