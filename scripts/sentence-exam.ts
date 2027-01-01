/**
 * 整句考試：用華語整句話去查，回答裡有沒有那句台語真正用到的詞。
 *   npm run exam:sentence                約 40 秒
 *   npm run exam:sentence -- --list 20   另外列出 20 題看內容
 * 考題是辭典例句的華語翻譯，答案是同一句的台語。把例句分成兩半，用其中一半建資料庫、拿另一半來考，兩半輪流，
 * 所以考的都是資料庫裡沒有的句子。算的是字面和華語不同的詞（「知道」→「知影」），字面相同的不必查也寫得出來。
 * 門檻：docs/08-testing.md 第 3 節；做法與基線：docs/12-optimization.md 第七輪。
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { annotateHan } from '../src/core/annotate.ts';
import { ExtendedLexicon } from '../src/core/extended.ts';
import { Lexicon } from '../src/core/lexicon.ts';
import { searchText } from '../src/core/text.ts';
import { DEFAULT_ENTRY_URL } from '../src/mcp/server.ts';
import type { ToolContext } from '../src/mcp/tool.ts';
import { searchTool } from '../src/mcp/tools/search.ts';
import { openSqliteStore } from '../src/store/sqlite.ts';
import { build, loadDictionary } from './build-data.ts';

/** 每一半、每一種考題各考幾題 */
const QUESTIONS = { 短句: 600, 整句: 400 };
export type Kind = keyof typeof QUESTIONS;
const KINDS = Object.keys(QUESTIONS) as Kind[];

interface Question {
  mandarin: string;
  han: string;
}

/** 照標點切開；兩邊段數相同的，一段對一段 */
const clauses = (text: string) => text.split(/[^\p{L}\p{M}\p{N}\p{Co}]+/u).filter(Boolean);
const between = (text: string, low: number, high: number) =>
  [...text].length >= low && [...text].length <= high;

/** 從整份考題裡等距抽出固定的題數 */
function sample<T>(items: readonly T[], size: number): T[] {
  const step = items.length / size;
  return Array.from({ length: Math.min(size, items.length) }, (_, i) => items[Math.floor(i * step)] as T);
}

function questions(half: number): Record<Kind, Question[]> {
  const { moe } = loadDictionary(false);
  const learned = new Set(moe.examples.filter((_, i) => i % 2 === half).map((x) => searchText(x.mandarin)));
  const unseen = moe.examples.filter(
    (x, i) => i % 2 !== half && x.mandarin && !learned.has(searchText(x.mandarin)),
  );
  const short = unseen.flatMap((x) => {
    const [asked, answers] = [clauses(x.mandarin), clauses(x.han)];
    if (asked.length !== answers.length) return [];
    return asked.flatMap((mandarin, i) =>
      between(mandarin, 3, 8) && /^\p{Script=Han}+$/u.test(mandarin)
        ? [{ mandarin, han: answers[i] ?? '' }]
        : [],
    );
  });
  const whole = unseen
    .filter((x) => between(x.mandarin, 9, 40))
    .map(({ mandarin, han }) => ({ mandarin, han }));
  return { 短句: sample(short, QUESTIONS.短句), 整句: sample(whole, QUESTIONS.整句) };
}

const empty = () => ({ questions: 0, nothing: 0, words: 0, given: 0, complete: 0 });
export type Score = ReturnType<typeof empty>;

/** 用第 half 半的例句建資料庫，拿另一半來考 */
export async function examine(half: number, list = 0): Promise<Record<Kind, Score>> {
  const dir = mkdtempSync(join(tmpdir(), 'taigi-exam-'));
  try {
    build({
      outDir: dir,
      includeMandarinGloss: true,
      includeExtended: true,
      keepExample: (i) => i % 2 === half,
    });
    const text = (name: string) => readFileSync(join(dir, name), 'utf8');
    const lexicon = new Lexicon(JSON.parse(text('lexicon.json')), JSON.parse(text('hanzi-pinyin.json')));
    const context: ToolContext = {
      store: openSqliteStore(join(dir, 'taigi.sqlite')),
      lexicon,
      extended: new ExtendedLexicon(text('extended.tsv')),
      entryUrlTemplate: DEFAULT_ENTRY_URL,
    };
    const scores = { 短句: empty(), 整句: empty() };
    for (const [kind, asked] of Object.entries(questions(half)) as [Kind, Question[]][]) {
      for (const [i, { mandarin, han }] of asked.entries()) {
        const { structured } = await searchTool.run(
          { query: mandarin, scope: 'mandarin', limit: 10, offset: 0, include_extended: true },
          context,
        );
        const words = annotateHan(lexicon, han)
          .lines.flat()
          .map((word) => (typeof word === 'string' ? word : word.han))
          .filter((word) => !mandarin.includes(word));
        const shown = [...structured.results.map((r) => r.han), structured.meta.notice].join('\n');
        const given = words.filter((word) => shown.includes(word));
        const total = scores[kind];
        total.questions += 1;
        total.nothing += Number(structured.results.length === 0);
        total.words += words.length;
        total.given += given.length;
        total.complete += Number(given.length === words.length);
        if (list > 0 && i % Math.ceil(asked.length / list) === 0) {
          const missing = words.filter((word) => !given.includes(word));
          console.error(`${mandarin} → ${han}${missing.length > 0 ? `　沒給：${missing.join('、')}` : ''}`);
        }
      }
    }
    return scores;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const percent = (part: number, whole: number) => `${((100 * part) / whole).toFixed(1)}%`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { list: { type: 'string', default: '0' }, half: { type: 'string' } },
  });
  if (values.half !== undefined) {
    console.log(JSON.stringify(await examine(Number(values.half), Number(values.list))));
    return;
  }
  // 兩半各用一個程序，同時跑
  const self = fileURLToPath(import.meta.url);
  const halves = await Promise.all(
    [0, 1].map((half) =>
      promisify(execFile)(
        process.execPath,
        [...process.execArgv, self, '--half', `${half}`, '--list', values.list],
        {
          maxBuffer: 1 << 24,
        },
      ),
    ),
  );
  for (const { stderr } of halves) if (Number(values.list) > 0) process.stdout.write(stderr);
  const parts = halves.map(
    ({ stdout }) => JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as Record<Kind, Score>,
  );
  for (const kind of KINDS) {
    const sum = (key: keyof Score) => parts.reduce((total, part) => total + part[kind][key], 0);
    console.log(
      `${kind} ${sum('questions')} 題：需要的詞有給 ${percent(sum('given'), sum('words'))}（${sum('given')}／${sum('words')}）` +
        `　整題都給 ${percent(sum('complete'), sum('questions'))}　沒有結果 ${percent(sum('nothing'), sum('questions'))}`,
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
