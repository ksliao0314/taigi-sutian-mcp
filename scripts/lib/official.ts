/**
 * 辭典沒收、別的來源有收的詞，教育部自己的文字裡怎麼唸：術語「斷層海岸」寫成 tuān-tsân hái-huānn，
 * 所以「斷層」唸 tuān-tsân。規格：docs/09-decisions.md P103。
 */
import { annotateHan } from '../../src/core/annotate.ts';
import type { OfficialReading } from '../../src/core/extended.ts';
import { type Lexicon, packWhole, type WholeReading } from '../../src/core/lexicon.ts';
import { searchKey, stripHanMarks } from '../../src/core/text.ts';
import { EXTENDED_SOURCES, type ExtendedData } from '../adapters/extended.ts';
import type { MoeData } from '../adapters/types.ts';

const MAX_SYLLABLES = 6;
/** 每個詞最多留幾種唸法 */
const READINGS = 3;
const WRITTEN = /[\p{Script=Han}\p{L}\p{N}]/u;

/**
 * 拼音裡用連字號連成一個詞的每一段，對回漢字。漢字與音節數對不上的整句不用。
 * 只取完整的一個詞：詞的一部分（冊疊仔的「疊仔」）唸法常常不同
 */
export function spokenWords(han: string, tl: string): [han: string, tl: string][] {
  const chars = [...stripHanMarks(han)].filter((char) => WRITTEN.test(char));
  const words = tl
    .replace(/[^\p{L}\p{M}\p{N}\s-]+/gu, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^-+|-+$/g, ''))
    .filter((word) => word !== '')
    .map((word) => ({ word, syllables: word.split(/-+/).length }));
  if (words.reduce((n, { syllables }) => n + syllables, 0) !== chars.length) return [];
  let at = 0;
  return words.map(({ word, syllables }) => {
    const from = at;
    at += syllables;
    return [chars.slice(from, at).join(''), word];
  });
}

const rest = ([, , where, kind, entryId]: OfficialReading) => [where, kind, entryId] as const;

interface Written {
  han: string;
  tl: string;
}

/** 詞目、術語、例句裡寫成一個詞的，漢字查詢鍵 → 唸法，出現最多次的在前。只收 wanted 的 */
function readOfficial(
  moe: MoeData,
  terms: readonly Written[],
  wanted: (key: string) => boolean,
): Map<string, OfficialReading[]> {
  const found = new Map<string, Map<string, OfficialReading>>();
  const read = (han: string, tl: string, kind: OfficialReading[3], entryId: number | null) => {
    for (const [word, spoken] of spokenWords(han, tl)) {
      const key = searchKey(word);
      if (!wanted(key)) continue;
      const readings = found.get(key) ?? new Map<string, OfficialReading>();
      const sound = spoken.toLowerCase();
      const known = readings.get(sound);
      // 句子開頭的大寫不是這個詞的寫法：有小寫的就用小寫的
      if (!known) readings.set(sound, [spoken, 1, han, kind, entryId]);
      else readings.set(sound, [spoken === sound ? spoken : known[0], known[1] + 1, ...rest(known)]);
      found.set(key, readings);
    }
  };
  // 依出處的清楚程度：詞目、術語、例句
  for (const e of moe.entries.values()) for (const r of e.readings) read(e.han, r.tl, 'entry', e.id);
  for (const { han, tl } of terms) read(han, tl, 'term', null);
  for (const x of moe.examples) read(x.han, x.tl, 'example', x.entryId);
  return new Map(
    [...found].map(([key, readings]) => [key, [...readings.values()].sort((a, b) => b[1] - a[1])]),
  );
}

/** 漢字查詢鍵 → 官方的唸法，出現最多次的在前 */
export function officialReadings(
  moe: MoeData,
  extended: readonly ExtendedData[],
): Map<string, OfficialReading[]> {
  const entries = extended.flatMap((data) => data.entries);
  const isMoe = ({ sourceId }: (typeof entries)[number]) => EXTENDED_SOURCES[sourceId].isMoe;
  const wanted = new Set(
    entries
      .filter((e) => !isMoe(e) && e.moeEntryId === null)
      .map((e) => searchKey(e.spelling?.han ?? e.han))
      .filter((key) => [...key].length >= 2 && [...key].length <= MAX_SYLLABLES),
  );
  for (const { hanKey } of moe.entries.values()) wanted.delete(hanKey);
  const terms = entries.filter(isMoe).flatMap(({ han, readings }) => readings.map(({ tl }) => ({ han, tl })));
  const found = readOfficial(moe, terms, (key) => wanted.has(key));
  return new Map([...found].map(([key, readings]) => [key, readings.slice(0, READINGS)]));
}

