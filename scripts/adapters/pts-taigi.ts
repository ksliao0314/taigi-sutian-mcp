/**
 * 公視台語台「台語新詞辭庫」（data/sources/pts-taigi/）：新聞與節目用的現代詞，照教育部的用字原則寫。
 * 文字一律保留原文，不合格的整列不收，不做修補。規則見 docs/02-data.md 第 8 節。
 */
import { keyTonal, keyToneless, parseWord } from '../../src/core/tl.ts';
import { type ExtendedData, type ExtendedRow, officialEntries } from './extended.ts';
import { termKey } from './moe-terms.ts';
import type { EntryRow } from './types.ts';

/** 來源檔的一筆。標籤（#棒球）不匯入 */
interface Word {
  id: number;
  title: string;
  /** 讀音，一個腔調一個 */
  pn: string[];
  /** 對應的華語，幾種說法用「、」隔開 */
  zh: string;
}

/** 「故意四壞、敬遠（IBB）」→ 故意四壞、敬遠。括號裡的縮寫與說明不算在查詢鍵裡 */
const meanings = (zh: string) => [...new Set(zh.split('、').map(termKey).filter(Boolean))];

export function loadPtsWords(json: string, moe: ReadonlyMap<number, EntryRow>): ExtendedData {
  const rows = JSON.parse(json) as Word[];
  const official = officialEntries(moe);
  const result: ExtendedData = { entries: [], rows: rows.length, dropped: {}, sameAsMoe: 0 };
  const drop = (reason: string) => {
    result.dropped[reason] = (result.dropped[reason] ?? 0) + 1;
  };
  for (const { id, title, pn, zh } of rows) {
    const han = title.trim();
    if (/[\p{Script=Latin}\p{N}]/u.test(han)) {
      drop('寫法含拼音、英文或數字');
      continue;
    }
    if (!/^\p{Script=Han}+$/u.test(han)) {
      drop('寫法含標點或不是漢字');
      continue;
    }
    // 並列的讀音裡字數對不上的（「釘鞋」的 su-pái-kù）是另一個說法，不是這幾個字的讀音
    const readings = pn.flatMap((typed): ExtendedRow['readings'] => {
      const tl = typed.trim();
      const syllables = parseWord(tl, { acceptPoj: false });
      if (syllables?.length !== [...han].length) return [];
      return [{ tl, keyTonal: keyTonal(syllables), keyToneless: keyToneless(syllables) }];
    });
    if (readings.length === 0) {
      drop('拼音無法解析，或字數與音節數不同');
      continue;
    }
    const moeEntryId = official(han, readings);
    if (moeEntryId !== null) result.sameAsMoe++;
    const mandarin = zh.trim();
    for (const mandarinKey of meanings(mandarin)) {
      result.entries.push({
        sourceId: 'pts-taigi',
        upstreamId: String(id),
        han,
        readings,
        mandarin,
        mandarinKey,
        moeEntryId,
      });
    }
  }
  return result;
}
