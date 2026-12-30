/**
 * ChhoeTaigi 整理的教育部辭典舊版：只取「對應華語」。
 * 它的編號是舊版編號，與官方檔不同，所以用「漢字＋主音讀」對回官方詞條。
 * 同字同音的詞條不只一個時（閣：樓房／又、再），再比詞目類型，以及舊版標在拼音後面的 (替)(文)(白)。
 */
import { hanKey } from '../../src/core/text.ts';
import { keyTonal, parseWord } from '../../src/core/tl.ts';
import { readCsv } from '../lib/csv.ts';
import type { EntryRow } from './types.ts';

export interface GlossData {
  /** 詞目編號 → 華語詞 */
  terms: Map<number, string[]>;
  rows: number;
  withGloss: number;
  mapped: number;
  unmapped: string[];
}

interface Candidate {
  id: number;
  type: string;
  /** 與舊版的標法相同：替、文、白、俗，沒有則為空字串 */
  mark: string;
}

export function loadMandarinGloss(csv: string, entries: ReadonlyMap<number, EntryRow>): GlossData {
  const index = new Map<string, Candidate[]>();
  for (const e of entries.values()) {
    for (const r of e.readings.filter(({ kind }) => kind === 'main')) {
      const key = `${e.hanKey}|${r.keyTonal}`;
      const candidate = { id: e.id, type: e.type, mark: e.isSubstitute ? '替' : r.register };
      index.set(key, [...(index.get(key) ?? []), candidate]);
    }
  }

  const result: GlossData = { terms: new Map(), rows: 0, withGloss: 0, mapped: 0, unmapped: [] };
  for (const row of readCsv(csv)) {
    result.rows++;
    const terms = (row.HoaBun ?? '')
      .split('、')
      .map((t) => t.trim())
      .filter(Boolean);
    if (terms.length === 0) continue;
    result.withGloss++;
    const han = row.HanLoTaibunKip ?? '';
    const kip = row.KipUnicode ?? '';
    const mark = /\((替|文|白|俗)\)/.exec(kip)?.[1] ?? '';
    const type = row.KipDictWordProperty || '主詞目';
    const matches = (c: Candidate) => (c.type === type ? 2 : 0) + (c.mark === mark ? 1 : 0);
    let id: number | undefined;
    for (const alternative of kip.replace(/\([^)]*\)/g, '').split('/')) {
      const syllables = parseWord(alternative, { acceptPoj: false });
      const found = syllables ? index.get(`${hanKey(han)}|${keyTonal(syllables)}`) : undefined;
      id ??= found?.reduce((best, c) => (matches(c) > matches(best) ? c : best)).id;
    }
    if (id === undefined) {
      result.unmapped.push(`${row.DictWordID ?? ''} ${han} ${row.KipUnicode ?? ''}`);
      continue;
    }
    result.mapped++;
    result.terms.set(id, [...new Set([...(result.terms.get(id) ?? []), ...terms])]);
  }
  return result;
}
