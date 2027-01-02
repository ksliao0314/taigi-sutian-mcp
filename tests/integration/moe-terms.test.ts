/**
 * 教育部學科術語對譯接進查詞與搜尋（docs/05-tools.md 第 1、2 節）：是教育部的寫法，但不是辭典詞目，
 * 照實標示；排在對應華語相同的辭典詞條之後、只是釋義或例句提到的之前；不算在擴充詞庫裡。
 */
import { afterAll, describe, expect, test } from 'vitest';
import { connect } from '../support/client.ts';

const { call, close } = await connect();
afterAll(close);
// biome-ignore lint/suspicious/noExplicitAny: 測試直接取用輸出欄位
type Any = any;

const TYPE = '教育部學科術語對譯，不是辭典詞目';
const SOURCE = {
  name: '教育部學科術語臺灣台語對譯',
  license: '教育部網站資料開放宣告',
  url: 'https://stti.moe.edu.tw/',
};

describe('taigi_search', () => {
  const search = (args: Record<string, unknown>) => call('taigi_search', args);

  test('辭典沒有的術語：列出教育部的對譯，標明不是辭典詞目', async () => {
    const { data, text } = await search({ query: '光合作用', scope: 'mandarin' });
    expect(data.results[0]).toMatchObject({
      id: null,
      han: '光合作用',
      tl: 'kong-ha̍p tsok-iōng',
      type: TYPE,
      is_moe: true,
      mandarin: ['光合作用'],
      matched_in: 'mandarin',
      snippet: '光合作用',
      source: SOURCE,
    });
    expect(data.results[0].gloss).toMatch(/^植物體以葉綠素/);
    expect(text).toContain(`光合作用　kong-ha̍p tsok-iōng　〔${TYPE}〕`);
    expect(text).toContain(`出處：${SOURCE.name}（${SOURCE.license}）${SOURCE.url}`);
    expect(text).toContain('學科術語的對譯出自教育部，但不是辭典的詞目，引用時請寫明各筆標示的出處。');
    expect(data.meta.notice).not.toContain('改用');
  });

  test('不算在擴充詞庫裡：include_extended 為 false 也會列，extended_total 只算教育部以外的', async () => {
    const on = await search({ query: '光合作用', scope: 'mandarin', limit: 50 });
    const off = await search({ query: '光合作用', scope: 'mandarin', limit: 50, include_extended: false });
    const outside = on.data.results.filter((r: Any) => !r.is_moe);
    expect(outside.length).toBeGreaterThan(0);
    expect(on.data.extended_total).toBe(outside.length);
    expect(on.data.results.slice(-outside.length)).toEqual(outside);
    expect(off.data.extended_total).toBe(0);
    expect(off.data.results).toEqual(on.data.results.filter((r: Any) => r.is_moe));
    expect(off.data.results[0]).toMatchObject({ id: null, type: TYPE });
    expect(off.text).not.toContain('其他台語辭典');
  });

  test('排序：對應華語相同的辭典詞條 → 學科術語的對譯 → 只是釋義或例句提到的', async () => {
    const { data, text } = await search({ query: '玩具', scope: 'mandarin', limit: 50 });
    const hans: string[] = data.results.map((r: Any) => r.han);
    const at = (han: string) => hans.indexOf(han);
    const direct = data.results.filter((r: Any) => r.id !== null && r.mandarin.includes('玩具'));
    expect(direct.length).toBeGreaterThanOrEqual(3);
    expect(hans.slice(0, direct.length)).toEqual(direct.map((r: Any) => r.han));
    // 學科術語的「囡仔物」是辭典詞條：回辭典的那一筆，註明「玩具」這個華語出自學科術語
    const linked = data.results[at('囡仔物')];
    expect(linked).toMatchObject({
      is_moe: true,
      matched_in: 'mandarin',
      snippet: '玩具',
      snippet_source: SOURCE,
    });
    expect(linked.id).not.toBeNull();
    expect(text).toContain(`命中華語：玩具（出自${SOURCE.name}，${SOURCE.license}）${SOURCE.url}`);
    // 辭典沒收的「玩具」：兩個讀音都在
    expect(data.results[at('玩具')]).toMatchObject({ id: null, type: TYPE, tl: 'uán-kū' });
    expect(data.results[at('玩具')].readings.map((r: Any) => r.tl)).toEqual(['uán-kū', 'uán-khū']);
    expect(at('囡仔物')).toBe(direct.length);
    expect(at('玩具')).toBe(direct.length + 1);
    const rest = data.results.slice(direct.length + 2).filter((r: Any) => r.is_moe);
    expect(rest.length).toBeGreaterThan(0);
    expect(rest.every((r: Any) => r.id !== null && !r.mandarin.includes('玩具'))).toBe(true);
    // 同一個寫法、同一個讀音，學科術語有了，就不再列擴充詞庫的
    const again = data.results.filter((r: Any) => r.han === '玩具' && !r.is_moe);
    expect(again.flatMap((r: Any) => r.readings.map((x: Any) => x.tl))).not.toContain('uán-kū');
  });

  test('翻頁不重複、不遺漏', async () => {
    const whole = await search({ query: '玩具', scope: 'mandarin', limit: 50 });
    const pages = [];
    for (let offset = 0; offset < whole.data.total; offset += 4) {
      pages.push(...(await search({ query: '玩具', scope: 'mandarin', limit: 4, offset })).data.results);
    }
    expect(pages).toEqual(whole.data.results);
    expect(whole.data.total).toBe(whole.data.results.length);
  });

  test('術語帶括號裡的符號：用術語本身找得到，命中的文字是原文', async () => {
    const { data } = await search({ query: '公分', scope: 'mandarin', limit: 5 });
    expect(data.results[0]).toMatchObject({ han: '公分', type: '主詞目' });
    expect(data.results[1]).toMatchObject({
      id: null,
      han: '厘米',
      tl: 'lî-bí',
      snippet: '公分（cm）',
      type: TYPE,
    });
  });

  test('寫法完全相同也找得到；範圍是釋義、例句時不列', async () => {
    const { data } = await search({ query: '光合作用', scope: 'headword' });
    expect(data.results[0]).toMatchObject({ id: null, han: '光合作用', matched_in: 'headword', type: TYPE });
    for (const scope of ['definition', 'example']) {
      const found = await search({ query: '光合作用', scope });
      expect(found.data.results.filter((r: Any) => r.id === null)).toEqual([]);
    }
  });

  test('學科術語有這個詞，就不拆開或換別的說法找', async () => {
    // 「真」會被當成程度副詞去掉，辭典有「分數」
    const { data } = await search({ query: '真分數', scope: 'mandarin' });
    expect(data.results[0]).toMatchObject({ id: null, han: '真分數', type: TYPE });
    expect(data.meta.notice).not.toContain('改用');
  });
});

