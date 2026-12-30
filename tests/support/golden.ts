/** 題庫的讀取與以音找字的評分，評分方式與 reference/eval.py 相同。 */
import { readFileSync } from 'node:fs';
import type { QuerySyllable } from '../../src/core/distance.ts';
import type { Lexicon } from '../../src/core/lexicon.ts';
import { stripHanMarks } from '../../src/core/text.ts';
import { hasToneInfo, parseWord } from '../../src/core/tl.ts';

export interface Expected {
  id: string;
  han: string;
  tl: string;
}

export function readGolden<T>(name: string): T[] {
  return readFileSync(`tests/golden/${name}`, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}

export function romanized(text: string): QuerySyllable[][] {
  const tone = hasToneInfo(text);
  return (parseWord(text, { acceptPoj: true }) ?? []).map((s) => [
    { ...s, tone: tone ? s.tone : null, penalty: 0 },
  ]);
}

export function rankOf(lexicon: Lexicon, hits: readonly { owner: number }[], expected: Expected): number {
  const index = hits.findIndex(({ owner }) => {
    const entry = lexicon.entry(owner);
    return entry.id === Number(expected.id) || stripHanMarks(entry.han) === expected.han;
  });
  return index < 0 ? Number.POSITIVE_INFINITY : index + 1;
}

/** 名次在前 k 名的百分比 */
export function topRate(ranks: readonly number[], k: number): number {
  return (100 * ranks.filter((r) => r <= k).length) / ranks.length;
}
