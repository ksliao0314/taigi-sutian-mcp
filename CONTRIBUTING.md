# 參與貢獻

歡迎回報錯誤、補充俗寫，或修改程式。

## 回報問題

- **查錯、漏抓、誤報**：開一個議題，附上你送出的詞或句子、拿到的結果、你認為正確的結果與依據。議題是公開的，**請不要貼整份字幕，也不要貼含有個人資料或還沒公開的內容**，留下看得懂的最短片段就好。
- **辭典內容本身有誤**（釋義、拼音、用字）：請直接向[教育部辭典網站](https://sutian.moe.edu.tw/)反映。本專案一律照錄原文，不會自行修正。

## 補充俗寫對照表

對照表在 [data/variants/seed.csv](data/variants/seed.csv)，把常見的借音寫法對應到教育部正字，例如「母湯 → 毋通」。這是最容易上手、也最有用的貢獻。

一個寫法可以收進來，要同時符合：

1. **真的常見。** 有人在用，不是為了某一句話造的。
2. **目標是教育部詞目**，而且**意思相同**，不能只是聲音像。請讀過該詞條的每一個釋義與例句。
3. **不是梗或諧音笑話**，也不是人名、店名、作品名。
4. **你願意用 CC BY-SA 4.0 釋出這一列。** 不要從其他辭典或網站整批複製。

單一個字的借音（甲 → 共）放在另一張表 [data/variants/singles.csv](data/variants/singles.csv)。每一欄怎麼填、`scan_safe` 怎麼判斷，見 [data/variants/README.md](data/variants/README.md)。請在說明裡附上詞條連結，以及一兩個實際用例。

「正字」在本專案只指教育部辭典的用字。台語用字有不同主張，這裡不評價，也不收與教育部不同的寫法當作目標。

## 不能納入的資料

- 含「非商業性」條款的辭典：台日大辭典、Maryknoll、Embree、甘字典等，連測試資料也不行。
- 授權不明的資料。
- 任何人的字幕、文章或對話，除非權利人同意以開放授權釋出。

## 修改程式

先讀 [CLAUDE.md](CLAUDE.md) 的「不可違反的規則」，再看 [docs/](docs/) 的規格。環境設定見 [README](README.md#在自己的電腦上使用)。

送出之前：

```bash
npm run lint
```

```bash
npm run typecheck
```

```bash
npm test
```

改了對照表（`seed.csv`、`singles.csv`）時，還要執行這三個，第二個產生的題庫檔一起送出：

```bash
python3 reference/validate_seed.py
```

```bash
python3 reference/make_golden.py
```

```bash
python3 reference/check.py
```

- [docs/08-testing.md](docs/08-testing.md) 的門檻不能退步。不可以為了通過測試而降低門檻、刪題或改答案。
- 每個修正都附測試。
- 文件、訊息用繁體中文；程式的識別字用英文。

送出程式碼即表示同意以 [MIT 授權](LICENSE)釋出；送出對照表的內容即表示同意以 CC BY-SA 4.0 釋出。
