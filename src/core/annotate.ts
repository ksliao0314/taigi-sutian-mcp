/** 漢字標音：用教育部詞目分詞，再查讀音。規格：docs/05-tools.md 第 5 節。 */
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

/**
 * 標音用的分詞：取詞數最少的分法；詞數一樣多時，取各詞常用度相乘最大的。
 * 最長優先會把「有機會」切成「有機＋會」，這裡切成「有＋機會」。frequency 是詞目在辭典例句裡出現幾次。
 */
export function splitFewest(
  chars: readonly string[],
  headwords: LongestMatch,
  known: (key: string) => boolean,
  frequency: (key: string) => number,
): Segment[] {
  const folded = chars.map(searchText);
  const size = chars.length;
  // 從後面往前算：從這個位置到結尾最少幾個詞、常用度的對數和、這個位置的詞到哪裡
  const words = new Uint32Array(size + 1);
  const weight = new Float64Array(size + 1);
  const next = new Uint32Array(size + 1);
  const keys = new Array<string | null | undefined>(size);
  for (let from = size - 1; from >= 0; from--) {
    let found = false;
    for (const length of headwords.lengths(folded, from)) {
      const key = folded.slice(from, from + length).join('');
      if (!hasHan(key) || !known(key)) continue;
      const to = from + length;
      const count = (words[to] ?? 0) + 1;
      const sum = (weight[to] ?? 0) + Math.log(frequency(key) + 0.5);
      if (found && (count > (words[from] ?? 0) || (count === words[from] && sum <= (weight[from] ?? 0)))) {
        continue;
      }
      found = true;
      words[from] = count;
      weight[from] = sum;
      next[from] = to;
      keys[from] = key;
    }
    if (found) continue;
    // 查不到的漢字自己算一個詞；其他文字不算
    const han = /[\p{Script=Han}\p{Co}]/u.test(chars[from] ?? '');
    words[from] = (words[from + 1] ?? 0) + Number(han);
    weight[from] = (weight[from + 1] ?? 0) + (han ? Math.log(0.5) : 0);
    next[from] = from + 1;
    keys[from] = han ? null : undefined;
  }
  const segments: Segment[] = [];
  for (let from = 0; from < size; from = next[from] ?? size) {
    const key = keys[from];
    if (key !== undefined) segments.push({ from, to: next[from] ?? size, key });
  }
  return segments;
}

/**
 * 逐字唸的數字（年份、電話、編號）用的讀音，都是辭典收的：「一一三專線」it it sam，「空」khòng 是「數字零」。
 * 「一八三九年」不唸 tsi̍t peh sann káu。
 */
const DIGITS: Readonly<Record<string, string>> = {
  一: 'it',
  二: 'jī',
  三: 'sam',
  四: 'sù',
  五: 'ngóo',
  六: 'lio̍k',
  七: 'tshit',
  八: 'pat',
  九: 'kiú',
  空: 'khòng',
  零: 'lîng',
};
/** 這些字後面的「一」是數字的尾數，唸 it：十一、千一（例句的拼音）。整百整千的開頭（一百）唸 tsi̍t */
const PLACES = /^[十廿卅百千萬零]$/u;
/** 「一月」是月份，唸 it；「一月日」是一個月，本身是詞目；「一月外日」也是在算幾個月 */
const MONTH = /^月(?![外半])/u;

/** 幾個數字連著寫才算逐字唸。兩個的多半是口語的約數（三四个） */
const DIGIT_RUN = 3;
/** 數字中間可以夾的零：辭典沒有收，不標音 */
const ZERO = /^[〇○]$/u;

/**
 * 逐字唸的數字：連著寫的數字（夾在中間的 〇、○ 也算）至少 DIGIT_RUN 個時，整串拆成單字，各取數字的讀音。
 * 整串本身是詞目（五四三）、或有詞跨到數字外面（一四界）時不拆。裡面剛好有詞目的照拆：「二空三八年」的「三八」。
 */
