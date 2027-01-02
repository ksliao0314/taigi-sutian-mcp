/**
 * 台灣地名的台語讀音（data/sources/places/）：Supaplextw 整理自 Wikidata，不是教育部的資料。
 * 只補教育部辭典沒有的地名。讀音要和教育部記錄的每個字的讀音相近才收，打錯的不收、不修補。規則見 docs/02-data.md 第 9 節。
 */
import { convert } from '../../src/core/convert.ts';
import { baseDistance } from '../../src/core/distance.ts';
import { hanKey, mandarinKey, searchKey } from '../../src/core/text.ts';
import { keyTonal, keyToneless, parseWord, type Syllable, toneless } from '../../src/core/tl.ts';
import type { ExtendedData, ExtendedRow } from './extended.ts';
import type { EntryRow } from './types.ts';

/** 每個字的讀音和教育部記錄過的最多差多少。地名常有特別的讀法（破車埔 Phòo），差到 0.5 的還是同一個字的音 */
const FARTHEST = 0.5;

/** 「二重埔（Jī-tîng-poo | Jī-tiunn-poo）」 */
const LINE = /^(\p{Script=Han}+)（([^（）]+)）$/u;

/** 教育部辭典裡每個字有過的讀音，不計聲調 */
function officialSounds(moe: ReadonlyMap<number, EntryRow>): Map<string, Map<string, Syllable>> {
  const sounds = new Map<string, Map<string, Syllable>>();
  for (const { han, readings } of moe.values()) {
    const chars = [...hanKey(han)];
    for (const { tl } of readings) {
      const syllables = parseWord(tl, { acceptPoj: false });
      if (syllables?.length !== chars.length) continue;
      chars.forEach((char, i) => {
        const syllable = syllables[i] as Syllable;
        const known = sounds.get(char) ?? new Map<string, Syllable>();
        sounds.set(char, known.set(toneless(syllable), syllable));
      });
    }
  }
  return sounds;
}

export function loadPlaces(text: string, moe: ReadonlyMap<number, EntryRow>): ExtendedData {
  const lines = text.split('\n').filter(Boolean);
  const official = new Set([...moe.values()].map((e) => searchKey(e.han)));
  const sounds = officialSounds(moe);
  const near = (char: string, syllable: Syllable) => {
    const known = [...(sounds.get(char)?.values() ?? [])];
    const heard = { ...syllable, tone: null, penalty: 0 };
    return known.length === 0 || known.some((k) => baseDistance(heard, k, false) <= FARTHEST);
  };
  const result: ExtendedData = { entries: [], rows: lines.length, dropped: {}, sameAsMoe: 0 };
  const drop = (reason: string) => {
    result.dropped[reason] = (result.dropped[reason] ?? 0) + 1;
  };
  for (const [i, line] of lines.entries()) {
    const [, han = '', typed = ''] = LINE.exec(line) ?? [];
    if (han === '') {
      drop('格式不同');
      continue;
    }
    if (official.has(searchKey(han))) {
      drop('教育部辭典已經有');
      continue;
    }
    const chars = [...han];
    const parsed = typed.split('|').flatMap((written) => {
      const syllables = parseWord(written, { acceptPoj: true });
      return syllables?.length === chars.length ? [{ written: written.trim(), syllables }] : [];
    });
    if (parsed.length === 0) {
      drop('拼音無法解析，或字數與音節數不同');
      continue;
    }
    const readings = parsed
      .filter(({ syllables }) => syllables.every((s, at) => near(chars[at] ?? '', s)))
      .map(({ written, syllables }): ExtendedRow['readings'][number] => ({
        // 有的寫白話字（Chhit-tó͘），換成臺羅才和其他來源一致
        tl: convert(written, 'tl').text,
        keyTonal: keyTonal(syllables),
        keyToneless: keyToneless(syllables),
      }));
    if (readings.length === 0) {
      drop('有的字不是這樣唸');
      continue;
    }
    result.entries.push({
      sourceId: 'places',
      upstreamId: String(i + 1),
      han,
      readings,
      mandarin: null,
      // 地名的華語寫法就是這幾個字，用華語找也要找得到
      mandarinKey: mandarinKey(han),
      moeEntryId: null,
    });
  }
  return result;
}
