/** 漢字標音：用教育部詞目做最長優先分詞，再查讀音。規格：docs/05-tools.md 第 5 節。 */
import { neighbour } from './borrowed.ts';
import type { Lexicon } from './lexicon.ts';
import type { LongestMatch } from './longest.ts';
import type { Register } from './reading.ts';
import { hasHan, searchText } from './text.ts';

export interface Segment {
  /** 在文字裡的起訖（以字計） */
  from: number;
  to: number;
  /** 詞目的查詢鍵；辭典查不到的漢字是 null */
  key: string | null;
}

/** 分詞。漢字以外的文字略過；known 判斷一個詞目有沒有讀音可用。 */
export function splitWords(
  chars: readonly string[],
  headwords: LongestMatch,
  known: (key: string) => boolean,
): Segment[] {
  const folded = chars.map(searchText);
  const segments: Segment[] = [];
  for (let from = 0; from < chars.length; ) {
    const word = (to: number) => folded.slice(from, to).join('');
    const length = headwords.at(folded, from, (to) => hasHan(word(to)) && known(word(to)));
    if (length > 0) segments.push({ from, to: from + length, key: word(from + length) });
    else if (/[\p{Script=Han}\p{Co}]/u.test(chars[from] ?? '')) {
      segments.push({ from, to: from + 1, key: null });
    }
    from += length || 1;
  }
  return segments;
}

export interface WordReading {
  entryId: number;
  tl: string;
  register: Register;
  /** 是不是主詞目；姓氏、地名等附錄不是 */
  main: boolean;
  /** 詞條的第一個釋義 */
  definition: string | null;
}

export interface AnnotatedWord {
  han: string;
  /** 照前後的字判斷的讀音，再來是辭典例句裡最常用的；都沒有統計時是第一個主音讀 */
  reading: WordReading;
  /** 同形同音的其他主詞目（甲：指甲／到）。字面分不出是哪一個，要讀句子 */
  homographs: WordReading[];
  /** 同一個寫法的其他讀音，含同形的其他詞條 */
  alternatives: WordReading[];
}

export interface Annotation {
  /** 每一行的詞，依原文順序；查不到的漢字原樣放入 */
  lines: (AnnotatedWord | string)[][];
  /** 辭典查不到的漢字，不重複 */
  unknown: string[];
}

export function annotateHan(lexicon: Lexicon, text: string): Annotation {
  const unknown = new Set<string>();
  const known = (key: string) => lexicon.readingsOf(key).length > 0;
  const lines = text.split(/\r\n|\r|\n/).map((line) => {
    const chars = [...line];
    const folded = chars.map(searchText);
    return splitWords(chars, lexicon.scan.headword, known).map(({ from, to, key }) => {
      const han = chars.slice(from, to).join('');
      const beside = { before: neighbour(folded, from - 1), after: neighbour(folded, to) };
      const [reading, ...others] = key === null ? [] : lexicon.readingsOf(key, beside);
      if (!reading) {
        unknown.add(han);
        return han;
      }
      const sameSound = (a: WordReading, b: WordReading) => a.tl.toLowerCase() === b.tl.toLowerCase();
      const homographs = others.filter(
        (r) => sameSound(r, reading) && r.main && r.entryId !== reading.entryId,
      );
      // 同一個讀音也出現在姓氏、地名等附錄時，只留第一個
      const alternatives = others.filter(
        (r, i) =>
          !sameSound(r, reading) &&
          others.findIndex((x) => sameSound(x, r) && x.register === r.register) === i,
      );
      return { han, reading, homographs, alternatives };
    });
  });
  return { lines, unknown: [...unknown] };
}
