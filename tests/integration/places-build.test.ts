/** 台灣地名怎麼讀進來（docs/02-data.md 第 9 節）：只補教育部沒有的，逐字保存，讀音離譜的不收、不修補。 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, inject, test } from 'vitest';
import { EXTENDED_SOURCES } from '../../scripts/adapters/extended.ts';
import { loadPlaces } from '../../scripts/adapters/places.ts';
import { convert } from '../../src/core/convert.ts';

const report = inject('report');
const db = new DatabaseSync(inject('database'), { readOnly: true });
afterAll(() => db.close());

const lines = readFileSync(`data/sources/${EXTENDED_SOURCES.places.file}`, 'utf8')
  .split('\n')
  .filter(Boolean);
const rows = db.prepare("SELECT * FROM ext_entry WHERE source_id = 'places' ORDER BY id").all() as Record<
  string,
  string | number | null
>[];

describe('來源檔讀進來', () => {
  test('收了幾個地名、沒收的原因', () => {
    expect(report.extended.places).toEqual({
      rows: 2_354,
      kept: 1_427,
      dropped: {
        教育部辭典已經有: 884,
        '拼音無法解析，或字數與音節數不同': 18,
        有的字不是這樣唸: 24,
        格式不同: 1,
      },
      same_as_moe: 0,
    });
    expect(report.sources.places).toBe('2025-08-16');
  });

  test('寫法照來源原文，讀音只從白話字換成臺羅', () => {
    const wrong = rows.filter((r) => {
      const line = lines[Number(r.upstream_id) - 1] ?? '';
      const typed = (/（(.+)）$/u.exec(line)?.[1] ?? '')
        .split('|')
        .map((tl) => convert(tl.trim(), 'tl').text);
      const readings: string[] = JSON.parse(String(r.readings));
      return (
        !line.startsWith(`${r.han}（`) || readings.length === 0 || readings.some((tl) => !typed.includes(tl))
      );
    });
    expect(wrong).toEqual([]);
  });

  test('教育部辭典有的地名一個都沒有收', () => {
    const both = db
      .prepare(
        "SELECT x.han FROM ext_entry AS x JOIN entry AS e ON e.han_key = x.han_key WHERE x.source_id = 'places'",
      )
      .all();
    expect(both).toEqual([]);
  });

  test('讀音和字對不起來的不收，不修補', () => {
    // biome-ignore lint/suspicious/noExplicitAny: 只用得到這兩欄
    const moe = new Map<number, any>([
      [1, { han: '大埔', readings: [{ tl: 'Tuā-poo' }] }],
      [2, { han: '山', readings: [{ tl: 'suann' }] }],
    ]);
    const { entries, dropped } = loadPlaces(
      ['大山（Tuā-suann）', '山大（Khí-tuā）', '大埔（Tuā-poo）', '大山埔（Tuā-suann）', '沒有拼音'].join(
        '\n',
      ),
      moe,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ han: '大山', upstreamId: '1', readings: [{ tl: 'Tuā-suann' }] });
    expect(dropped).toEqual({
      有的字不是這樣唸: 1,
      教育部辭典已經有: 1,
      '拼音無法解析，或字數與音節數不同': 1,
      格式不同: 1,
    });
  });

  test('標示為教育部以外的來源', () => {
    expect(db.prepare("SELECT * FROM source WHERE id = 'places'").get()).toMatchObject({
      name: '台灣地名台語讀音（Supaplextw 整理自 Wikidata）',
      license: 'CC0 1.0',
      is_moe: 0,
    });
  });
});
