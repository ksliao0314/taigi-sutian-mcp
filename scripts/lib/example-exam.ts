/**
 * 考卷：沒看過的例句裡出現對照表沒有的借音寫法，整段檢查找不找得到（docs/12-optimization.md 第八輪）。
 * 辭典例句分兩半，一半拿來統計，另一半考，兩半輪流；對照表的二、三字寫法全部拿掉，當成沒看過。
 * 逐列拿掉那一項也放進辭典例句，但它的統計看過同一句，只能比較前後，不能當成績。
 */
import { splitWords } from '../../src/core/annotate.ts';
import { checkText } from '../../src/core/check.ts';
import type { PinyinFile } from '../../src/core/hanzi.ts';
import { Lexicon, type LexiconFile } from '../../src/core/lexicon.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { searchText, stripHanMarks } from '../../src/core/text.ts';
import { borrowedChars, singleWords } from './lexicon.ts';

/** 一個寫法在每一半最多考幾句 */
const SENTENCES = 5;

export interface ExampleExam {
  /** 第一個建議就是正字、標出來但第一個建議不是（或標的範圍不同）、沒標出來 */
  spelled: [first: number, different: number, silent: number];
  /** 至少有一句第一個建議就是正字的寫法 */
  rows: [found: number, total: number];
  /** 例句本來就是正字，回報了幾處 */
  falseAlarms: number;
  /** 沒有當成建議，只提醒「把握不夠」的：上面兩欄不是正解的句子裡提醒對的、例句本來就是正字卻提醒的 */
  doubts: [right: number, wrong: number];
}

export function exampleExam(full: LexiconFile, pinyin: PinyinFile, examples: readonly string[]): ExampleExam {
  const rows = full.variants.flatMap(([variant, , , , , targets]) => {
    const [only, ...rest] = targets;
    const plain = /^[\p{Script=Han}\p{Co}]{2,3}$/u.test(variant);
    return only && rest.length === 0 && plain ? [{ variant, want: only[1] }] : [];
  });
  const spelled: ExampleExam['spelled'] = [0, 0, 0];
  const tried = new Set<string>();
  const found = new Set<string>();
  let falseAlarms = 0;
  const doubts: ExampleExam['doubts'] = [0, 0];
  for (const half of [0, 1]) {
    const seen = examples.filter((_, i) => i % 2 !== half).map((han) => ({ han }));
    const unseen = examples.filter((_, i) => i % 2 === half);
    const file: LexiconFile = { ...full, variants: [] };
    file.borrowed = borrowedChars(file, pinyin, seen);
    file.singles = singleWords(file, pinyin, seen);
    const lexicon = new Lexicon(file, pinyin);
    const check = (text: string) =>
      checkText(lexicon, parseText(text, 'plain'), { mode: 'taigi', minConfidence: 'low', customTerms: [] });
    for (const han of unseen) {
      const result = check(han);
      for (const f of result.findings) falseAlarms += f.count;
      doubts[1] += result.doubts.length;
    }
    for (const { variant, want } of rows) {
      if (lexicon.byHan(variant).length > 0) continue;
      const places = unseen
        .filter((han) => han.includes(want))
        .flatMap((han) => placeOf(lexicon, han, want))
        .slice(0, SENTENCES);
      for (const { before, after } of places) {
        tried.add(variant);
        const from = before.length;
        const to = from + [...variant].length;
        const result = check([...before, variant, ...after].join(''));
        const findings = result.findings.filter((f) =>
          f.occurrences.some(({ column }) => column - 1 < to && column - 1 + [...f.found].length > from),
        );
        const right = findings.some((f) => f.found === variant && f.suggestions[0]?.han === want);
        if (right) found.add(variant);
        spelled[right ? 0 : findings.length > 0 ? 1 : 2]++;
        const hinted = result.doubts.some(
          (d) => d.found === variant && stripHanMarks(lexicon.entry(d.owner).han) === want,
        );
        if (!right && hinted) doubts[0]++;
      }
    }
  }
  return { spelled, rows: [found.size, tried.size], falseAlarms, doubts };
}

/** 例句裡這個詞在哪裡：切詞之後剛好是一個詞才算，只取第一處 */
function placeOf(lexicon: Lexicon, han: string, want: string): { before: string[]; after: string[] }[] {
  const chars = [...han];
  const key = searchText(want);
  const word = splitWords([...searchText(han)], lexicon.scan.headword, () => true).find((w) => w.key === key);
  return word ? [{ before: chars.slice(0, word.from), after: chars.slice(word.to) }] : [];
}