/** 術語和地名整個收的時候，最多幾個字 */
const MAX_WHOLE = 10;
const syllablesOf = (tl: string) =>
  tl
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((syllable) => syllable !== '');

/**
 * 辭典沒有收、整個詞的唸法和標音逐段標的不同的詞：教育部的文字裡寫過的（斷層 tuān-tsân），和地名詞庫的。
 * 教育部的文字也有照標音那樣唸的不收；兩個字、只有例句這樣寫的也不收，那多半是兩個詞寫在一起。
 * 例句裡同樣的字多半照標音唸的，也不收：「三千」是地名，平常是數目。規格：docs/09-decisions.md P115
 */
export function wholeReadings(
  lexicon: Lexicon,
  moe: MoeData,
  terms: readonly Written[],
  places: readonly Written[],
): string {
  const entries = new Set([...moe.entries.values()].map(({ hanKey }) => hanKey));
  const fits = (key: string, most: number) => {
    const { length } = [...key];
    return length >= 2 && length <= most && /^\p{Script=Han}+$/u.test(key) && !entries.has(key);
  };
  const official = readOfficial(moe, terms, (key) => fits(key, MAX_SYLLABLES));
  for (const { han, tl } of terms) {
    const key = searchKey(han);
    // 寫成好幾個詞的術語（斷層海岸）；寫成一個詞的上面已經收了
    if (!fits(key, MAX_WHOLE) || /[^\p{L}\p{M}\s-]/u.test(tl) || spokenWords(han, tl).length < 2) continue;
    official.set(key, [...(official.get(key) ?? []), [tl, 1, han, 'term', null]]);
  }
  const words = new Map<string, WholeReading>();
  const usual = new Map<string, string>();
  const add = (key: string, tls: readonly string[], word: WholeReading) => {
    const spoken = (annotateHan(lexicon, key).lines[0] ?? [])
      .flatMap((w) => (typeof w === 'string' ? [...w].map(() => '') : syllablesOf(w.reading.tl)))
      .join(' ');
    if (tls.some((tl) => syllablesOf(tl).join(' ') === spoken)) return;
    usual.set(key, spoken);
    words.set(key, word);
  };
  for (const [key, readings] of official) {
    const [first] = readings;
    if (!first || (first[3] === 'example' && [...key].length < 3)) continue;
    const [tl, , where, kind, entryId] = first;
    add(
      key,
      readings.map((reading) => reading[0]),
      // 例句可能很長，有詞條的連結就夠了
      {
        tl,
        kind,
        where: kind === 'example' || searchKey(where) === key ? '' : stripHanMarks(where),
        entryId,
      },
    );
  }
  for (const { han, tl } of places) {
    const key = searchKey(han);
    if (fits(key, MAX_WHOLE) && !official.has(key))
      add(key, [tl], { tl, kind: 'place', where: '', entryId: null });
  }
  const times = new Map<string, number>();
  for (const { han, tl } of moe.examples) {
    const chars = [...searchKey(han)].filter((char) => WRITTEN.test(char));
    const spoken = syllablesOf(tl);
    if (chars.length !== spoken.length) continue;
    for (let from = 0; from < chars.length; from++) {
      for (let to = from + 2; to <= Math.min(chars.length, from + MAX_WHOLE); to++) {
        const key = chars.slice(from, to).join('');
        const word = words.get(key);
        if (!word) continue;
        const sound = spoken.slice(from, to).join(' ');
        const vote = sound === usual.get(key) ? -1 : sound === syllablesOf(word.tl).join(' ') ? 1 : 0;
        times.set(key, (times.get(key) ?? 0) + vote);
      }
    }
  }
  for (const [key, votes] of times) if (votes < 0) words.delete(key);
  return packWhole(words);
}
