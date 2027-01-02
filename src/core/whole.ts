/**
 * 辭典沒有收、整個詞的唸法和標音逐段標的不同的詞：「拋磚引玉」逐字標是 phau tsng ín gio̍k，教育部的例句寫 phau-tsuan-ín-gio̍k。
 * 這些詞沒有自己的詞條，所以不放進標音的結果，另外說明。詞表由 scripts/lib/official.ts 產生；規格：docs/09-decisions.md P115
 */
import type { AnnotatedWord, Annotation } from './annotate.ts';
import type { Lexicon, WholeReading } from './lexicon.ts';
import { searchKey } from './text.ts';

/** 詞表裡最長的詞有幾個字 */
const MAX_CHARS = 10;

type Word = AnnotatedWord | string;

export interface WholeWord extends WholeReading {
  han: string;
}

export interface Whole {
  /** 依原文的順序，不重複 */
  words: WholeWord[];
  /** 教育部的文字寫過的詞併成一個，讀音換成教育部的；地名只有當地名時才那樣唸，不換 */
  lines: Word[][];
}

const syllables = (tl: string) =>
  tl
    .toLowerCase()
    .split(/[\s-]+/)
    .filter(Boolean)
    .join(' ');

/** 從最長的找起；中間有空白或標點的不算同一個詞 */
function longest(
  lexicon: Lexicon,
  line: string,
  words: readonly Word[],
  starts: readonly number[],
  i: number,
) {
  const from = starts[i] ?? 0;
  for (let to = words.length; to > i + 1; to--) {
    const last = words[to - 1] as Word;
    const end = (starts[to - 1] ?? 0) + (typeof last === 'string' ? last : last.han).length;
    const han = line.slice(from, end);
    if (han.length > MAX_CHARS * 2 || !/^\p{Script=Han}+$/u.test(han)) continue;
    const reading = lexicon.wholeOf(searchKey(han));
    if (reading) return { to, han, reading };
  }
  return null;
}

export function wholeWords(lexicon: Lexicon, text: string, annotation: Annotation): Whole {
  const found = new Map<string, WholeWord>();
  const lines = text.split(/\r\n|\r|\n/).map((line, n) => {
    const words = annotation.lines[n] ?? [];
    let at = 0;
    const starts = words.map((word) => {
      const han = typeof word === 'string' ? word : word.han;
      const start = line.indexOf(han, at);
      at = start + han.length;
      return start;
    });
    const merged: Word[] = [];
    for (let i = 0; i < words.length; ) {
      const whole = longest(lexicon, line, words, starts, i);
      const spelled = words
        .slice(i, whole?.to ?? i)
        .map((word) => (typeof word === 'string' ? word : word.reading.tl))
        .join(' ');
      // 前後的字讓標音選對了讀音時，不必再說
      const differs = whole !== null && syllables(spelled) !== syllables(whole.reading.tl);
      if (differs) found.set(whole.han, { han: whole.han, ...whole.reading });
      if (differs && whole.reading.kind !== 'place') {
        const { han, reading } = whole;
        const spoken = { entryId: 0, tl: reading.tl, register: '', main: true, definition: null } as const;
        merged.push({ han, reading: spoken, homographs: [], alternatives: [] });
      } else merged.push(...words.slice(i, whole?.to ?? i + 1));
      i = whole?.to ?? i + 1;
    }
    return merged;
  });
  return { words: [...found.values()], lines };
}
