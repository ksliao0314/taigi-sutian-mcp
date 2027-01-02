/**
 * 其他辭典的詞改用教育部的正字。教育部的標準管的是用哪個漢字，不是有沒有這個詞：
 * 同一個詞（讀音、意思都相同）教育部有收的，就是那個詞條，直接用它的寫法（莊腳是「庄跤」、生腳數是「生跤數」）；
 * 教育部沒收的詞，裡面教育部用別的字寫的，那個字直接換成正字（金嘴是「金喙」）。資料庫裡仍然留著原書的寫法。
 * 規格：docs/02-data.md 第 5 節、docs/09-decisions.md D40。
 */
import type { Spelling } from '../../src/core/extended.ts';
import {
  hanKey,
  mandarinKey,
  mandarinText,
  searchKey,
  searchText,
  stripHanMarks,
} from '../../src/core/text.ts';
import { keyTonal, parseWord } from '../../src/core/tl.ts';
import type { ExtendedData, ExtendedRow } from '../adapters/extended.ts';
import type { EntryRow, MoeData } from '../adapters/types.ts';
import { spokenWords } from './official.ts';
import type { MandarinTerm } from './terms.ts';

const WRITTEN = /[\p{Script=Han}\p{Co}\p{L}\p{N}]/u;
/** 一個字要換成哪個字，至少要有這麼多個教育部詞條這樣對，而且幾乎都對到同一個字 */
const MIN_WORDS = 3;
const MIN_SHARE = 0.8;
/** 整個詞和華語一模一樣的（總綱、牢騷、即興），多半是照字唸的書面語詞，要有更多詞條這樣對才換 */
const MIN_WORDS_LITERAL = 10;
/** 例句裡偶爾這樣寫的不算常用：次數不到正字的這個比例 */
const MAX_STRAY = 0.02;
/** 附錄是地名、姓氏、外來語：「嶺腳」是站名，不能拿來說 kha 也寫「腳」 */
const APPENDIX = '附錄';

const charsOf = (han: string) => [...hanKey(stripHanMarks(han))].filter((char) => WRITTEN.test(char));
const groupKey = ({ han, readings }: ExtendedRow) =>
  `${searchKey(han)}|${readings.map((r) => r.keyTonal).join('/')}`;

/** 同一個詞的兩種寫法，和它的音節（帶聲調）：左邊是別的寫法，右邊是教育部的 */
export type Pair = [from: readonly string[], to: readonly string[], syllables: readonly string[]];

export interface OfficialSounds {
  /** 每一處都算，含附錄與例句 */
  all: Map<string, number>;
  /** 詞目與學科術語這樣寫的，不含附錄 */
  usual: Set<string>;
}

/** 教育部的詞目、例句、學科術語裡，每個字配過的音（帶聲調）；字本身也記 */
export function officialSounds(moe: MoeData, terms: readonly ExtendedRow[]): OfficialSounds {
  const all = new Map<string, number>();
  const usual = new Set<string>();
  const add = (chars: readonly string[], syllables: readonly string[], isUsual: boolean) => {
    if (chars.length !== syllables.length) return;
    chars.forEach((char, i) => {
      for (const key of [char, char + syllables[i]]) {
        all.set(key, (all.get(key) ?? 0) + 1);
        if (isUsual) usual.add(key);
      }
    });
  };
  for (const { han, readings, type } of moe.entries.values()) {
    for (const { keyTonal: key } of readings) add(charsOf(han), key.split('-'), type !== APPENDIX);
  }
  for (const { han, readings } of terms) {
    for (const { keyTonal: key } of readings) add(charsOf(han), key.split('-'), true);
  }
  const parsed = new Map<string, string[]>();
  for (const { han, tl } of moe.examples) {
    for (const [word, spoken] of spokenWords(han, tl)) {
      let syllables = parsed.get(spoken);
      if (!syllables) {
        const read = parseWord(spoken, { acceptPoj: false });
        syllables = read ? keyTonal(read).split('-') : [];
        parsed.set(spoken, syllables);
      }
      add(charsOf(word), syllables, false);
    }
  }
  return { all, usual };
}

