/** 教育部官方檔 kautian.ods → 正規化資料。欄位說明見 docs/02-data.md 第 3 節。 */
import { hanKey, stripHanMarks } from '../../src/core/text.ts';
import { keyTonal, keyToneless, parseWord } from '../../src/core/tl.ts';
import type { ReadingKind, Register } from '../../src/store/types.ts';
import { type Row, readOds } from '../lib/ods.ts';
import { loadDialects } from './dialects.ts';
import { splitReadings } from './readings.ts';
import { type EntryRow, type MoeData, type RelationRow, type SenseRow, TYPE_RANK } from './types.ts';

const REGISTERS: readonly string[] = ['', '文', '白', '俗'] satisfies Register[];
const isRegister = (text: string): text is Register => REGISTERS.includes(text);
const MAX_GRAM = 6;

const READING_SHEETS: readonly [string, ReadingKind][] = [
  ['詞目', 'main'],
  ['又唸作', 'alt'],
  ['俗唸作', 'colloquial'],
  ['合音唸作', 'contracted'],
];

const RELATION_SHEETS: readonly [string, RelationRow['kind']][] = [
  ['義項tuì義項近義', 'synonym'],
  ['義項tuì詞目近義', 'synonym'],
  ['詞目tuì詞目近義', 'synonym'],
  ['義項tuì義項反義', 'antonym'],
  ['義項tuì詞目反義', 'antonym'],
  ['詞目tuì詞目反義', 'antonym'],
];

/** 常用度：詞目字串在全部例句裡出現的次數（與 reference/dataset.py 相同的算法）。 */
function countInExamples(examples: Row[]): (han: string) => number {
  const strip = (s: string) => s.replace(/[，。、；：！？,.;:!?\s]+/g, '');
  const grams = new Map<string, number>();
  for (const row of examples) {
    const chars = [...strip(row.漢字 ?? '')];
    for (let i = 0; i < chars.length; i++) {
      let gram = '';
      for (let n = i; n < Math.min(chars.length, i + MAX_GRAM); n++) {
        gram += chars[n];
        grams.set(gram, (grams.get(gram) ?? 0) + 1);
      }
    }
  }
  return (han) => grams.get(strip(stripHanMarks(han))) ?? 0;
}

export function loadMoe(ods: Uint8Array): MoeData {
  const sheets = readOds(ods);
  const problems: string[] = [];
  const sheet = (name: string): Row[] => {
    const rows = sheets.get(name);
    if (!rows) throw new Error(`官方檔缺少工作表：${name}`);
    return rows;
  };

  const frequency = countInExamples(sheet('例句'));
  const entries = new Map<number, EntryRow>();
  for (const row of sheet('詞目')) {
    const id = Number(row.詞目id);
    const han = row.漢字 ?? '';
    const type = row.詞目類型 ?? '';
    if (!Number.isInteger(id) || id <= 0 || entries.has(id))
      problems.push(`詞目編號不合法或重複：${row.詞目id}`);
    if (!(type in TYPE_RANK)) problems.push(`未知的詞目類型：${id} ${type}`);
    entries.set(id, {
      id,
      han,
      hanKey: hanKey(han),
      isSubstitute: han.includes('【替】'),
      type,
      categories: row.分類 ?? '',
      freq: frequency(han),
      ord: 0,
      readings: [],
      hanVariants: [],
    });
  }

  const rank = (e: EntryRow) => TYPE_RANK[e.type] ?? 5;
  [...entries.values()]
    .sort((a, b) => rank(a) - rank(b) || b.freq - a.freq || a.id - b.id)
    .forEach((e, i) => {
      e.ord = i + 1;
    });

  const registerMarks: Record<string, number> = {};
  for (const [name, kind] of READING_SHEETS) {
    for (const row of sheet(name)) {
      for (const [, mark = ''] of (row.羅馬字 ?? '').matchAll(/【([^】]*)】/g)) {
        registerMarks[mark] = (registerMarks[mark] ?? 0) + 1;
      }
      const entry = entries.get(Number(row.詞目id));
      if (!entry) {
        problems.push(`${name}：找不到詞目 ${row.詞目id}`);
        continue;
      }
      for (const r of splitReadings(row.羅馬字 ?? '')) {
        const syllables = parseWord(r.tl, { acceptPoj: false });
        if (!syllables) {
          problems.push(`${name}：讀法無法解析 ${entry.id} ${r.tl}`);
          continue;
        }
        const { register } = r;
        if (!isRegister(register)) {
          problems.push(`${name}：未知的註記 ${entry.id} ${register}`);
          continue;
        }
        entry.readings.push({
          kind,
          ...r,
          register,
          keyTonal: keyTonal(syllables),
          keyToneless: keyToneless(syllables),
          sylCount: syllables.length,
        });
      }
    }
  }

  for (const row of sheet('異用字')) {
    const entry = entries.get(Number(row.詞目id));
    if (entry) entry.hanVariants.push(row.異用字 ?? '');
    else problems.push(`異用字：找不到詞目 ${row.詞目id}`);
  }

  const senses = new Map<number, SenseRow>();
  const sensesOfEntry = new Map<number, number>();
  for (const row of sheet('義項')) {
    const id = Number(row.義項id);
    const entryId = Number(row.詞目id);
    if (!entries.has(entryId) || senses.has(id)) {
      problems.push(`義項：編號重複或找不到詞目 ${row.義項id}`);
      continue;
    }
    const seq = (sensesOfEntry.get(entryId) ?? 0) + 1;
    sensesOfEntry.set(entryId, seq);
    senses.set(id, { id, entryId, seq, pos: row.詞性 ?? '', definition: row.解說 ?? '' });
  }

  const examples = sheet('例句').flatMap((row) => {
    const senseId = Number(row.義項id);
    const entryId = Number(row.詞目id);
    if (senses.get(senseId)?.entryId !== entryId) {
      problems.push(`例句：找不到義項 ${row.義項id}`);
      return [];
    }
    const { 漢字: han = '', 羅馬字: tl = '', 華語: mandarin = '' } = row;
    return [{ entryId, senseId, seq: Number(row.例句順序), han, tl, mandarin }];
  });

  const relations: RelationRow[] = [];
  for (const [name, kind] of RELATION_SHEETS) {
    for (const row of sheet(name)) {
      const senseId = row.義項id ? Number(row.義項id) : null;
      const targetSenseId = row.對應義項id ? Number(row.對應義項id) : null;
      const entryId = senseId === null ? Number(row.詞目id) : senses.get(senseId)?.entryId;
      const targetEntryId =
        targetSenseId === null ? Number(row.對應詞目id) : senses.get(targetSenseId)?.entryId;
      if (!entryId || !targetEntryId || !entries.has(entryId) || !entries.has(targetEntryId)) {
        problems.push(`${name}：對不上 ${JSON.stringify(row)}`);
        continue;
      }
      relations.push({ kind, entryId, senseId, targetEntryId, targetSenseId });
    }
  }

  const dialects = loadDialects(sheet('詞彙比較'), entries);

  return {
    entries,
    senses: [...senses.values()],
    examples,
    relations,
    dialectTerms: dialects.terms,
    dialectSpoken: dialects.words,
    dialectWords: dialects.counts,
    registerMarks,
    sheetCounts: Object.fromEntries([...sheets].map(([name, rows]) => [name, rows.length])),
    problems,
  };
}
