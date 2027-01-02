/**
 * 辭典沒收、別的來源有收的詞，教育部自己的文字裡怎麼唸：術語「斷層海岸」寫成 tuān-tsân hái-huānn，
 * 所以「斷層」唸 tuān-tsân。規格：docs/09-decisions.md P103。
 */
import type { OfficialReading } from '../../src/core/extended.ts';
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
      .map((e) => searchKey(e.han))
      .filter((key) => [...key].length >= 2 && [...key].length <= MAX_SYLLABLES),
  );
  for (const { hanKey } of moe.entries.values()) wanted.delete(hanKey);
  const found = new Map<string, Map<string, OfficialReading>>();
  const read = (han: string, tl: string, kind: OfficialReading[3], entryId: number | null) => {
    for (const [word, spoken] of spokenWords(han, tl)) {
      const key = searchKey(word);
      if (!wanted.has(key)) continue;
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
  for (const e of entries) {
    if (isMoe(e)) for (const r of e.readings) read(e.han, r.tl, 'term', null);
  }
  for (const x of moe.examples) read(x.han, x.tl, 'example', x.entryId);
  return new Map(
    [...found].map(([key, readings]) => [
      key,
      [...readings.values()].sort((a, b) => b[1] - a[1]).slice(0, READINGS),
    ]),
  );
}