/** 教育部的異用字：「嘴齒」是「喙齒」的異用字 */
export const variantPairs = (moe: MoeData): Pair[] =>
  [...moe.entries.values()].flatMap(({ han, hanVariants, readings }) =>
    hanVariants.flatMap((variant) =>
      readings.map(({ keyTonal: key }): Pair => [charsOf(variant), charsOf(han), key.split('-')]),
    ),
  );

/** 逐字對照，看每個字配這個音時正字是哪個字：tshuì 的「嘴」是「喙」。沒有把握的不收 */
export function properChars(
  pairs: readonly Pair[],
  { all, usual }: OfficialSounds,
): Map<string, { to: string; words: number }> {
  /** 字與讀音 → 正字 → 哪些教育部詞條這樣寫 */
  const votes = new Map<string, Map<string, Set<string>>>();
  for (const [from, to, syllables] of pairs) {
    if (from.length !== to.length || from.length !== syllables.length) continue;
    from.forEach((char, i) => {
      const key = char + syllables[i];
      const found = votes.get(key) ?? new Map<string, Set<string>>();
      const target = to[i] ?? '';
      votes.set(key, found.set(target, (found.get(target) ?? new Set()).add(to.join(''))));
    });
  }
  return new Map(
    [...votes].flatMap(([key, found]): [string, { to: string; words: number }][] => {
      const counts = [...found].map(([to, words]): [string, number] => [to, words.size]);
      const [[to, most] = ['', 0]] = counts.sort((a, b) => b[1] - a[1]);
      const [char = ''] = key;
      const target = to + key.slice(char.length);
      const total = counts.reduce((sum, [, words]) => sum + words, 0);
      const isSure =
        char !== to &&
        most >= MIN_WORDS &&
        most >= total * MIN_SHARE &&
        // 教育部自己也這樣寫的字不換
        !usual.has(key) &&
        usual.has(target) &&
        (all.get(key) ?? 0) <= (all.get(target) ?? 0) * MAX_STRAY;
      return isSure ? [[key, { to, words: most }]] : [];
    }),
  );
}

/** 每個詞是不是教育部的哪個詞條：讀音相同，字數相同，意思也相同 */
export function sameWords(
  moe: MoeData,
  terms: readonly MandarinTerm[],
  rows: readonly ExtendedRow[],
): Map<string, EntryRow[]> {
  const byReading = new Map<string, EntryRow[]>();
  for (const entry of moe.entries.values()) {
    for (const key of new Set(entry.readings.map((r) => r.keyTonal))) {
      byReading.set(key, [...(byReading.get(key) ?? []), entry]);
    }
  }
  const meanings = new Map<number, Set<string>>();
  for (const { entryId, key } of terms) {
    meanings.set(entryId, (meanings.get(entryId) ?? new Set()).add(key));
  }
  const definitions = new Map<number, string>();
  for (const { entryId, definition } of moe.senses) {
    definitions.set(entryId, `${definitions.get(entryId) ?? ''}\n${searchText(definition)}`);
  }
  const found = new Map<string, EntryRow[]>();
  for (const row of rows) {
    const { han, readings, mandarin, mandarinKey: key } = row;
    if (mandarin === null) continue;
    const chars = charsOf(han);
    const term = key ?? mandarinKey(mandarin);
    const text = searchText(mandarin);
    const means = (id: number) =>
      meanings.get(id)?.has(term) ||
      // 單一個字太容易碰巧出現在釋義裡，同音的單字也太多
      (chars.length > 1 && [...text].length > 1 && definitions.get(id)?.includes(text));
    const same = readings
      .flatMap(({ keyTonal: reading }) => byReading.get(reading) ?? [])
      .filter((entry) => {
        const own = charsOf(entry.han);
        return own.length === chars.length && own.join('') !== chars.join('') && means(entry.id);
      });
    if (same.length === 0) continue;
    // 同一個寫法、同一個讀音的算一個詞，意思合在一起看
    const group = groupKey(row);
    found.set(group, [...new Set([...(found.get(group) ?? []), ...same])]);
  }
  return found;
}

/** 教育部只有一種寫法的才算數 */
function onlyOne(entries: readonly EntryRow[] = []): EntryRow | undefined {
  const [first, ...others] = entries;
  return others.every((other) => other.hanKey === first?.hanKey) ? first : undefined;
}

