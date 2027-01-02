/**
 * 把教育部閩南語語音語料庫（TAT_MOE）的文字檔當考卷：正確的台語文字上，整段檢查回報幾處、漢字標音和語料的臺羅差多少。
 *   node scripts/corpus-exam.ts <原始檔.ods>     用 build/ 裡現在的詞表量（先跑過 npm run data:build）
 * 原始檔由國家教育研究院提供，申請條件是不得轉給第三人：不要放進版本庫，句子也不要貼到任何地方。這支程式只印數字。
 * 基線與做法：docs/08-testing.md 第 7 節；為什麼只當考卷：docs/09-decisions.md。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Lexicon } from '../src/core/lexicon.ts';
import { annotated, quarter, reported, romanized, type Sentence, wholeSentences } from './lib/exam.ts';
import { readOds } from './lib/ods.ts';

const SHEET = 'naer_data';
/** 只給拼音的考題最多取幾句：整份都考要好幾分鐘 */
const ROMANIZED = 1000;

function readCorpus(path: string): Sentence[] {
  const rows = readOds(readFileSync(path)).get(SHEET);
  if (!rows) throw new Error(`原始檔裡沒有工作表 ${SHEET}（要用 .ods 的那一份）`);
  return rows.map((row) => ({ han: row.例句漢字 ?? '', tl: row.例句臺羅 ?? '' }));
}

const percent = (part: number, whole: number) => `${((100 * part) / whole).toFixed(2)}%`;

function print(title: string, lexicon: Lexicon, sentences: readonly Sentence[]): void {
  console.log(`\n${title}：${sentences.length} 句`);
  for (const mode of ['scan', 'taigi'] as const) {
    const { high, medium, low, sentences: some } = reported(lexicon, sentences, mode);
    console.log(
      `  ${mode} 模式回報：high ${high}　medium ${medium}　low ${low}　有回報的句子 ${some}（${percent(some, sentences.length)}）`,
    );
  }
  const { sentences: aligned, same, syllables, right } = annotated(lexicon, sentences);
  console.log(
    `  漢字標音，對得齊的 ${aligned} 句：音節相同 ${percent(right, syllables)}　整句相同 ${percent(same, aligned)}`,
  );
  const whole = wholeSentences(sentences);
  const some = whole.filter((_, i) => i % Math.ceil(whole.length / ROMANIZED) === 0);
  for (const toned of [true, false]) {
    const r = romanized(lexicon, some, toned);
    console.log(
      `  只給${toned ? '' : '不帶調的'}拼音換成漢字，取 ${r.sentences} 句：字 ${percent(r.right, r.chars)}　整句全對 ${percent(r.whole, r.sentences)}`,
    );
  }
}

function main(args: readonly string[]): void {
  const [path, ...rest] = args;
  if (!path || rest.length > 0) throw new Error('用法：node scripts/corpus-exam.ts <原始檔.ods>');
  const dir = process.env.BUILD_DIR ?? 'build';
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  const lexicon = new Lexicon(read('lexicon.json'), read('hanzi-pinyin.json'));
  const sentences = readCorpus(path);
  print('全部', lexicon, sentences);
  print(
    '固定的四分之一',
    lexicon,
    sentences.filter(({ han }) => quarter(han) === 0),
  );
}

main(process.argv.slice(2));
