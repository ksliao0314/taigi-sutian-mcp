/**
 * 量尺：每一種呼叫在剛啟動時要載入什麼、花多久、留住多少記憶體，以及最大的一次檢查跑不跑得完。
 *   npm run measure              印出表格（先跑過 npm run data:build）
 *   npm run measure -- --json    給 tests/integration/budget.test.ts 用
 * 時間跟機器有關，只能和同一台機器上的另一次比；載入了什麼與記憶體才有上限（docs/08-testing.md「預算」）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { ExtendedLexicon } from '../src/core/extended.ts';
import { Lexicon } from '../src/core/lexicon.ts';
import { createServer, DEFAULT_ENTRY_URL } from '../src/mcp/server.ts';
import type { ToolContext } from '../src/mcp/tool.ts';
import { openSqliteStore } from '../src/store/sqlite.ts';

export interface Measured {
  name: string;
  /** 第一次呼叫的毫秒數，含載入 */
  cold: number;
  /** 同樣的呼叫再一次 */
  warm: number;
  loaded: ('lexicon' | 'extended')[];
  /** 呼叫後比呼叫前多留住幾 MB */
  kept: number;
}
export interface Report {
  /** 什麼都還沒載入時，資料檔的文字本身佔幾 MB */
  files: number;
  calls: Measured[];
  /** 各種呼叫都做過之後，一共佔幾 MB */
  idle: number;
  /** 最大的一次檢查：字數、毫秒數 */
  largest: { chars: number; ms: number };
  /** 讀音表裡的每個字都檢查過之後，一共佔幾 MB：留到下一次呼叫的快取這時候最大 */
  full: number;
}

const CALLS: [name: string, tool: string, args: Record<string, unknown>][] = [
  ['查詞：漢字，查得到', 'taigi_lookup', { query: '毋通' }],
  ['查詞：拼音', 'taigi_lookup', { query: 'm̄-thang' }],
  ['查詞：對照表的寫法', 'taigi_lookup', { query: '母湯' }],
  ['查詞：擴充詞庫的詞', 'taigi_lookup', { query: '國破家亡' }],
  ['搜尋：華語', 'taigi_search', { query: '不好意思', scope: 'mandarin' }],
  ['以音找字：漢字', 'taigi_sound_match', { query: '度估', hint: '打瞌睡' }],
  ['以音找字：拼音', 'taigi_sound_match', { query: 'too ku' }],
  ['檢查：scan', 'taigi_check_text', { text: '他上課一直度估，這樣母湯喔' }],
  ['檢查：taigi', 'taigi_check_text', { text: '伊上課一直度估，按呢母湯喔', mode: 'taigi' }],
  ['轉寫：拼音', 'taigi_convert', { text: 'm7-thang1', to: 'tl' }],
  ['轉寫：漢字標音', 'taigi_convert', { text: '你毋通按呢做', to: 'tl', annotate_han: true }],
];

/** taigi_check_text 收的上限是 30 萬字 */
const LARGEST_CHARS = 290_000;

const MB = 1e6;
async function heap(): Promise<number> {
  if (!globalThis.gc) throw new Error('要加 --expose-gc 執行：npm run measure');
  // 等上一次呼叫完全收尾，它用過的詞表才回收得掉；型別陣列的內容要再回收一次才釋放
  for (let i = 0; i < 2; i++) {
    await new Promise((done) => setTimeout(done, 20));
    globalThis.gc();
  }
  // 距離表是型別陣列，內容放在 JavaScript 的堆積外面，要另外加
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return (heapUsed + arrayBuffers) / MB;
}