/**
 * 其他辭典的每個詞改用正字：教育部有收的，moeEntryId 指到那個詞條；沒收的，spelling 寫明換了字之後怎麼寫、
 * 還有哪些字教育部沒有這樣唸。地名是專有名詞，只對整個詞，不逐字換
 */
export function withOfficialSpelling(
  moe: MoeData,
  terms: readonly MandarinTerm[],
  extended: readonly ExtendedData[],
  kindOf: (row: ExtendedRow) => 'moe' | 'place' | 'word',
): ExtendedData[] {
  const all = extended.flatMap((data) => data.entries);
  const others = all.filter((row) => kindOf(row) !== 'moe' && row.moeEntryId === null);
  const sounds = officialSounds(
    moe,
    all.filter((row) => kindOf(row) === 'moe'),
  );
  const same = sameWords(moe, terms, others);
  const pairs = others.flatMap((row) => {
    const entry = onlyOne(same.get(groupKey(row)));
    if (!entry) return [];
    return row.readings
      .filter((r) => entry.readings.some(({ keyTonal: key }) => key === r.keyTonal))
      .map(({ keyTonal: key }): Pair => [charsOf(row.han), charsOf(entry.han), key.split('-')]);
  });
  const proper = properChars(
    [...variantPairs(moe), ...new Map(pairs.map((p) => [p.join('|'), p])).values()],
    sounds,
  );
  const headwords = new Map(
    [...moe.entries.values()].flatMap(({ id, han, readings }) =>
      readings.map(({ keyTonal: key }): [string, number] => [`${charsOf(han).join('')}|${key}`, id]),
    ),
  );

  /** 整個詞和華語相同的寫法；異體字不算不同 */
  const literal = new Set(
    others.flatMap((row) =>
      row.mandarin !== null && mandarinText(row.mandarin) === mandarinText(row.han) ? [groupKey(row)] : [],
    ),
  );
  const change = (char: string, syllable: string, isLiteral: boolean): string => {
    const rule = proper.get(char + syllable);
    if (!rule) return char;
    const isSame = mandarinText(rule.to) === mandarinText(char);
    return isSame || rule.words >= (isLiteral ? MIN_WORDS_LITERAL : MIN_WORDS) ? rule.to : char;
  };

  const spell = (row: ExtendedRow): Spelling & { entryId: number | undefined } => {
    const { han, readings } = row;
    const isLiteral = literal.has(groupKey(row));
    const tries = readings.map(({ tl, keyTonal: key }) => {
      const syllables = key.split('-');
      const spoken = tl.split(/[\s-]+/).filter(Boolean);
      const chars = charsOf(han);
      // 字數和音節數對不上的（有英文字母），沒有辦法逐字核對
      if (chars.length !== syllables.length) return { han: null, chars: [], entryId: undefined };
      const usual = chars.map((char, i) => change(char, syllables[i] ?? '', isLiteral));
      let at = 0;
      const written = [...stripHanMarks(han)]
        .map((char) => {
          if (!WRITTEN.test(char)) return char;
          const i = at++;
          return usual[i] === chars[i] ? char : (usual[i] ?? char);
        })
        .join('');
      const unlisted = usual.flatMap((char, i): Spelling['chars'] =>
        sounds.all.has(char + syllables[i]) ? [] : [[char, sounds.all.has(char) ? (spoken[i] ?? '') : '']],
      );
      const isChanged = usual.join('') !== chars.join('');
      return {
        han: isChanged ? written : null,
        chars: unlisted,
        entryId: isChanged ? headwords.get(`${usual.join('')}|${key}`) : undefined,
      };
    });
    const [best] = tries.sort((a, b) => a.chars.length - b.chars.length);
    return best ?? { han: null, chars: [], entryId: undefined };
  };

  return extended.map((data) => ({
    ...data,
    entries: data.entries.map((row) => {
      const kind = kindOf(row);
      if (kind === 'moe' || row.moeEntryId !== null) return row;
      const entry = onlyOne(same.get(groupKey(row)));
      if (entry) return { ...row, moeEntryId: entry.id };
      if (kind === 'place') return row;
      const { entryId, ...spelling } = spell(row);
      if (entryId !== undefined) return { ...row, moeEntryId: entryId };
      return spelling.han === null && spelling.chars.length === 0 ? row : { ...row, spelling };
    }),
  }));
}
