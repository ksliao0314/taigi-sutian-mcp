/** 本機進入點：以 stdio 提供服務，讀 build/ 裡建好的資料。標準輸出只給協定用，訊息一律寫到標準錯誤。 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { ExtendedLexicon } from './core/extended.ts';
import { Lexicon } from './core/lexicon.ts';
import { createServer, DEFAULT_ENTRY_URL } from './mcp/server.ts';
import { openSqliteStore } from './store/sqlite.ts';

const database =
  process.env.TAIGI_DATABASE ?? fileURLToPath(new URL('../build/taigi.sqlite', import.meta.url));
const beside = (name: string) => join(dirname(database), name);
const files = [database, beside('lexicon.json'), beside('hanzi-pinyin.json')];
for (const file of files) {
  if (existsSync(file)) continue;
  console.error(`找不到資料檔：${file}\n請先在專案目錄執行 npm run data:build。`);
  process.exit(1);
}
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
// 建置時可以不納入擴充詞庫，沒有這個檔不是錯誤
const extended = beside('extended.tsv');

const context = {
  store: openSqliteStore(database),
  lexicon: new Lexicon(read(beside('lexicon.json')), read(beside('hanzi-pinyin.json'))),
  extended: existsSync(extended) ? new ExtendedLexicon(readFileSync(extended, 'utf8')) : null,
  entryUrlTemplate: process.env.ENTRY_URL_TEMPLATE ?? DEFAULT_ENTRY_URL,
};
serveStdio(() => createServer(context));
