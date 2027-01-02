/**
 * 好幾個詞連在一起的寫法（無代誌、毋免客氣）：不是詞目，所以查不到，但寫法可能沒有問題。
 * 依據有兩種：辭典的例句就這樣寫，或拆開來每個詞辭典都有收。規格：docs/05-tools.md 第 1 節。
 */
import { type AnnotatedWord, annotateHan, splitLine, wordFrequency } from './annotate.ts';
import type { Lexicon } from './lexicon.ts';
import { timesIn } from './singles.ts';
import { bareText } from './sound.ts';
import { searchText } from './text.ts';

/**
 * 拆出來的單字，在例句裡至少出現這麼多次才算平常就單獨使用。借音字也拆得開（甲＋意），但那些字很少單獨用：
 * 對照表的 494 個借音寫法，在這個門檻下只有 1% 分不出來（docs/12-optimization.md）
 */
const COMMON_ALONE = 300;
/**
 * 不常單獨使用的單字，跟旁邊的詞在例句裡接過這麼多次也算：「每一工」的「每」只出現 17 次，11 次後面是「一」。
 * 4,862 個借音寫法連同前後一個字，這個門檻一個都不會放行（docs/12-optimization.md）
 */
const MET = 3;

export interface Phrase {
  /** 去掉標點與空白的寫法 */
  text: string;
  /** 拆開來的詞，查不到的字不列 */
  words: AnnotatedWord[];
  /** 每個詞辭典都有收，而且拆出來的單字都是平常單獨使用的，或例句裡就這樣跟旁邊的詞接 */
  plain: boolean;
  /** 每個詞辭典都有收，但有不常單獨使用的單字：分不出是正確的寫法，還是剛好拆得開的借音字（甲＋意） */
  apart: boolean;
}

/** 拆成辭典有收的詞。不全是漢字、或拆不成兩個以上的，回傳 null */
export function splitPhrase(lexicon: Lexicon, query: string): Phrase | null {
  const text = bareText(query);
  if (!/^[\p{Script=Han}\p{Co}]{2,}$/u.test(text)) return null;
  const { lines, unknown } = annotateHan(lexicon, text);
  const parts = lines[0] ?? [];
  if (parts.length < 2) return null;
  const words = parts.filter((part) => typeof part !== 'string');
  const keys = words.map(({ han }) => searchText(han));
  const common = (key: string) => [...key].length > 1 || wordFrequency(lexicon, key) >= COMMON_ALONE;
  const met = (left: string | undefined, right: string | undefined) =>
    left === undefined || right === undefined || haveMet(lexicon, left, right);
  const plain = keys.every((key, i) => common(key) || (met(keys[i - 1], key) && met(key, keys[i + 1])));
  const known = unknown.length === 0;
  return { text, words, plain: known && plain, apart: known && !plain };
}

/** 例句裡這兩個詞前後接在一起過，而且不是偶然一兩次 */
function haveMet({ singles }: Lexicon, left: string, right: string): boolean {
  const after = timesIn(singles.around(left)?.after ?? '', [...right][0] ?? '');
  const before = timesIn(singles.around(right)?.before ?? '', [...left].at(-1) ?? '');
  return Math.min(after, before) >= MET;
}

/** 表示否定的字。後面接什麼詞用哪一個，是固定的搭配 */
const NEGATORS = ['毋', '無', '袂', '莫', '未'];

/**
 * 拆得開，但否定的字和辭典收的不同：「毋要緊」的詞目是「無要緊」「袂要緊」。
 * written 是短語裡的這一段，owners 是辭典收的詞條
 */
export function otherNegation(
  lexicon: Lexicon,
  words: readonly AnnotatedWord[],
): { written: string; owners: number[] } | null {
  for (const [at, { han }] of words.entries()) {
    if (!NEGATORS.includes(han)) continue;
    for (let end = words.length; end > at + 1; end--) {
      const rest = words
        .slice(at + 1, end)
        .map((word) => word.han)
        .join('');
      const owners = NEGATORS.filter((other) => other !== han).flatMap((other) =>
        lexicon.byHan(other + rest),
      );
      if (owners.length > 0) return { written: han + rest, owners };
    }
  }
  return null;
}

/** 句子裡有沒有這個短語，而且頭尾都落在詞的邊界：「西安怎麼去」裡的「安怎」不算 */
export function occursIn(lexicon: Lexicon, sentence: string, phrase: string): boolean {
  const chars = [...sentence];
  const folded = chars.map(searchText);
  const wanted = [...searchText(phrase)];
  const segments = splitLine(lexicon, chars);
  const starts = new Set(segments.map(({ from }) => from));
  const ends = new Set(segments.map(({ to }) => to));
  return folded.some(
    (_, at) => starts.has(at) && ends.has(at + wanted.length) && wanted.every((c, i) => folded[at + i] === c),
  );
}
