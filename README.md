# 台語正字查詢

讓 AI 寫對台語字。

> **English:** a free, unofficial MCP server that lets AI tools look up written Taiwanese (Taigi) in the dictionary published by Taiwan's Ministry of Education. [Setup and usage in English](https://taigi.taiwandreamer.com.tw/en)

AI 寫台語時，常把字寫成聲音相近的借音字，因為它沒有可靠的地方可以查證。接上這個免費服務，它就能查教育部《臺灣台語常用詞辭典》，寫出正字，並附上拼音和出處：

| 常見的寫法 | 教育部的用字 | 臺羅拼音 |
|---|---|---|
| 母湯 | [毋通](https://sutian.moe.edu.tw/zh-hant/su/1060/) | m̄-thang |
| 拍謝 | [歹勢](https://sutian.moe.edu.tw/zh-hant/su/1093/) | pháinn-sè |
| 凍蒜 | [當選](https://sutian.moe.edu.tw/zh-hant/su/9765/) | tòng-suán |
| 青菜（隨便的意思） | [凊彩](https://sutian.moe.edu.tw/zh-hant/su/5755/) | tshìn-tshái |

> **非官方專案。** 與教育部沒有隸屬或合作關係。辭典內容的著作權屬於教育部，本專案只做查詢與比對，文字一律原文照錄並標示出處。

## 開始使用

這是一個 MCP 伺服器。MCP 是讓 AI 工具接上外部資料的共通標準，Claude、ChatGPT 等工具都支援。

**用 Claude**：打開[目錄裡的台語辭典](https://claude.ai/directory/connectors/taigi-dictionary)，按「Connect to Claude」，再用 Google 帳號登入。

**用其他 AI 工具**：新增一個 MCP 伺服器，貼上這個網址，再用 Google 帳號登入：

```
https://taigi.taiwandreamer.com.tw/mcp
```

各種工具的詳細步驟見[說明頁](https://taigi.taiwandreamer.com.tw)。Claude Code 用這個指令加入，再輸入 `/mcp` 登入：

```bash
claude mcp add --transport http taigi https://taigi.taiwandreamer.com.tw/mcp
```

接好之後，用平常的話問就可以：

- 「毋通」怎麼唸、什麼意思？
- 「不好意思」台語怎麼說？
- 「金拍謝」的正字怎麼寫？
- 幫「我欲去臺北食飯」標上拼音。
- 把 Guá m̄-thang khì 轉成白話字。
- 檢查這份字幕的台語用字，先列清單給我看，不要直接改。
- 這段歌詞的台語正字怎麼寫？

### 讓 AI 每次都記得查

要不要查由 AI 自己決定。問題裡沒提到台語時，它可能會憑印象回答。最簡單的做法是直接說「用台語辭典查」；想要每次都自動查，可以把這段放進 AI 工具的個人偏好或專案指示：

> 只要寫到或校對台語漢字，包括華語文章裡夾的台語詞，先用台語辭典連接器查證，不要憑印象寫。修改前先列出來讓我確認。

### 校對字幕

[skills/taigi-subtitle/](skills/taigi-subtitle/SKILL.md) 是給 AI 工具讀的校對流程：先檢查、列出清單、你同意後才改，時間碼不動。支援技能檔的工具，把整個資料夾放進它的技能目錄（例如 `~/.claude/skills/`）；不支援的，把檔案內容貼進對話也可以。然後說「幫我校對這份字幕的台語用字」。

## 五個工具

AI 會自己挑選，不必記：

| 工具 | 用途 |
|---|---|
| `taigi_lookup` | 用漢字、拼音或詞目編號查完整詞條，標出文讀與白讀 |
| `taigi_search` | 用華語、釋義或例句找台語詞 |
| `taigi_sound_match` | 用借音字（母湯）或大概的拼音（m thang）找正字 |
| `taigi_check_text` | 檢查一段文字或字幕檔，只提出建議，不代為修改 |
| `taigi_convert` | 臺羅、白話字、數字調互轉，以及幫漢字標音 |

## 隱私與用量

- **不記錄你查了什麼。** 查詢的詞、送來檢查的文字與結果都不保存。
- **登入只用來計算用量。** 只保存代表帳號的代碼與每天的使用次數，不保存電子郵件和姓名。隨時可以到[帳號頁](https://taigi.taiwandreamer.com.tw/account)查看或刪除。
- **每個帳號每天 5,000 點、每分鐘 120 點。** 查一次算 1 點，送出的文字每滿 6,000 字多算 1 點。校對一集半小時的字幕約用 140 點，一般使用不會碰到上限。

詳見[隱私權說明](https://taigi.taiwandreamer.com.tw/privacy)。

## 使用前要知道的限制

- **結果請自己看過。** 用聲音找字是近似比對，AI 也可能判斷錯。
- 借音寫法收不完，沒被指出來不代表一定正確。
- **台語歌詞的結果只能參考。** 歌詞表記方式雜亂，須以實際發音為準。
- 不翻譯整句，不處理聲音，也不處理各地腔調。連讀變調會算，但哪裡停頓是照詞性判斷的，大約十個字錯一個。
- 「正字」在這裡只指教育部辭典的用字。教育部辭典沒收的詞，先查教育部學科術語的台語對譯（標示「不是辭典詞目」），再查其他開放辭典（一律標示「非教育部用字」）。
- 教育部資料是某一天的版本，會不定期更新，不是即時同步。

完整清單見 [docs/09-decisions.md](docs/09-decisions.md) 的「已知的限制」。

## 在自己的電腦上使用

不想登入，或想要查詢全部留在自己的電腦上，可以自己跑一份，功能相同，也沒有用量上限。需要 [Node.js](https://nodejs.org/) 22.19 以上、Git 與 `curl`，依序執行：

```bash
git clone https://github.com/ksliao0314/taigi-sutian-mcp.git
```

```bash
cd taigi-sutian-mcp
```

```bash
./scripts/fetch-sources.sh
```

```bash
npm ci
```

```bash
npm run data:build
```

然後在 AI 工具的 MCP 設定裡加入這一段，路徑換成你的實際位置：

```json
{
  "mcpServers": {
    "taigi-sutian": {
      "command": "node",
      "args": ["/你的路徑/taigi-sutian-mcp/src/stdio.ts"]
    }
  }
}
```

想架一份給別人用，見 [docs/10-deploy.md](docs/10-deploy.md)。

## 資料來源與授權

| 資料 | 授權 | 用途 |
|---|---|---|
| 教育部《臺灣台語常用詞辭典》 | CC BY-ND 3.0 TW（創用 CC 姓名標示－禁止改作 3.0 臺灣） | 主資料，原文照錄 |
| 教育部辭典舊版的「對應華語」（ChhoeTaigi 整理） | CC BY-ND 3.0 TW | 用華語找台語 |
| 教育部學科術語臺灣台語對譯 | [教育部網站資料開放宣告](https://stti.moe.edu.tw/website-information-opening-announcement/?lang=sutgi)（可重製、改作，須註明出處） | 辭典沒收的學科術語怎麼說，標示「教育部學科術語對譯，不是辭典詞目」 |
| [公視台語台「台語新詞辭庫」](https://taigiwords.taigitv.org.tw/zh_tw/dic)（[Kemdict](https://github.com/kemdict/kemdict-data-pts-taigitv) 整理） | CC BY 4.0 | 教育部沒收的新詞，標示「非教育部用字」 |
| [台灣地名台語讀音](https://github.com/moztw/cc0-sentences)（Supaplextw 整理自 Wikidata） | CC0 1.0 | 教育部沒收的地名，標示「非教育部用字」 |
| iTaigi 華台對照典 | CC0 1.0 | 教育部沒收的詞，標示「非教育部用字」 |
| 台華線頂對照典 | CC BY-SA 4.0 | 教育部沒收的詞，標示「非教育部用字」 |
| 本專案的俗寫對照表（`data/variants/`） | CC BY-SA 4.0 | 找出借音字 |

程式碼與文件採 [MIT 授權](LICENSE)，不適用於上表的資料。採「非商業性」授權的辭典（台日大辭典等）不納入。授權聲明見 [NOTICE](NOTICE)，完整說明見 [docs/02-data.md](docs/02-data.md)。

感謝教育部、[ChhoeTaigi 找台語](https://github.com/ChhoeTaigi/ChhoeTaigiDatabase)、公視台語台、Kemdict、Supaplextw 與 MozTW、iTaigi、台華線頂的編者，把這些資料開放出來。

正字檢查與漢字標音在正確台語文字上的表現，是用教育部閩南語語音語料庫（TAT_MOE）的文字檔量測的，該檔由國家教育研究院提供。本專案不含語料內容，只記錄量到的數字（[docs/08-testing.md](docs/08-testing.md) 第 7 節）。感謝教育部。

## 回報問題與參與

- **查錯、漏抓，或想補充借音寫法**：[開一個議題](https://github.com/ksliao0314/taigi-sutian-mcp/issues/new/choose)，或寄信到說明頁上的信箱。議題是公開的，請不要貼整份字幕或個人資料。
- **安全問題**：請寄信，不要開公開議題。
- **辭典內容本身的問題**：請直接向[教育部辭典網站](https://sutian.moe.edu.tw/)反映。
- **想一起改**：見 [CONTRIBUTING.md](CONTRIBUTING.md)。補充俗寫對照表最容易上手，也最有用。

## 贊助

這個服務免費使用。歡迎[贊助 TaiwanDreamer](https://www.taiwandreamer.com.tw/sponsorship/)。

## 開發

```bash
npm run lint
```

```bash
npm run typecheck
```

```bash
npm test
```

測試前要先跑過上面的 `data:build`。規格與紀錄都在 `docs/`：

| 想知道 | 看這裡 |
|---|---|
| 定位、範圍、設計原則 | [01-product.md](docs/01-product.md) |
| 資料來源、授權、資料表 | [02-data.md](docs/02-data.md) |
| 拼音怎麼解析與轉換 | [03-romanization.md](docs/03-romanization.md) |
| 怎麼用聲音找字 | [04-matching.md](docs/04-matching.md) |
| 五個工具的輸入與輸出 | [05-tools.md](docs/05-tools.md) |
| 程式架構 | [06-architecture.md](docs/06-architecture.md) |
| 進度 | [07-roadmap.md](docs/07-roadmap.md) |
| 測試方法與門檻 | [08-testing.md](docs/08-testing.md) |
| 為什麼這樣決定、測過什麼 | [09-decisions.md](docs/09-decisions.md) |
| 部署到 Cloudflare | [10-deploy.md](docs/10-deploy.md) |
| 登入、用量上限、保存哪些資料 | [11-accounts.md](docs/11-accounts.md) |
| 怎麼持續改進而不靠人逐項判斷 | [12-optimization.md](docs/12-optimization.md) |
| 登錄到 MCP 目錄 | [13-listing.md](docs/13-listing.md) |
| 每一種用法考幾分 | [14-coverage.md](docs/14-coverage.md) |
| 給 AI 開發代理的規則 | [CLAUDE.md](CLAUDE.md) |
