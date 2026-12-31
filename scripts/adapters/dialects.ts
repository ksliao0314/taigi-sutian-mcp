/**
 * 官方檔「詞彙比較」工作表：982 個華語詞在十個腔調怎麼說 → 華語詞對到哪個詞條（docs/02-data.md 第 3 節）。
 * 表裡沒有詞目編號，只能用漢字和讀音對。漢字相同、讀音對不上的不收：
 * 「大秤」的「大量」唸 tuā-niū，不是詞目「大量」tāi-liōng。
 */
import { hanKey } from '../../src/core/text.ts';
import type { Row } from '../lib/ods.ts';
import { type DialectTerm, type EntryRow, TYPE_RANK } from './types.ts';

/** 讀音只留字母。泉腔的 ir、er、or 在詞目裡寫成 i（u）、e、o；音節結尾的 -h 常脫落（啥物 siánn-mí、siánn-mih） */
const letters = (tl: string) =>
  tl
    .normalize('NFD')
    .toLowerCase()
    .replace(/\p{M}+/gu, '')
    .replace(/h(?![a-z])/g, '')
    .replace(/[^a-z]+/g, '')
    .replace(/([eio])r/g, '$1');

export function loadDialects(rows: readonly Row[], entries: ReadonlyMap<number, EntryRow>) {
  const byHan = new Map<string, EntryRow[]>();
  for (const e of entries.values()) byHan.set(e.hanKey, [...(byHan.get(e.hanKey) ?? []), e]);

  /** 華語詞與漢字 → 哪些腔調、怎麼唸 */
  const words = new Map<string, { term: string; han: string; dialects: Set<string>; readings: string[] }>();
  for (const { 華語詞目: term = '', 腔: dialect = '', 漢字: han = '', 羅馬字: tl = '' } of rows) {
    const key = `${term}\t${hanKey(han)}`;
    const word = words.get(key) ?? { term, han, dialects: new Set(), readings: [] };
    words.set(key, word);
    word.dialects.add(dialect);
    word.readings.push(tl);
  }

  const terms: DialectTerm[] = [];
  const counts = { mapped: 0, other_reading: 0, not_headword: 0 };
  for (const { term, han, dialects, readings } of words.values()) {
    const same = byHan.get(hanKey(han)) ?? [];
    // 沒有標讀音的詞目（近反義詞不單列詞目者）沒得比，只看漢字
    const alike = (key: (tl: string) => string) => {
      const heard = new Set(readings.map(key));
      return (e: EntryRow) => e.readings.some((r) => heard.has(key(r.tl)));
    };
    const loose = same.filter((e) => e.readings.length === 0 || alike(letters)(e));
    // 同形的詞條不只一個時，聲調也相同的優先，再來是一般詞目優先於姓氏、地名（附錄）
    const strict = loose.filter(alike((tl) => tl.toLowerCase()));
    const close = strict.length > 0 ? strict : loose;
    const rank = (e: EntryRow) => TYPE_RANK[e.type] ?? 5;
    const matched = close.filter((e) => close.every((other) => rank(e) <= rank(other)));
    counts[matched.length > 0 ? 'mapped' : same.length > 0 ? 'other_reading' : 'not_headword']++;
    for (const { id } of matched) terms.push({ entryId: id, term, dialects: dialects.size });
  }
  return { terms, counts };
}
