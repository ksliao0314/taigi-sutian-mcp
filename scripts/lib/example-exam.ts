/**
 * 考卷：沒看過的例句裡出現對照表沒有的借音寫法，整段檢查找不找得到（docs/12-optimization.md 第八輪）。
 * 辭典例句分兩半，一半拿來統計，另一半考，兩半輪流；對照表的二、三字寫法全部拿掉，當成沒看過。
 * 逐列拿掉那一項也放進辭典例句，但它的統計看過同一句，只能比較前後，不能當成績。
 * 同樣分兩半，再考「只有拼音，換成漢字」：整句，和句子裡相鄰的兩、三個詞。
 */
import { splitWords } from '../../src/core/annotate.ts';
import { checkText, type Finding } from '../../src/core/check.ts';
import type { PinyinFile } from '../../src/core/hanzi.ts';
import { Lexicon, type LexiconFile } from '../../src/core/lexicon.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { searchText } from '../../src/core/text.ts';
import { adjacentWords, type Romanized, romanized, type Sentence, wholeSentences } from './exam.ts';
import { borrowedChars, singleWords } from './lexicon.ts';

/** 一個寫法在每一半最多考幾句 */
const SENTENCES = 5;
/** 拼音的考題，每一半各取幾句（平均散在整本辭典裡） */
const ROMANIZED = 300;

export interface ExampleExam {
  /** 第一個建議就是正字、標出來但第一個建議不是（或標的範圍不同）、沒標出來 */
  spelled: [first: number, different: number, silent: number];
  /** 至少有一句第一個建議就是正字的寫法 */
  rows: [found: number, total: number];
  /** 例句本來就是正字，回報了幾處 */
  falseAlarms: number;
  /** 只有拼音，換成漢字 */
  romanized: Record<'整句，帶調' | '整句，不帶調' | '兩三個詞，帶調' | '兩三個詞，不帶調', Romanized>;
}

const add = (a: Romanized, b: Romanized): Romanized => ({
  sentences: a.sentences + b.sentences,
  whole: a.whole + b.whole,
  listed: a.listed + b.listed,
  chars: a.chars + b.chars,
  right: a.right + b.right,
});

/** 平均散開取幾個 */
const spread = <T>(all: readonly T[], most: number): T[] => {
  const step = Math.max(1, Math.floor(all.length / most));
  return all.filter((_, i) => i % step === 0).slice(0, most);
};

export function exampleExam(
  full: LexiconFile,
  pinyin: PinyinFile,
  examples: readonly Sentence[],
): ExampleExam {
  const rows = full.variants.flatMap(([variant, , , , , targets]) => {
    const [only, ...rest] = targets;
    const plain = /^[\p{Script=Han}\p{Co}]{2,3}$/u.test(variant);
    return only && rest.length === 0 && plain ? [{ variant, want: only[1] }] : [];
  });
  const spelled: ExampleExam['spelled'] = [0, 0, 0];
  const tried = new Set<string>();
  const found = new Set<string>();
  let falseAlarms = 0;
  const none: Romanized = { sentences: 0, whole: 0, listed: 0, chars: 0, right: 0 };
  const sounds = {
    '整句，帶調': none,
    '整句，不帶調': none,
    '兩三個詞，帶調': none,
    '兩三個詞，不帶調': none,
  };
  for (const half of [0, 1]) {
    const seen = examples.filter((_, i) => i % 2 !== half);
    const sentences = examples.filter((_, i) => i % 2 === half);
    const unseen = sentences.map(({ han }) => han);
    const file: LexiconFile = { ...full, variants: [] };
    file.borrowed = borrowedChars(file, pinyin, seen);
    file.singles = singleWords(file, pinyin, seen);
    const lexicon = new Lexicon(file, pinyin);
    const check = (text: string): Finding[] =>
      checkText(lexicon, parseText(text, 'plain'), { mode: 'taigi', minConfidence: 'low', customTerms: [] })
        .findings;
    const exams = {
      整句: spread(wholeSentences(sentences), ROMANIZED),
      兩三個詞: spread(adjacentWords(lexicon, sentences), ROMANIZED),
    };
    for (const name of ['整句', '兩三個詞'] as const) {
      const [toned, plain] = [`${name}，帶調`, `${name}，不帶調`] as const;
      sounds[toned] = add(sounds[toned], romanized(lexicon, exams[name], true));
      sounds[plain] = add(sounds[plain], romanized(lexicon, exams[name], false));
    }
    for (const han of unseen) for (const f of check(han)) falseAlarms += f.count;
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
        const findings = check([...before, variant, ...after].join('')).filter((f) =>
          f.occurrences.some(({ column }) => column - 1 < to && column - 1 + [...f.found].length > from),
        );
        const right = findings.some((f) => f.found === variant && f.suggestions[0]?.han === want);
        if (right) found.add(variant);
        spelled[right ? 0 : findings.length > 0 ? 1 : 2]++;
      }
    }
  }
  return { spelled, rows: [found.size, tried.size], falseAlarms, romanized: sounds };
}

/** 例句裡這個詞在哪裡：切詞之後剛好是一個詞才算，只取第一處 */
function placeOf(lexicon: Lexicon, han: string, want: string): { before: string[]; after: string[] }[] {
  const chars = [...han];
  const key = searchText(want);
  const word = splitWords([...searchText(han)], lexicon.scan.headword, () => true).find((w) => w.key === key);
  return word ? [{ before: chars.slice(0, word.from), after: chars.slice(word.to) }] : [];
}
