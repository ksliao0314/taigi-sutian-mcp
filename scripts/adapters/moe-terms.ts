/**
 * 教育部「學科術語臺灣台語對譯」的彙整檔（data/sources/moe-terms/）。這是教育部自己發布的對譯，
 * 但不是《臺灣台語常用詞辭典》的詞目，所以另立一層來源 moe-terms，不和辭典詞條混在一起。
 * 文字一律保留原文；寫法和讀音對不起來、或讀音解析不了的不收，不做修補。規則見 docs/02-data.md 第 7 節。
 */
import { hanKey, mandarinKey, searchKey } from '../../src/core/text.ts';
import { keyTonal, keyToneless, parseWord } from '../../src/core/tl.ts';
import { readOds } from '../lib/ods.ts';
import type { ExtendedData, ExtendedRow } from './extended.ts';
import type { EntryRow } from './types.ts';

export const TERMS_DIR = 'moe-terms';
const COLUMNS = ['序號', '學科術語', '參考解釋', '臺灣台語詞彙', '臺羅'] as const;

type Reading = ExtendedRow['readings'][number];
const PURE_HAN = /^\p{Script=Han}+$/u;

/** 一格裡一行一個寫法或讀音 */
const lines = (cell: string | undefined) =>
  (cell ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** 術語後面括號裡的符號不算在查詢鍵裡：「公分（cm）」用「公分」找得到 */
export function termKey(term: string): string {
  return mandarinKey(term.replace(/[（(][^（(]*[)）]$/u, '').trim() || term);
}

function parse(tl: string): Reading | null {
  // 官方檔有一筆讀音中間夾了定位字元（指示符號），不修補，當成解析不了
  const syllables = tl.includes('\t') ? null : parseWord(tl, { acceptPoj: false });
  return syllables && { tl, keyTonal: keyTonal(syllables), keyToneless: keyToneless(syllables) };
}

/** 辭典裡每個字有過的讀音（不計聲調），用來判斷一個讀音是哪個寫法的 */
function knownSyllables(moe: ReadonlyMap<number, EntryRow>): Map<string, Set<string>> {
  const known = new Map<string, Set<string>>();
  for (const entry of moe.values()) {
    const chars = [...hanKey(entry.han)];
    for (const reading of entry.readings) {
      const syllables = reading.keyToneless.split('-');
      if (syllables.length !== chars.length) continue;
      chars.forEach((char, i) => {
        const set = known.get(char) ?? new Set<string>();
        known.set(char, set);
        set.add(syllables[i] ?? '');
      });
    }
  }
  return known;
}

/**
 * 幾個寫法、更多個讀音（「小學／國校」配 sió-ha̍k／sió-o̍h／kok-hāu）：讀音依序分給各個寫法，
 * 每個寫法至少一個，字數要和音節數相同。有幾種分法時，取辭典認得最多字音的那一種；分不出高下就不收。
 */
function assign(
  hans: readonly string[],
  readings: readonly (Reading | null)[],
  known: ReadonlyMap<string, ReadonlySet<string>>,
): Reading[][] | null {
  const match = (han: string, reading: Reading | null): number | null => {
    const chars = [...hanKey(han)];
    const syllables = reading?.keyToneless.split('-') ?? [];
    if (!reading || syllables.length !== chars.length) return null;
    // 認得的字音加一分，不認得的扣一分：只有一半對得上的讀音，不會因為多分一個就比較高分
    return chars.reduce((sum, char, i) => sum + (known.get(char)?.has(syllables[i] ?? '') ? 1 : -1), 0);
  };
  /** best[i][j]：前 i 個寫法用掉前 j 個讀音的最高分，與有幾種分法得到這個分數 */
  const best = hans.map(() => readings.map(() => ({ score: Number.NEGATIVE_INFINITY, ways: 0, from: -1 })));
  const start = { score: 0, ways: 1, from: -1 };
  const at = (i: number, j: number) => (i < 0 ? (j < 0 ? start : undefined) : best[i]?.[j]);
  hans.forEach((han, i) => {
    readings.forEach((_, j) => {
      let group = 0;
      for (let from = j; from >= i; from--) {
        const score = match(han, readings[from] ?? null);
        if (score === null) break;
        group += score;
        const before = at(i - 1, from - 1);
        const cell = best[i]?.[j];
        if (!before || before.ways === 0 || !cell) continue;
        const total = before.score + group;
        if (total > cell.score) Object.assign(cell, { score: total, ways: before.ways, from });
        else if (total === cell.score) cell.ways += before.ways;
      }
    });
  });
  const groups: Reading[][] = [];
  let end = readings.length - 1;
  for (let i = hans.length - 1; i >= 0; i--) {
    const cell = at(i, end);
    if (cell?.ways !== 1) return null;
    groups.unshift(readings.slice(cell.from, end + 1).flatMap((r) => r ?? []));
    end = cell.from - 1;
  }
  return groups;
}

/** 每個寫法的讀音。一樣多就一個對一個，只有一個寫法就全部是它的 */
function pair(
  hans: readonly string[],
  readings: readonly (Reading | null)[],
  known: ReadonlyMap<string, ReadonlySet<string>>,
): Reading[][] | null {
  if (hans.length === 1) return [readings.flatMap((r) => r ?? [])];
  if (hans.length === readings.length) return readings.map((r) => (r ? [r] : []));
  // 夾羅馬字的寫法（「水溶性bî-tá-bín」）沒辦法用字數判斷
  if (readings.length < hans.length || hans.some((han) => !PURE_HAN.test(hanKey(han)))) return null;
  return assign(hans, readings, known);
}

/** 這個寫法不收的原因；可以收就回 null */
function refuse(han: string, own: readonly (Reading | null)[], readings: readonly Reading[]): string | null {
  const length = [...hanKey(han)].length;
  if (/[\p{Script=Latin}\p{N}]/u.test(han)) return '寫法含英文或數字';
  if (!PURE_HAN.test(hanKey(han))) return '寫法含標點或不是漢字';
  if (own.some((r) => r === null)) return '拼音無法解析';
  if (readings.length === 0 || readings.some((r) => r.keyTonal.split('-').length !== length)) {
    return '字數與音節數不同';
  }
  return null;
}

export function loadTerms(bytes: Uint8Array, moe: ReadonlyMap<number, EntryRow>): ExtendedData {
  const [rows] = readOds(bytes).values();
  const missing = COLUMNS.filter((column) => !(column in (rows?.[0] ?? {})));
  if (!rows || missing.length > 0) throw new Error(`學科術語彙整檔少了欄位：${missing.join('、')}`);

  const official = new Map<string, number>();
  for (const e of [...moe.values()].sort((a, b) => a.ord - b.ord)) {
    for (const r of e.readings) {
      const key = `${searchKey(e.han)}|${r.keyTonal}`;
      if (!official.has(key)) official.set(key, e.id);
    }
  }
  const known = knownSyllables(moe);

  const result: ExtendedData = { entries: [], rows: rows.length, dropped: {}, sameAsMoe: 0 };
  const drop = (reason: string, count = 1) => {
    result.dropped[reason] = (result.dropped[reason] ?? 0) + count;
  };
  for (const row of rows) {
    const term = (row.學科術語 ?? '').trim();
    const hans = lines(row.臺灣台語詞彙);
    const tls = lines(row.臺羅);
    if (!term || hans.length === 0 || tls.length === 0) {
      drop('沒有術語、寫法或讀音');
      continue;
    }
    const parsed = tls.map(parse);
    const groups = pair(hans, parsed, known);
    if (!groups) {
      drop('幾個寫法和讀音對不起來', hans.length);
      continue;
    }
    for (const [i, han] of hans.entries()) {
      const readings = groups[i] ?? [];
      // 並列的讀音有一個解析不了，整個寫法都不收
      const reason = refuse(han, hans.length === 1 ? parsed : [parsed[i] ?? null], readings);
      if (reason) {
        drop(reason);
        continue;
      }
      const moeEntryId =
        readings.map((r) => official.get(`${searchKey(han)}|${r.keyTonal}`)).find((id) => id !== undefined) ??
        null;
      if (moeEntryId !== null) result.sameAsMoe++;
      result.entries.push({
        sourceId: 'moe-terms',
        upstreamId: (row.序號 ?? '').trim(),
        han,
        readings,
        mandarin: term,
        mandarinKey: termKey(term),
        gloss: (row.參考解釋 ?? '').trim() || null,
        moeEntryId,
      });
    }
  }
  return result;
}
