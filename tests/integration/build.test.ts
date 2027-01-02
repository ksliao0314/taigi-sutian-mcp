/** 建置結果的驗證（docs/08-testing.md 第 1 節）。筆數與文白註記的預期值見 docs/02-data.md 第 3 節。 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { splitReadings } from '../../scripts/adapters/readings.ts';
import { type Row, readOds } from '../../scripts/lib/ods.ts';
import type { EntryDoc } from '../../src/store/types.ts';

const report = inject('report');
const db = new DatabaseSync(inject('database'), { readOnly: true });
let sheets: Map<string, Row[]>;
const sheet = (name: string) => sheets.get(name) ?? [];
const all = (sql: string, ...params: (string | number)[]) => db.prepare(sql).all(...params);

beforeAll(() => {
  sheets = readOds(readFileSync('data/sources/moe-official/kautian.ods'));
}, 60_000);
afterAll(() => db.close());

describe('筆數', () => {
  test('官方檔各工作表', () => {
    expect(report.sheets).toEqual({
      詞目: 29_592,
      義項: 23_298,
      例句: 17_907,
      又唸作: 1_782,
      俗唸作: 55,
      合音唸作: 48,
      異用字: 3_126,
      義項tuì義項近義: 13_682,
      義項tuì義項反義: 3_028,
      義項tuì詞目近義: 3_492,
      義項tuì詞目反義: 716,
      詞目tuì詞目近義: 1_353,
      詞目tuì詞目反義: 59,
      語音差異: 407,
      詞彙比較: 12_270,
      名: 16_945,
      姓: 2_473,
      漢字羅馬字對應: 20_101,
      羅馬字清單: 3_154,
    });
  });

  test('資料表與來源檔的列數一致', () => {
    expect(report.tables).toMatchObject({
      entry: 29_592,
      sense: 23_298,
      example: 17_907,
      han_variant: 3_126,
      reading: 34_058,
      relation: 13_682 + 3_028 + 3_492 + 716 + 1_353 + 59,
    });
  });

  test('「詞彙比較」的說法：讀音對得上詞目的才收，其餘有計數', () => {
    expect(report.dialect_words).toEqual({ mapped: 1_847, other_reading: 50, not_headword: 1_104 });
    expect(report.tables.dialect_term).toBe(1_850);
    expect(report.tables.dialect_word).toBe(3_028);
  });

  test('詞目類型、讀音、文白註記', () => {
    expect(report.entry_types).toEqual({
      主詞目: 15_558,
      臺華共同詞: 5_548,
      單字不成詞者: 3_106,
      近反義詞不單列詞目者: 3_017,
      附錄: 2_363,
    });
    expect(report.entries_with_reading).toBe(28_713);
    expect(report.readings.parse_failures).toBe(0);
    expect(report.readings.register_marks).toEqual({ 白: 1_008, 文: 990, 俗: 53 });
    // 95 格並列多讀，註記涵蓋同一格的全部讀法
    expect(report.readings.registers).toEqual({ 白: 1_089, 文: 1_003, 俗: 54, 無: 31_912 });
    expect(report.problems).toEqual([]);
  });

  test('對應華語的對應率 ≥ 99%', () => {
    expect(report.mandarin_gloss).toMatchObject({ with_gloss: 23_838, mapped: 23_746, entries: 23_528 });
    expect(report.mandarin_gloss?.mapped_rate).toBeGreaterThanOrEqual(0.99);
  });

  test.each([
    ['閣', { 10906: '閣', 10907: '又、再' }],
    ['甲', { 1847: '甲', 1848: '到、得', 14726: '甲' }],
    ['翕', { 8896: '拍照、照相', 8897: '悶' }],
    ['術', { 7838: '拐、騙', 7839: '技巧、技藝、術' }],
    ['天平', { 13911: '額頭、天庭', 25471: '天平' }],
  ])('同字同音的詞條各有自己的對應華語，不混在一起：%s', (han, expected) => {
    const rows = all(
      `SELECT e.id, group_concat(g.term, '、' ORDER BY g.seq) AS terms
       FROM entry e JOIN mandarin_gloss g ON g.entry_id = e.id
       WHERE e.han_key = '${han}' AND e.type <> '附錄' GROUP BY e.id`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.terms]))).toEqual(expected);
  });
});

describe('辭典文字逐字保存', () => {
  test('詞目', () => {
    const stored = new Map(all('SELECT id, han, type, categories FROM entry').map((r) => [r.id, r]));
    const wrong = sheet('詞目').filter((r) => {
      const e = stored.get(Number(r.詞目id));
      return e?.han !== r.漢字 || e?.type !== r.詞目類型 || (e?.categories ?? '') !== r.分類;
    });
    expect(wrong).toEqual([]);
  });

  test('義項', () => {
    const stored = new Map(all('SELECT * FROM sense').map((r) => [r.id, r]));
    const wrong = sheet('義項').filter((r) => {
      const s = stored.get(Number(r.義項id));
      return s?.definition !== r.解說 || (s?.pos ?? '') !== r.詞性 || s?.entry_id !== Number(r.詞目id);
    });
    expect(wrong).toEqual([]);
  });

  test('例句', () => {
    const stored = all('SELECT * FROM example ORDER BY id');
    const wrong = sheet('例句').filter((r, i) => {
      const x = stored[i];
      return (
        x?.han !== r.漢字 ||
        x?.tl !== r.羅馬字 ||
        (x?.mandarin ?? '') !== r.華語 ||
        x?.sense_id !== Number(r.義項id)
      );
    });
    expect(wrong).toEqual([]);
  });

  test('異用字', () => {
    const stored = all('SELECT entry_id, han FROM han_variant').map((r) => `${r.entry_id} ${r.han}`);
    expect(stored.sort()).toEqual(
      sheet('異用字')
        .map((r) => `${r.詞目id} ${r.異用字}`)
        .sort(),
    );
  });

  test('主音讀欄可由拆出的註記、讀法、說明還原（只去掉頭尾空白）', () => {
    const stored = new Map<number, string[]>();
    for (const r of all("SELECT * FROM reading WHERE kind = 'main' ORDER BY entry_id, seq")) {
      const earlier = stored.get(Number(r.entry_id)) ?? [];
      const mark = r.register && earlier.length === 0 ? `【${r.register}】` : '';
      stored.set(Number(r.entry_id), [...earlier, `${mark}${r.tl}${r.note ? `(${r.note})` : ''}`]);
    }
    const wrong = sheet('詞目').filter(
      (r) => (stored.get(Number(r.詞目id)) ?? []).join('/') !== (r.羅馬字 ?? '').trim(),
    );
    expect(wrong.map((r) => r.羅馬字)).toEqual([]);
  });
});

describe('拆解讀音欄', () => {
  test('文白註記分別屬於各自的讀法', () => {
    const nine = all(
      "SELECT e.id, r.tl, r.register FROM entry e JOIN reading r ON r.entry_id = e.id WHERE e.han = '九'",
    );
    // 另一筆 Káu 是附錄裡的詞條，官方沒有標文白
    expect(nine.map((r) => `${r.tl}${r.register}`).sort()).toEqual(['Káu', 'kiú文', 'káu白']);
  });

  test.each([
    [
      '【白】tsiúnn/【文】tsióng',
      [
        ['tsiúnn', '白', null],
        ['tsióng', '文', null],
      ],
    ],
    [
      '【白】hué/hé',
      [
        ['hué', '白', null],
        ['hé', '白', null],
      ],
    ],
    ['Báng-kah(艋舺)', [['Báng-kah', '', '艋舺']]],
    ['siang-ko(-á)', [['siang-ko(-á)', '', null]]],
    [
      'kué、ké',
      [
        ['kué', '', null],
        ['ké', '', null],
      ],
    ],
    ['', []],
  ] as const)('%s', (field, expected) => {
    expect(splitReadings(field).map((r) => [r.tl, r.register, r.note])).toEqual(expected);
  });
});

describe('二字組索引', () => {
  const indexed = (field: string, gram: string) =>
    all('SELECT entry_id FROM gram WHERE field = ? AND gram = ? ORDER BY entry_id', field, gram).map(
      (r) => r.entry_id,
    );
  const scanned = (sql: string, gram: string) => all(sql, `%${gram}%`).map((r) => r.id);

  test.each([
    [
      'han',
      '毋通',
      'SELECT id FROM entry WHERE han_key LIKE ?1 UNION SELECT entry_id FROM han_variant WHERE han_key LIKE ?1',
    ],
    [
      'han',
      '仔',
      'SELECT id FROM entry WHERE han_key LIKE ?1 UNION SELECT entry_id FROM han_variant WHERE han_key LIKE ?1',
    ],
    ['gloss', '不要', 'SELECT DISTINCT entry_id AS id FROM mandarin_gloss WHERE term LIKE ? ORDER BY 1'],
    ['gloss', '子', 'SELECT DISTINCT entry_id AS id FROM mandarin_gloss WHERE term LIKE ? ORDER BY 1'],
    ['def', '臺灣', 'SELECT DISTINCT entry_id AS id FROM sense WHERE definition LIKE ? ORDER BY 1'],
    ['ex', '代誌', 'SELECT DISTINCT entry_id AS id FROM example WHERE han LIKE ? ORDER BY 1'],
    ['exm', '不要', 'SELECT DISTINCT entry_id AS id FROM example WHERE mandarin LIKE ? ORDER BY 1'],
  ])('%s「%s」與逐列掃描的結果相同', (field, gram, sql) => {
    const expected = scanned(sql, gram);
    expect(expected.length).toBeGreaterThan(0);
    expect(indexed(field, gram)).toEqual(expected);
  });

  test('常見字組的詞條數正確', () => {
    const [row] = all("SELECT entries FROM gram_common WHERE field = 'def' AND gram = '地名'");
    expect(row?.entries).toBe(indexed('def', '地名').length);
  });
});

test('沒有釋義的詞條，記下哪些詞條把它列為近義或反義', () => {
  const names = new Map(all('SELECT id, han FROM entry').map((r) => [r.id, r.han]));
  const expected = new Map<number, Set<string>>();
  for (const r of all(`SELECT DISTINCT kind, entry_id, target_entry_id AS t FROM relation
      WHERE entry_id != target_entry_id AND target_entry_id NOT IN (SELECT entry_id FROM sense)`)) {
    const id = Number(r.t);
    const label = `${r.kind} ${r.entry_id} ${names.get(r.entry_id ?? 0)}`;
    expected.set(id, (expected.get(id) ?? new Set()).add(label));
  }
  let listed = 0;
  for (const { entry_id, data } of all('SELECT entry_id, data FROM entry_doc')) {
    const { listedUnder } = JSON.parse(String(data)) as EntryDoc;
    const labels = listedUnder?.map((l) => `${l.kind} ${l.id} ${l.han}`);
    expect(labels?.sort(), String(entry_id)).toEqual(
      expected.has(Number(entry_id)) ? [...(expected.get(Number(entry_id)) ?? [])].sort() : undefined,
    );
    if (listedUnder) listed++;
  }
  expect(listed).toBe(3_631);
});

test('來源表帶授權與版本', () => {
  expect(all('SELECT id, license, version, is_moe FROM source ORDER BY id')).toMatchObject([
    { id: 'itaigi', license: 'CC0 1.0', is_moe: 0 },
    { id: 'moe', license: 'CC BY-ND 3.0 TW', version: '2027-01-01', is_moe: 1 },
    { id: 'moe-gloss', license: 'CC BY-ND 3.0 TW', is_moe: 1 },
    { id: 'moe-terms', license: '教育部網站資料開放宣告', version: '2024-12-19', is_moe: 1 },
    { id: 'places', license: 'CC0 1.0', version: '2025-08-16', is_moe: 0 },
    { id: 'pts-taigi', license: 'CC BY 4.0', version: '2026-06-18', is_moe: 0 },
    { id: 'taihoa', license: 'CC BY-SA 4.0', is_moe: 0 },
    { id: 'variants', license: 'CC BY-SA 4.0', is_moe: 0 },
  ]);
});
