/**
 * 辭典以外的詞：教育部學科術語對譯（moe-terms.ts），與擴充詞庫：公視台語台「台語新詞辭庫」（pts-taigi.ts）、
 * 台灣地名（places.ts）、iTaigi 華台對照典、台華線頂對照典（ChhoeTaigi 整理）。擴充詞庫是其他辭典收的詞，用字照教育部的正字顯示（scripts/lib/spelling.ts）。
 * 這裡是各來源的資料，和讀 ChhoeTaigi 兩份詞庫的程式。過濾規則見 docs/02-data.md 第 5 節。文字一律保留原文，不合格的整列不收，不做修補。
 * iTaigi 的 DataProvidedBy 欄是貢獻者的名字，這裡不讀取，所以不會進資料庫。
 */
import type { Spelling } from '../../src/core/extended.ts';
import { hanKey, searchKey } from '../../src/core/text.ts';
import { keyTonal, keyToneless, parseWord } from '../../src/core/tl.ts';
import { readCsv } from '../lib/csv.ts';
import type { EntryRow } from './types.ts';

/** 順序就是同一個寫法兩個來源都有時留誰的：教育部的學科術語在前，再來是有專人編審的公視 */
export const EXTENDED_SOURCES = {
  'moe-terms': {
    file: 'moe-terms/ttg_20241219.ods',
    name: '教育部學科術語臺灣台語對譯',
    license: '教育部網站資料開放宣告',
    licenseUrl: 'https://stti.moe.edu.tw/website-information-opening-announcement/?lang=sutgi',
    upstream: 'https://stti.moe.edu.tw/',
    isMoe: true,
  },
  'pts-taigi': {
    file: 'pts-taigi/scrape-20260618T093605Z.json',
    name: '公視台語台「台語新詞辭庫」（Kemdict 整理）',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    upstream: 'https://taigiwords.taigitv.org.tw/zh_tw/dic',
    isMoe: false,
  },
  places: {
    file: 'places/places_and_address.txt',
    name: '台灣地名台語讀音（Supaplextw 整理自 Wikidata）',
    license: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    upstream: 'https://github.com/moztw/cc0-sentences',
    isMoe: false,
  },
  itaigi: {
    file: 'chhoetaigi/ChhoeTaigiDatabase/ChhoeTaigi_iTaigiHoataiTuichiautian.csv',
    name: 'iTaigi 華台對照典（ChhoeTaigi 整理）',
    license: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    upstream: 'https://itaigi.tw/',
    isMoe: false,
  },
  taihoa: {
    file: 'chhoetaigi/ChhoeTaigiDatabase/ChhoeTaigi_TaihoaSoanntengTuichiautian.csv',
    name: '台華線頂對照典（鄭良偉、楊允言，ChhoeTaigi 整理）',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    upstream: 'http://ip194097.ntcu.edu.tw/ungian/soannteng/chil/Taihoa.asp',
    isMoe: false,
  },
} as const;
export type ExtendedSource = keyof typeof EXTENDED_SOURCES;
/** ChhoeTaigi 整理的擴充詞庫，要先下載才有 */
export type ChhoeTaigiSource = 'itaigi' | 'taihoa';

export interface ExtendedRow {
  sourceId: ExtendedSource;
  upstreamId: string;
  han: string;
  /** 第一個是主要讀音，其餘是同一列並列的其他講法 */
  readings: { tl: string; keyTonal: string; keyToneless: string }[];
  mandarin: string | null;
  /** 對應華語的查詢鍵和原文不同時才有：學科術語後面括號裡的符號不算 */
  mandarinKey?: string;
  /** 來源附的華語解釋，原文。只有學科術語有 */
  gloss?: string | null;
  /** 教育部收的同一個詞：漢字與讀音相同，或教育部用別的字寫（scripts/lib/spelling.ts） */
  moeEntryId: number | null;
  /** 教育部沒收的詞，用正字怎麼寫、哪些字教育部沒有；han 照原書，不改 */
  spelling?: Spelling;
}

export interface ExtendedData {
  entries: ExtendedRow[];
  rows: number;
  /** 沒有收的原因 → 列數 */
  dropped: Record<string, number>;
  /** 與教育部詞條相同的列數 */
  sameAsMoe: number;
}