describe('taigi_lookup', () => {
  const lookup = (args: Record<string, unknown>) => call('taigi_lookup', args);

  test('辭典沒有收、學科術語有：回教育部的對譯，不列擴充詞庫', async () => {
    const { data, text } = await lookup({ query: '光合作用' });
    expect(data.results).toHaveLength(1);
    expect(data.results[0]).toMatchObject({
      id: null,
      han: '光合作用',
      tl: 'kong-ha̍p tsok-iōng',
      type: TYPE,
      is_moe: true,
      match: 'exact',
      matched_variant: null,
      source: SOURCE,
    });
    expect(data.results[0].readings).toEqual([
      { tl: 'kong-ha̍p tsok-iōng', kind: 'main', register: '', note: null },
    ]);
    expect(text).toContain(
      '教育部辭典沒有收「光合作用」。以下出自教育部學科術語的對譯，不是辭典的詞目，沒有例句；引用時請寫明出處。',
    );
    expect(text).not.toContain('其他台語辭典');
    expect(text).not.toContain('其他辭典');
  });

  test('寫法不同字：「台灣」找到「臺灣」，說明教育部的寫法', async () => {
    const { data, text } = await lookup({ query: '台灣' });
    expect(data.results).toHaveLength(1);
    expect(data.results[0]).toMatchObject({
      id: null,
      han: '臺灣',
      tl: 'Tâi-uân',
      type: TYPE,
      is_moe: true,
      match: 'han_variant',
      matched_variant: '台灣',
    });
    expect(text).toContain('「台灣」是另一種寫法，教育部推薦用字是「臺灣」。');
  });

  test('辭典有收的詞：只回辭典詞條', async () => {
    const { data, text } = await lookup({ query: '尪仔物' });
    expect(data.results.every((r: Any) => r.id !== null && r.type !== TYPE)).toBe(true);
    expect(text).not.toContain('學科術語');
  });

  test('用華語詞查：另外列出對應華語相同的辭典詞條，不建議改掉教育部自己的寫法', async () => {
    const { data } = await lookup({ query: '玩具' });
    expect(data.results[0]).toMatchObject({ id: null, han: '玩具', type: TYPE, match: 'exact' });
    expect(data.suggestions.map((e: Any) => e.han)).toEqual(expect.arrayContaining(['𨑨迌物', '尪仔物']));
    expect(data.meta.notice).toContain('如果查的是華語詞，對應的台語詞是：');
    expect(data.meta.notice).not.toContain('請用這裡的寫法');
  });

  test.each([
    ['kong-ha̍p tsok-iōng', 'exact'],
    ['kong-hap tsok-iong', 'toneless'],
  ])('拼音 %s：辭典沒有這個音，學科術語有（%s）', async (query, match) => {
    const { data } = await lookup({ query });
    expect(data.results[0]).toMatchObject({ id: null, han: '光合作用', type: TYPE, match });
  });
});