async function measure(dir: string): Promise<Report> {
  const before = await heap();
  const read = (name: string) => readFileSync(join(dir, name), 'utf8');
  const lexiconText = read('lexicon.json');
  const pinyinText = read('hanzi-pinyin.json');
  const extendedText = existsSync(join(dir, 'extended.tsv')) ? read('extended.tsv') : null;
  const files = (await heap()) - before;

  // 和雲端的進入點一樣，用到才載入
  let lexicon: Lexicon | undefined;
  let extended: ExtendedLexicon | undefined;
  const context: ToolContext = {
    store: openSqliteStore(join(dir, 'taigi.sqlite')),
    get lexicon() {
      lexicon ??= new Lexicon(JSON.parse(lexiconText), JSON.parse(pinyinText));
      return lexicon;
    },
    get extended() {
      if (extendedText !== null) extended ??= new ExtendedLexicon(extendedText);
      return extended ?? null;
    },
    entryUrlTemplate: DEFAULT_ENTRY_URL,
  };
  const handler = createMcpHandler(() => createServer(context), { responseMode: 'json' });
  const client = new Client({ name: 'measure', version: '0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://measure.local/mcp'), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  const timed = async (name: string, args: Record<string, unknown>) => {
    const start = performance.now();
    const { isError } = await client.callTool({ name, arguments: args });
    if (isError) throw new Error(`${name} 回報錯誤`);
    return performance.now() - start;
  };
  // 協定與資料庫連線本身的暖身，不算在任何一種呼叫裡
  for (const [, tool, args] of CALLS) await timed(tool, args);

  const calls: Measured[] = [];
  for (const [name, tool, args] of CALLS) {
    lexicon = undefined;
    extended = undefined;
    const empty = await heap();
    const cold = await timed(tool, args);
    const loaded: Measured['loaded'] = [];
    if (lexicon) loaded.push('lexicon');
    if (extended) loaded.push('extended');
    calls.push({ name, cold, warm: await timed(tool, args), loaded, kept: (await heap()) - empty });
  }

  for (const [, tool, args] of CALLS) await timed(tool, args);
  const idle = await heap();
  const line = '伊講這馬欲去佗位食飯，我想講按呢母湯，咱閣參詳一下較好勢\n';
  const text = line.repeat(Math.floor(LARGEST_CHARS / line.length));
  const ms = await timed('taigi_check_text', { text, mode: 'taigi', min_confidence: 'low' });
  await timed('taigi_check_text', { text: everyChar(pinyinText), mode: 'taigi', min_confidence: 'low' });
  const full = await heap();
  await client.close();
  return { files, calls, idle, largest: { chars: text.length, ms }, full };
}

/** 讀音表裡的每一個字，十二個一行，換三種排法讓前後的字不同 */
function everyChar(pinyinText: string): string {
  const groups = JSON.parse(pinyinText) as Record<string, string>[];
  const chars = [...new Set(groups.flatMap((group) => Object.values(group).flatMap((list) => [...list])))];
  const lines: string[] = [];
  for (const step of [1, 7, 131]) {
    for (let i = 0; i < chars.length; i += 12) {
      lines.push(Array.from({ length: 12 }, (_, k) => chars[((i + k) * step) % chars.length]).join(''));
    }
  }
  return lines.join('\n');
}

const NAMES = { lexicon: '詞表', extended: '擴充詞庫' };

const report = await measure(process.env.BUILD_DIR ?? 'build');
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report));
} else {
  console.log('呼叫｜第一次（毫秒）｜再一次｜載入｜留住（MB）');
  for (const { name, cold, warm, loaded, kept } of report.calls) {
    const parts = loaded.map((part) => NAMES[part]).join('、') || '—';
    console.log(`${name}｜${cold.toFixed(0)}｜${warm.toFixed(1)}｜${parts}｜${kept.toFixed(1)}`);
  }
  console.log(
    `資料檔的文字 ${report.files.toFixed(0)} MB；各種呼叫都做過之後共 ${report.idle.toFixed(0)} MB`,
  );
  console.log(`最大的一次檢查（${report.largest.chars} 字）${report.largest.ms.toFixed(0)} 毫秒`);
  console.log(`讀音表的每個字都檢查過之後共 ${report.full.toFixed(0)} MB`);
}
