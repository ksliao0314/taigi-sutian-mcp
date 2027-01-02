/** 擴充詞庫接進三個工具（docs/05-tools.md 第 1、2、3 節）：只補教育部沒有的，一律標示，排在教育部詞條之後。 */
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, inject, test } from 'vitest';
import { extendedMatch, readSoundInput, soundMatch } from '../../src/core/sound.ts';
import { stripHanMarks } from '../../src/core/text.ts';
import { openSqliteStore } from '../../src/store/sqlite.ts';
import { connect, connectTo, onWorker } from '../support/client.ts';
import { loadExtended, loadLexicon } from '../support/lexicon.ts';

const { call, close } = await connect();
afterAll(close);
// biome-ignore lint/suspicious/noExplicitAny: 測試直接取用輸出欄位
type Any = any;
const hans = (list: Any[]) => list.map((e) => e.han);
const MARK = '擴充詞庫，非教育部用字';

describe('taigi_lookup', () => {
  test('俗寫：回正字的教育部詞條，並標示查的是俗寫', async () => {
    const { data, text } = await call('taigi_lookup', { query: '母湯' });
    expect(data.results).toHaveLength(1);
    expect(data.results[0]).toMatchObject({
      id: 1060,
      han: '毋通',
      match: 'colloquial_spelling',
      matched_variant: '母湯',
      is_moe: true,
    });
    expect(text).toContain('「母湯」是俗寫，正字是「毋通」（m̄-thang）。');
  });

  test('俗寫的正字由好幾個詞組成：每個詞都列，不受 limit 限制', async () => {
    const { data, text } = await call('taigi_lookup', { query: '金拍謝', limit: 1 });
    expect(hans(data.results)).toEqual(['真', '歹勢']);
    expect(data.meta.truncated).toBe(false);
    expect(text).toContain('正字是「真歹勢」');
  });

  test('詞目與異用字優先：教育部查得到的，不提俗寫與擴充詞庫', async () => {
    const headword = await call('taigi_lookup', { query: '青菜' });
    expect(headword.data.results[0]).toMatchObject({ han: '青菜', match: 'exact' });
    const variant = await call('taigi_lookup', { query: '合意' });
    expect(variant.data.results[0]).toMatchObject({ han: '佮意', match: 'han_variant' });
    for (const { data, text } of [headword, variant]) {
      expect(data.results.every((r: Any) => r.is_moe)).toBe(true);
      expect(text).not.toContain('擴充詞庫');
    }
  });

  test('教育部沒有收的詞：明確標示，沒有編號與文白註記，出處是原來源', async () => {
    const { data, text } = await call('taigi_lookup', { query: '凊采' });
    expect(data.results).toHaveLength(1);
    expect(data.results[0]).toMatchObject({
      id: null,
      han: '凊采',
      tl: 'tshìn-tshái',
      match: 'extended',
      is_moe: false,
      type: MARK,
      gloss: null,
      readings: [{ tl: 'tshìn-tshái', kind: 'main', register: '', note: null }],
      source: { license: 'CC BY-SA 4.0' },
    });
    expect(text).toContain('教育部辭典沒有收「凊采」。以下出自擴充詞庫，不是教育部用字');
    expect(text).toContain(`凊采　tshìn-tshái　〔${MARK}〕`);
  });

  test.each([
    ['讀音相同', '凊采', '凊彩'],
    ['音近而且意思相同', '滂湃', '豐沛'],
  ])('擴充詞庫的詞，附上教育部的寫法：%s', async (_, query, official) => {
    const { data, text } = await call('taigi_lookup', { query });
    expect(data.results[0]).toMatchObject({ han: query, is_moe: false });
    expect(hans(data.suggestions)).toContain(official);
    expect(data.suggestions.every((s: Any) => s.is_moe)).toBe(true);
    expect(text).toContain('確認意思相同的話，請用這裡的寫法');
  });

  test.each([
    ['九份', 'Káu-hūn', '地名，擴充詞庫，非教育部用字', 'CC0 1.0'],
    ['人工智慧', 'jîn-kang tì-huī', MARK, 'CC BY 4.0'],
  ])('公視新詞與地名：標示不是教育部用字，帶自己的出處（%s）', async (query, tl, type, license) => {
    const { data, text } = await call('taigi_lookup', { query });
    expect(data.results[0]).toMatchObject({
      id: null,
      han: query,
      tl,
      type,
      is_moe: false,
      source: { license },
    });
    expect(text).toContain(`〔${type}〕`);
  });

  test('拼音：教育部沒有這個音才查擴充詞庫', async () => {
    const { data } = await call('taigi_lookup', { query: 'pông-phài' });
    expect(data.results[0]).toMatchObject({ han: '滂湃', match: 'extended', is_moe: false });
    const official = await call('taigi_lookup', { query: 'tshìn-tshái' });
    expect(hans(official.data.results)).toEqual(['凊彩']);
  });

  test('拼音都查不到：給以音找字的前五筆', async () => {
    const { data } = await call('taigi_lookup', { query: 'tshin-tshaih' });
    expect(data.results).toEqual([]);
    expect(data.suggestions).toHaveLength(5);
    expect(data.suggestions[0].han).toBe('凊彩');
  });

  test('只有擴充詞庫收、但教育部例句就這樣寫的：說清楚寫法沒有問題，不建議別的寫法', async () => {
    const { data } = await call('taigi_lookup', { query: '食飯' });
    expect(data.results[0]).toMatchObject({ han: '食飯', is_moe: false });
    expect(data.meta.notice).toContain('但教育部辭典的例句就這樣寫');
    expect(hans(data.suggestions)).not.toContain('示範');
  });
});