/** 「華語詞」欄偶爾是空字串或只有標點 */
const HAS_TEXT = /[\p{L}\p{N}]/u;

/**
 * 並列的寫法逐一解析；帶調符的欄位與數字調的欄位必須是同一個音。第二個起只寫了不同的那個音節的
 * （「tsia̍h-pá--buē / bē」）不收：那不是整個詞的讀音，也不自己補全
 */
function parseReadings(unicode: string, numbered: string): ExtendedRow['readings'] | null {
  const shown = unicode.split('/').map((t) => t.trim());
  const typed = numbered.split('/').map((t) => t.trim());
  if (shown.length !== typed.length) return null;
  const readings: ExtendedRow['readings'] = [];
  let count = 0;
  for (const [i, tl] of shown.entries()) {
    const syllables = parseWord(tl, { acceptPoj: false });
    const check = parseWord(typed[i] ?? '', { acceptPoj: false });
    if (!syllables || !check || keyTonal(syllables) !== keyTonal(check)) return null;
    if (i > 0 && syllables.length !== count) continue;
    count = syllables.length;
    readings.push({ tl, keyTonal: keyTonal(syllables), keyToneless: keyToneless(syllables) });
  }
  return readings;
}

/** 漢字與讀音都相同的教育部詞條；有好幾個時取主詞目在前的。沒有就是 null */
export function officialEntries(moe: ReadonlyMap<number, EntryRow>) {
  const official = new Map<string, number>();
  for (const e of [...moe.values()].sort((a, b) => a.ord - b.ord)) {
    for (const r of e.readings) {
      const key = `${searchKey(e.han)}|${r.keyTonal}`;
      if (!official.has(key)) official.set(key, e.id);
    }
  }
  return (han: string, readings: ExtendedRow['readings']): number | null =>
    readings.map((r) => official.get(`${searchKey(han)}|${r.keyTonal}`)).find((id) => id !== undefined) ??
    null;
}

export function loadExtended(
  sourceId: ChhoeTaigiSource,
  csv: string,
  moe: ReadonlyMap<number, EntryRow>,
): ExtendedData {
  const official = officialEntries(moe);

  const rows = readCsv(csv);
  const result: ExtendedData = { entries: [], rows: rows.length, dropped: {}, sameAsMoe: 0 };
  const drop = (reason: string) => {
    result.dropped[reason] = (result.dropped[reason] ?? 0) + 1;
  };
  for (const row of rows) {
    const { KipUnicode = '', KipInput = '', KipUnicodeOthers = '', KipInputOthers = '' } = row;
    const han = (row.HanLoTaibunKip ?? '').trim();
    const mandarin = (row.HoaBun ?? '').trim();
    if (!KipInput.trim()) {
      drop('沒有拼音');
      continue;
    }
    if (/\p{Script=Latin}/u.test(han)) {
      drop('漢字夾拼音');
      continue;
    }
    const readings = parseReadings(KipUnicode, KipInput);
    const [first] = readings ?? [];
    if (!readings || !first) {
      drop('拼音無法解析，或兩個拼音欄不一致');
      continue;
    }
    // 缺字以「規|髟」「赤&#399」這類記號代替，不能當成用字
    if (!/\p{Script=Han}/u.test(han) || /[|&/\p{Script=Hiragana}\p{Script=Katakana}]/u.test(han)) {
      drop('沒有漢字，或含缺字記號、假名');
      continue;
    }
    if ([...hanKey(han)].length !== first.keyTonal.split('-').length) {
      drop('字數與音節數不同');
      continue;
    }
    // 「其他講法」只是補充，解析不了就略過，不影響這一列
    if (KipInputOthers) readings.push(...(parseReadings(KipUnicodeOthers, KipInputOthers) ?? []));

    const moeEntryId = official(han, readings);
    if (moeEntryId !== null) result.sameAsMoe++;
    result.entries.push({
      sourceId,
      upstreamId: row.DictWordID ?? '',
      han,
      readings,
      mandarin: HAS_TEXT.test(mandarin) ? mandarin : null,
      moeEntryId,
    });
  }
  return result;
}
