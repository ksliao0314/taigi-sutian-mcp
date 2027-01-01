/** 教育部學科術語對譯的官方檔怎麼讀進來（docs/02-data.md 第 7 節）：逐字保存，對不起來的不收、不修補。 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, inject, test } from 'vitest';
import { EXTENDED_SOURCES } from '../../scripts/adapters/extended.ts';
import { termKey } from '../../scripts/adapters/moe-terms.ts';
import { readOds } from '../../scripts/lib/ods.ts';

const report = inject('report');
const db = new DatabaseSync(inject('database'), { readOnly: true });
afterAll(() => db.close());

const rows = db.prepare("SELECT * FROM ext_entry WHERE source_id = 'moe-terms' ORDER BY id").all() as Record<
  string,
  string | number | null
>[];
const [sheet = []] = readOds(readFileSync(`data/sources/${EXTENDED_SOURCES['moe-terms'].file}`)).values();
const official = new Map(sheet.map((row) => [(row.序號 ?? '').trim(), row]));
const lines = (cell: string | undefined) => (cell ?? '').split('\n').map((line) => line.trim());
/** 一個術語的每個寫法與它的讀音 */
const written = (term: string) =>
  Object.fromEntries(
    rows.filter((r) => r.mandarin === term).map((r) => [r.han, JSON.parse(String(r.readings))]),
  );

describe('官方檔讀進來', () => {
  test('收了幾筆、沒收的原因', () => {
    expect(report.extended['moe-terms']).toEqual({
      rows: 4_650,
      kept: 5_276,
      dropped: {
        寫法含英文或數字: 73,
        幾個寫法和讀音對不起來: 6,
        拼音無法解析: 5,
        字數與音節數不同: 3,
        寫法含標點或不是漢字: 1,
      },
      same_as_moe: 1_777,
    });
    expect(report.sources['moe-terms']).toBe('2024-12-19');
  });

  test('術語、寫法、讀音、解釋都照官方檔原文', () => {
    const wrong = rows.filter((r) => {
      const row = official.get(String(r.upstream_id));
      const readings: string[] = JSON.parse(String(r.readings));
      return (
        !row ||
        (row.學科術語 ?? '').trim() !== r.mandarin ||
        (row.參考解釋 ?? '').trim() !== r.gloss ||
        !lines(row.臺灣台語詞彙).includes(String(r.han)) ||
        !readings.includes(String(r.tl)) ||
        readings.some((tl) => !lines(row.臺羅).includes(tl))
      );
    });
    expect(wrong).toEqual([]);
    expect(rows.length).toBeGreaterThan(5_276);
    expect(new Set(rows.map((r) => `${r.upstream_id} ${r.han}`)).size).toBe(5_276);
  });

  test('一個寫法幾個讀音：都是它的', () => {
    expect(written('人權')).toEqual({ 人權: ['jîn-khuân', 'jîn-kuân'] });
    expect(written('天地會')).toEqual({
      天地會: ['Thinn-tē-huē', 'Thian-tē-huē', 'Thian-tī-huē', 'Thinn-tī-huē'],
    });
  });

  test('幾個寫法、更多個讀音：依字數與辭典認得的字音分給各個寫法', () => {
    expect(written('小學')).toEqual({ 小學: ['sió-ha̍k', 'sió-o̍h'], 國校: ['kok-hāu'] });
    expect(written('上學')).toEqual({
      讀冊: ['tha̍k-tsheh'],
      上課: ['siōng-khò'],
      上學: ['tsiūnn-ha̍k', 'tsiūnn-o̍h'],
    });
    expect(written('同學')).toEqual({
      同學: ['tông-ha̍k', 'tông-o̍h', 'tâng-ha̍k', 'tâng-o̍h'],
      仝班的: ['kāng-pan--ê'],
      同窗: ['tông-tshong'],
    });
    expect(written('木魚')).toEqual({ 木魚: ['bo̍k-hî'], 嘓魚: ['kho̍k-hî', 'go̍k-hî'] });
    expect(written('信封')).toEqual({ 批囊: ['phue-lông', 'phue-long'], 批殼: ['phue-khak'] });
  });

  test('不修補：夾羅馬字、解析不了、字數不合的寫法不收，同一個術語其餘的寫法照收', () => {
    expect(written('鋼琴')).toEqual({ 鋼琴: ['kǹg-khîm'] });
    expect(written('番茄')).toEqual({ 柑仔蜜: ['kam-á-bi̍t'], 臭柿仔: ['tshàu-khī-á'] });
    expect(written('受精卵')).toEqual({ 受精卵: ['siū-tsing-luán'] });
    for (const term of ['C大調', '印度教', '指示符號', '海邊', '登山', '水溶性維生素']) {
      expect(written(term), term).toEqual({});
    }
    // 寫法裡的標點只有頓號（官方檔的「沖、褪、泡、崁、送」）
    expect(rows.filter((r) => /[\p{Script=Latin}\p{N}]|[^\p{Script=Han}、]/u.test(String(r.han)))).toEqual(
      [],
    );
  });

  test('術語後面括號裡的符號不算在查詢鍵裡，原文不動', () => {
    expect(termKey('公分（cm）')).toBe('公分');
    expect(termKey('引號（「」、『』）')).toBe('引號');
    expect(termKey('氧氣(Ｏ2)')).toBe('氧氣');
    expect(termKey('光合作用')).toBe('光合作用');
    const [row] = rows.filter((r) => r.han === '厘米');
    expect(row).toMatchObject({ mandarin: '公分（cm）', mandarin_key: '公分' });
  });

  test('寫法與讀音都和辭典詞條相同的，記下那個詞條', () => {
    const same = db
      .prepare(
        `SELECT count(*) AS n FROM ext_entry x WHERE x.source_id = 'moe-terms' AND x.moe_entry_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM entry e JOIN reading r ON r.entry_id = e.id
                         WHERE e.id = x.moe_entry_id AND e.han_key = x.han_key)`,
      )
      .get();
    expect(same?.n).toBe(0);
    expect(
      new Set(rows.filter((r) => r.moe_entry_id !== null).map((r) => `${r.upstream_id} ${r.han}`)).size,
    ).toBe(1_777);
  });

  test('來源表：教育部的來源，授權與版本', () => {
    expect(db.prepare("SELECT * FROM source WHERE id = 'moe-terms'").get()).toEqual({
      id: 'moe-terms',
      name: '教育部學科術語臺灣台語對譯',
      license: '教育部網站資料開放宣告',
      license_url: 'https://stti.moe.edu.tw/website-information-opening-announcement/?lang=sutgi',
      upstream: 'https://stti.moe.edu.tw/',
      version: '2024-12-19',
      is_moe: 1,
    });
  });
});