describe('taigi_search', () => {
  const search = (args: Record<string, unknown>) => call('taigi_search', args);

  test('全部排在教育部詞條之後，並說明有幾筆', async () => {
    const { data, text } = await search({ query: '吝嗇', scope: 'mandarin', limit: 50 });
    const flags: boolean[] = data.results.map((r: Any) => r.is_moe);
    expect(flags.indexOf(false)).toBe(flags.lastIndexOf(true) + 1);
    expect(data.extended_total).toBe(flags.filter((f) => !f).length);
    expect(data.extended_total).toBeGreaterThan(0);
    expect(data.total).toBe(data.results.length);
    expect(text).toContain(`其中 ${data.extended_total} 筆出自擴充詞庫，不是教育部用字`);
    for (const r of data.results.filter((x: Any) => !x.is_moe)) {
      expect(r).toMatchObject({ id: null, type: MARK, snippet: '吝嗇', mandarin: ['吝嗇'] });
    }
  });

  test('include_extended 為 false：只有教育部詞條，命中的文字也都出自教育部', async () => {
    const on = await search({ query: '吝嗇', scope: 'mandarin', limit: 50 });
    const off = await search({ query: '吝嗇', scope: 'mandarin', limit: 50, include_extended: false });
    expect(off.data.extended_total).toBe(0);
    expect(off.data.results.every((r: Any) => r.is_moe && r.snippet_source === null)).toBe(true);
    // 只是少了擴充詞庫指到的詞條，教育部自己的一筆都不會少
    const ids = (r: { data: Any }) => r.data.results.flatMap((x: Any) => x.id ?? []);
    expect(ids(on)).toEqual(expect.arrayContaining(ids(off)));
    expect(ids(on)[0]).toBe(ids(off)[0]);
    expect(off.text).not.toContain('擴充詞庫');
    expect((await search({ query: '吝嗇', include_extended: 'no' })).text).toContain('true 或 false');
  });

  test('教育部詞條經由擴充詞庫的華語找到時，註明那段文字的出處', async () => {
    const { data, text } = await search({ query: '吝嗇', scope: 'mandarin', limit: 50 });
    const via = data.results.filter((r: Any) => r.is_moe && r.snippet_source !== null);
    expect(via.length).toBeGreaterThan(0);
    for (const r of via) {
      expect(r.mandarin).not.toContain('吝嗇');
      const { name, license, url } = r.snippet_source;
      expect(text).toContain(`命中華語：吝嗇（出自${name}，${license}）${url}`);
    }
    const ids = data.results.flatMap((r: Any) => r.id ?? []);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('這一頁還沒到擴充詞庫時，說明從哪裡開始；翻頁不重複、不遺漏', async () => {
    const whole = await search({ query: '吝嗇', limit: 50 });
    const first = await search({ query: '吝嗇', limit: 3 });
    const from = whole.data.total - whole.data.extended_total;
    expect(first.text).toContain(`排在最後，把 offset 設為 ${from} 可看`);
    const pages = [];
    for (let offset = 0; offset < whole.data.total; offset += 7) {
      pages.push(...(await search({ query: '吝嗇', limit: 7, offset })).data.results);
    }
    expect(pages.slice(0, 50)).toEqual(whole.data.results);
    const { data } = await search({ query: '吝嗇', limit: 5, offset: from });
    expect(data.results.every((r: Any) => !r.is_moe)).toBe(true);
  });

  test('教育部沒有這個華語詞、只能拆開來找時，擴充詞庫整個詞相同的先列，並說清楚不是教育部用字', async () => {
    const { data, text } = await search({ query: '英國', scope: 'mandarin', limit: 50 });
    expect(data.results[0]).toMatchObject({ han: '英國', is_moe: false });
    // 接著是拆開來找的教育部詞條，再來最多兩筆別的寫法
    expect(data.results.slice(1, 3).every((r: Any) => r.is_moe)).toBe(true);
    const flags: boolean[] = data.results.map((r: Any) => r.is_moe);
    const early = flags.slice(0, 5).filter((f) => !f).length;
    expect(early).toBe(2);
    // 後面的照樣是教育部在前、擴充詞庫在最後
    const later = flags.slice(5);
    expect(later).toEqual([...later].sort((x, y) => Number(y) - Number(x)));
    expect(text).toContain(
      '對應華語沒有「英國」這個詞，擴充詞庫有，提前列出 2 筆（不是教育部用字，引用時請說明）',
    );
    const off = await search({ query: '英國', scope: 'mandarin', limit: 50, include_extended: false });
    expect(off.data.results.every((r: Any) => r.is_moe)).toBe(true);
    expect(off.text).not.toContain('擴充詞庫');
  });

  test('提前列的也不重複、不遺漏，總數與翻頁位置正確', async () => {
    for (const query of ['英國', '國民黨', '九份']) {
      const whole = (await search({ query, limit: 50 })).data;
      const pages = [];
      for (let offset = 0; offset < whole.total; offset += 4) {
        pages.push(...(await search({ query, limit: 4, offset })).data.results);
      }
      expect(pages).toHaveLength(whole.total);
      expect(pages.slice(0, 50)).toEqual(whole.results);
      expect(pages.filter((r: Any) => !r.is_moe)).toHaveLength(whole.extended_total);
    }
  });

  test('漢字完全相同也找得到；範圍是釋義、例句時不包含擴充詞庫', async () => {
    const { data } = await search({ query: '凊采', scope: 'headword' });
    expect(data.results[0]).toMatchObject({ han: '凊采', matched_in: 'headword', is_moe: false });
    for (const scope of ['definition', 'example']) {
      expect((await search({ query: '吝嗇', scope })).data.extended_total).toBe(0);
    }
  });
});

describe('taigi_sound_match', () => {
  test('教育部詞表已經有把握：不列擴充詞庫', async () => {
    for (const args of [{ query: '母湯' }, { query: 'm thang' }, { query: '歹細', hint: '不好意思' }]) {
      const { data } = await call('taigi_sound_match', args);
      expect(data.candidates[0].is_moe, args.query).toBe(true);
      expect(data.candidates.every((c: Any) => c.is_moe)).toBe(true);
    }
  });

  test('教育部詞表沒有把握：列在最後、標示、信心最多到「中」、總數不超過 limit', async () => {
    const { data, text } = await call('taigi_sound_match', { query: 'pong phai', hint: '滂湃' });
    const extra = data.candidates.filter((c: Any) => !c.is_moe);
    expect(extra[0]).toMatchObject({
      han: '滂湃',
      matched_reading: 'pông-phài',
      matched_register: '',
      via: 'sound',
      confidence: 'medium',
    });
    expect(data.candidates.slice(-extra.length)).toEqual(extra);
    expect(data.candidates).toHaveLength(5);
    expect(text).toContain(`〔${MARK}〕`);
    const one = await call('taigi_sound_match', { query: 'pong phai', hint: '滂湃', limit: 1 });
    expect(one.data.candidates).toHaveLength(1);
    expect(one.data.candidates[0].is_moe).toBe(true);
  });

  const golden = ['sound_match', 'sound_match_more'].flatMap((name) =>
    readFileSync(`tests/golden/${name}.hanzi.jsonl`, 'utf8').trim().split('\n'),
  );
  const hints = new Map(
    readFileSync('tests/golden/sound_match.hints.jsonl', 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .map((h: { q: string; hint: string }) => [h.q, h.hint]),
  );
  test.each([false, true])('題庫裡的正解沒有因為讓出名額而掉出前五名（有提示：%s）', (hinted) => {
    // 不查俗寫對照表，只看聲音比對
    const lexicon = loadLexicon();
    const extended = loadExtended();
    const lost: string[] = [];
    for (const line of golden) {
      const { q, expect: answers } = JSON.parse(line) as { q: string; expect: { id: number; han: string }[] };
      const [answer] = answers;
      const input = readSoundInput(lexicon, q);
      if (answers.length > 1 || !answer || !('syllables' in input)) continue;
      const hint = hinted ? (hints.get(q) ?? '') : '';
      const result = { ...soundMatch(lexicon, input, { limit: 5, hint, segment: false }), variant: null };
      const candidates = result.candidates.filter((c) => c.via === 'sound');
      const official = { ...result, candidates };
      const extra = extendedMatch({ lexicon, extended }, input, hint, official);
      const right = (list: typeof candidates) =>
        list.some(({ owner }) => stripHanMarks(lexicon.entry(owner).han) === answer.han);
      if (right(candidates) && !right(candidates.slice(0, 5 - extra.length))) lost.push(q);
    }
    expect(lost).toEqual([]);
  });
});

test.skipIf(onWorker)('建置時沒有納入擴充詞庫，以音找字照常運作', async () => {
  const without = await connectTo(openSqliteStore(inject('database')), { extended: false });
  const { isError, data } = await without.call('taigi_sound_match', { query: 'pong phai', hint: '滂湃' });
  expect(isError).toBe(false);
  expect(data.candidates.every((c: Any) => c.is_moe)).toBe(true);
  await without.close();
});
