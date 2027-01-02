/**
 * 重新產生 src/core/simplified.ts：簡體字 → 繁體字。只在換來源檔版本時執行。
 *   node scripts/make-simplified.ts <放 OpenCC 的 STCharacters.txt 與 TWVariants.txt 的資料夾>
 * 來源：OpenCC（Apache-2.0），npm 套件 opencc-data 的 data 資料夾。
 * 只收辭典與擴充詞庫裡完全沒有出現的簡體字，所以不會改到台語本來就這樣寫的字（个、体、后）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const [folder] = process.argv.slice(2);
if (!folder) throw new Error('用法：node scripts/make-simplified.ts <OpenCC 的 data 資料夾>');
/** 一行一個字：字、換成哪些字 */
const read = (name: string) =>
  readFileSync(join(folder, name), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => line.split('\t'));
/** OpenCC 的繁體用「爲」「裏」，換成臺灣的「為」「裡」 */
const inTaiwan = new Map(
  read('TWVariants.txt').map(([from = '', to = '']) => [from, to.split(' ')[0] ?? '']),
);
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const db = new DatabaseSync(at('../build/taigi.sqlite'), { readOnly: true });
const times = new Map<string, number>();
const count = (text: string) => {
  for (const char of text) times.set(char, (times.get(char) ?? 0) + 1);
};
for (const sql of [
  'SELECT han FROM entry',
  'SELECT han || mandarin FROM example',
  'SELECT definition FROM sense',
  'SELECT term FROM mandarin_gloss',
]) {
  for (const row of db.prepare(sql).all()) count(String(Object.values(row)[0]));
}
const used = new Set([...times.keys(), ...readFileSync(at('../build/extended.tsv'), 'utf8')]);

const pairs: string[] = [];
for (const [simplified = '', choices = ''] of read('STCharacters.txt')) {
  if (simplified === '' || used.has(simplified)) continue;
  // 一個簡體字對到好幾個繁體字的，取辭典最常用的
  const taiwanese = choices.split(' ').map((char) => inTaiwan.get(char) ?? char);
  const [best = ''] = taiwanese.sort((a, b) => (times.get(b) ?? 0) - (times.get(a) ?? 0));
  if (times.has(best)) pairs.push(simplified + best);
}
pairs.sort();
const lines = Array.from({ length: Math.ceil(pairs.length / 40) }, (_, i) =>
  pairs.slice(i * 40, (i + 1) * 40).join(''),
);
writeFileSync(
  at('../src/core/simplified.ts'),
  `/** 簡體字、繁體字兩個一組。由 scripts/make-simplified.ts 產生，不要手改。來源：OpenCC（Apache-2.0） */
const PAIRS =
  ${lines.map((line) => `'${line}'`).join(' +\n  ')};

const chars = [...PAIRS];
const TO_TRADITIONAL = new Map(chars.flatMap((char, i) => (i % 2 === 0 ? [[char, chars[i + 1] ?? char]] : [])));
const SIMPLIFIED = new RegExp(\`[\${[...TO_TRADITIONAL.keys()].join('')}]\`, 'gu');

/** 簡體的「什么、怎么」。「么」是台語的詞（么兒），只有這幾個字後面才換 */
const WHAT = /(?<=[什甚怎這那多])么/gu;

/** 簡體字換成繁體字。辭典裡有出現的字（个、后）一律不動 */
export const toTraditional = (text: string): string =>
  text.replace(SIMPLIFIED, (char) => TO_TRADITIONAL.get(char) ?? char).replace(WHAT, '麼');

/** 供測試核對：收了哪些簡體字 */
export const simplifiedChars = (): string[] => [...TO_TRADITIONAL.keys()];
`,
);
console.log(`${pairs.length} 個簡體字`);