function spellDigits(
  chars: readonly string[],
  folded: readonly string[],
  segments: readonly Segment[],
): { segments: readonly Segment[]; spelled: ReadonlySet<Segment> } {
  const spelled = new Set<Segment>();
  const isDigit = (at: number) => (folded[at] ?? '') in DIGITS || ZERO.test(chars[at] ?? '');
  const out: Segment[] = [];
  let next = 0;
  for (let from = 0; from < chars.length; ) {
    let to = from;
    while (to < chars.length && isDigit(to)) to++;
    if (to - from < DIGIT_RUN) {
      from = Math.max(to, from + 1);
      continue;
    }
    while (next < segments.length && (segments[next] as Segment).to <= from)
      out.push(segments[next++] as Segment);
    let end = next;
    while (end < segments.length && (segments[end] as Segment).from < to) end++;
    const inside = segments.slice(next, end);
    const whole = inside.length === 1 && inside[0]?.from === from && inside[0]?.to === to;
    const crossing = inside.some((segment) => segment.from < from || segment.to > to);
    if (whole || crossing) {
      out.push(...inside);
    } else {
      for (let at = from; at < to; at++) {
        const key = folded[at] ?? '';
        if (key in DIGITS) {
          const segment = { from: at, to: at + 1, key };
          spelled.add(segment);
          out.push(segment);
        } else if (chars[at] === '〇') {
          out.push({ from: at, to: at + 1, key: null });
        }
      }
    }
    next = end;
    from = to;
  }
  out.push(...segments.slice(next));
  return { segments: out, spelled };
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

/** 一個寫法在辭典例句裡出現幾次；同形的詞條取最多的 */
export const wordFrequency = (lexicon: Lexicon, key: string): number =>
  lexicon.byHan(key).reduce((most, owner) => Math.max(most, lexicon.frequency(owner)), 0);

/** 標音用的分詞，用詞表裡有讀音的詞目。只送一個詞來的，就是在問那個詞；車站、節氣這些附錄的名稱不算 */
export function splitLine(lexicon: Lexicon, chars: readonly string[]): Segment[] {
  const whole = searchText(chars.join('').replace(/[\s\p{P}]+/gu, ''));
  return splitFewest(
    chars,
    lexicon.scan.headword,
    (key) => {
      const readings = lexicon.readingsOf(key);
      if (readings.length === 0) return false;
      return !lexicon.isApart(key) || (key === whole && !lexicon.isAppendix(key));
    },
    (key) => wordFrequency(lexicon, key),
  );
}

export function annotateHan(lexicon: Lexicon, text: string): Annotation {
  const unknown = new Set<string>();
  const lines = text.split(/\r\n|\r|\n/).map((line) => {
    const chars = [...line];
    const folded = chars.map(searchText);
    const { segments, spelled } = spellDigits(chars, folded, splitLine(lexicon, chars));
    return segments.map((segment) => {
      const { from, to, key } = segment;
      const han = chars.slice(from, to).join('');
      const beside = { before: neighbour(folded, from - 1), after: neighbour(folded, to) };
      const readings = key === null ? [] : lexicon.readingsOf(key, beside);
      const counted =
        key === '一' && (PLACES.test(beside.before) || MONTH.test(folded.slice(to, to + 2).join('')));
      if (key !== null && (counted || spelled.has(segment))) {
        const spoken = readings.findIndex((r) => r.tl === DIGITS[key]);
        if (spoken > 0) readings.unshift(...readings.splice(spoken, 1));
      }
      // 辭典例句的「的」後面還有字時多半寫 ê（2,693 比 227），在句尾多半是輕聲 --ê（450 比 25）
      if (key === '的') {
        const spoken = readings.findIndex((r) => r.tl === (beside.after === '' ? '--ê' : 'ê'));
        if (spoken > 0) readings.unshift(...readings.splice(spoken, 1));
      }
      const [reading, ...others] = readings;
      if (!reading) {
        unknown.add(han);
        return han;
      }
      const sameSound = (a: WordReading, b: WordReading) => a.tl.toLowerCase() === b.tl.toLowerCase();
      // 同音的附錄（姓氏、地名）不列；註記不同的要列：「恨」hūn 有文讀和白讀兩條
      const homographs = others.filter(
        (r) =>
          sameSound(r, reading) &&
          r.entryId !== reading.entryId &&
          (r.main || (r.register !== '' && r.register !== reading.register)),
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
