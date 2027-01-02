/** 漢字標音（docs/05-tools.md 第 5 節、docs/08-testing.md）。標準答案是辭典例句自己的標音。 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { loadMoe } from '../../scripts/adapters/moe.ts';
import type { ExampleRow, MoeData } from '../../scripts/adapters/types.ts';
import { apartWords, nearbyReadings, usualReadings } from '../../scripts/lib/lexicon.ts';
import { annotateHan } from '../../src/core/annotate.ts';
import { Lexicon, type LexiconFile } from '../../src/core/lexicon.ts';
import { keyTonal, parseWord } from '../../src/core/tl.ts';
import { connect } from '../support/client.ts';

const { call, close } = await connect();
afterAll(close);
const annotate = (text: string, options: Record<string, unknown> = {}) =>
  call('taigi_convert', { text, to: 'tl', annotate_han: true, ...options });
// biome-ignore lint/suspicious/noExplicitAny: 測試直接取用輸出欄位
type Any = any;

describe('與辭典例句的標音比對', () => {
  let moe: MoeData;
  let lexiconWith: (learned: Partial<LexiconFile>) => Lexicon;
  let learnApart: (examples: readonly ExampleRow[]) => string[];
  beforeAll(() => {
    moe = loadMoe(readFileSync('data/sources/moe-official/kautian.ods'));
    const read = (name: string) => JSON.parse(readFileSync(join(dirname(inject('database')), name), 'utf8'));
    const file = read('lexicon.json') as LexiconFile;
    const pinyin = read('hanzi-pinyin.json');
    lexiconWith = (learned) => new Lexicon({ ...file, ...learned }, pinyin);
    learnApart = (examples) => apartWords({ ...file, usual: [], nearby: [], apart: [] }, pinyin, examples);
  }, 60_000);

  const syllables = (tl: string) =>
    tl
      .split(/[\s\p{P}]+/u)
      .filter(Boolean)
      .map((t) => keyTonal(parseWord(t, { acceptPoj: false }) ?? []));

  /** 逐音節相符率。音節數對不上的句子整句算錯，不略過 */
  function score(lexicon: Lexicon, examples: readonly ExampleRow[]) {
    let right = 0;
    let total = 0;
    for (const { han, tl } of examples) {
      const expected = syllables(tl);
      const words = annotateHan(lexicon, han).lines.flat();
      const actual = words.flatMap((w) => (typeof w === 'string' ? ['?'] : syllables(w.reading.tl)));
      total += expected.length;
      if (actual.length === expected.length) right += expected.filter((s, i) => s === actual[i]).length;
    }
    return right / total;
  }

  test('辭典的台語例句，沒有一句被說成華語；華語翻譯認得出七成以上', () => {
    const lexicon = lexiconWith({});
    const taigi = moe.examples.filter((e) => lexicon.onlyMandarin(e.han).length > 0);
    expect(taigi.map((e) => e.han)).toEqual([]);
    const long = moe.examples.filter((e) => [...(e.mandarin ?? '')].length >= 12);
    const noticed = long.filter((e) => lexicon.onlyMandarin(e.mandarin ?? '').length > 0);
    expect(noticed.length / long.length).toBeGreaterThan(0.7);
  });

  test('抽查 20 句 ≥ 85%；全部例句 ≥ 93%', () => {
    const apart = learnApart(moe.examples);
    const known = new Set(apart);
    const lexicon = lexiconWith({
      usual: usualReadings(moe, moe.examples, known),
      nearby: nearbyReadings(moe, moe.examples, known),
      apart,
    });
    const step = Math.floor(moe.examples.length / 20);
    const sample = Array.from({ length: 20 }, (_, i) => moe.examples[i * step]).filter(
      (e) => e !== undefined,
    );
    const twenty = score(lexicon, sample);
    const all = score(lexicon, moe.examples);
    console.info(`漢字標音：抽查 20 句 ${(twenty * 100).toFixed(1)}%，全部 ${(all * 100).toFixed(1)}%`);
    expect(twenty).toBeGreaterThanOrEqual(0.85);
    expect(all).toBeGreaterThanOrEqual(0.93);
  });

  test('只用一半例句統計，拿另一半驗證：常用讀音比第一個讀音好，再看前後的字又更好', () => {
    const half = (odd: number) => moe.examples.filter((_, i) => i % 2 === odd);
    const usual = usualReadings(moe, half(0));
    const nearby = nearbyReadings(moe, half(0));
    const first = score(lexiconWith({ usual: [], nearby: [], apart: [] }), half(1));
    const heldOut = score(lexiconWith({ usual, nearby: [], apart: [] }), half(1));
    const beside = score(lexiconWith({ usual, nearby, apart: [] }), half(1));
    const percent = (n: number) => `${(n * 100).toFixed(1)}%`;
    console.info(
      `取第一個讀音 ${percent(first)}，取常用讀音 ${percent(heldOut)}，再看前後的字 ${percent(beside)}`,
    );
    expect(heldOut).toBeGreaterThanOrEqual(0.93);
    expect(heldOut - first).toBeGreaterThan(0.05);
    // 錯的音節至少少十分之一
    expect(1 - beside).toBeLessThan((1 - heldOut) * 0.9);

    // 例句多半不唸成那個詞的，拆開來看：另一半例句也更準
    const apart = learnApart(half(0));
    const known = new Set(apart);
    const split = score(
      lexiconWith({
        usual: usualReadings(moe, half(0), known),
        nearby: nearbyReadings(moe, half(0), known),
        apart,
      }),
      half(1),
    );
    console.info(`再把 ${apart.length} 個多半不唸成那樣的詞目拆開 ${percent(split)}`);
    expect(split).toBeGreaterThan(beside);
  });
});

describe('taigi_convert 的 annotate_han', () => {
  test('依原文順序列出每個詞，附文白註記與詞條連結', async () => {
    const { data, text } = await annotate('我欲去臺北食飯。');
    expect(data.words.map((w: Any) => `${w.han} ${w.tl} ${w.register}`)).toEqual([
      '我 guá 白',
      '欲 beh ',
      '去 khì ',
      '臺北 Tâi-pak ',
      '食 tsia̍h 白',
      '飯 pn̄g 白',
    ]);
    for (const w of data.words) {
      expect(w.url).toBe(`https://sutian.moe.edu.tw/zh-hant/su/${w.entry_id}/`);
      expect(text).toContain(w.url);
      expect(w).not.toHaveProperty('converted');
    }
    expect(data).toMatchObject({ unknown: [], source: { license: 'CC BY-ND 3.0 TW' } });
    expect(text).toContain('我 guá〔白讀〕｜欲 beh｜去 khì｜臺北 Tâi-pak｜食 tsia̍h〔白讀〕｜飯 pn̄g〔白讀〕');
    expect(text).toContain('不含變調');
    expect(text).toContain('出處：教育部《臺灣台語常用詞辭典》（CC BY-ND 3.0 TW）');
  });

  test('文讀與白讀常是不同詞條：選常用的，另一個列在 alternatives', async () => {
    const { data, text } = await annotate('食');
    const [word] = data.words;
    expect(word).toMatchObject({ tl: 'tsia̍h', register: '白' });
    expect(word.alternatives).toContainEqual(expect.objectContaining({ tl: 'si̍t', register: '文' }));
    const other = word.alternatives.find((a: Any) => a.tl === 'si̍t');
    expect(other.entry_id).not.toBe(word.entry_id);
    expect(text).toContain(`si̍t〔文讀〕 ${other.url}`);
  });

  test('常用字選例句裡最常用的讀音，不是第一個詞條的', async () => {
    const { data } = await annotate('人就有講');
    expect(data.words.map((w: Any) => w.tl)).toEqual(['lâng', 'tō', 'ū', 'kóng']);
  });

  test('同一個字照前後的字選讀音，其他讀音仍然列出', async () => {
    const reading = async (text: string, han: string) => {
      const { data } = await annotate(text);
      const word = data.words.find((w: Any) => w.han === han);
      return [word.tl, word.alternatives.map((a: Any) => a.tl)];
    };
    expect(await reading('徛佇遐', '遐')).toEqual(['hia', ['hiah', 'hiâ']]);
    expect(await reading('哪會遐大', '遐')).toEqual(['hiah', ['hia', 'hiâ']]);
    expect((await reading('伊咧食', '咧'))[0]).toBe('teh');
    expect((await reading('食咧', '咧'))[0]).toBe('--leh');
    // 沒有字可看時，取最常用的
    expect((await reading('咧', '咧'))[0]).toBe('teh');
  });

  test('同形同音的詞條全部列出，文白註記不同時不替呼叫端決定', async () => {
    const { data, text } = await annotate('甲');
    const [word] = data.words;
    // 1847 是「指甲、甲等」的甲，1848 是「疼甲欲死」的甲（替代字，沒有文白註記）
    expect([word, ...word.homographs].map((w: Any) => [w.entry_id, w.tl, w.register])).toEqual([
      [1847, 'kah', '白'],
      [1848, 'kah', ''],
    ]);
    expect(word.gloss).toContain('天干');
    expect(word.homographs[0]).toMatchObject({
      gloss: '到。表示抵達某個地點、時間或狀態。',
      url: 'https://sutian.moe.edu.tw/zh-hant/su/1848/',
    });
    expect(word.alternatives.map((w: Any) => `${w.tl}${w.register}`)).toEqual(['kap文']);
    expect(text).toContain('\n甲 kah\n');
    expect(text).toContain('同音的詞條有 2 個，請依句意選');
    expect(text).toContain(`kah　到。表示抵達某個地點、時間或狀態。　${word.homographs[0].url}`);
  });

  test('姓氏、地名的附錄不算同音的詞條', async () => {
    const { data } = await annotate('翁');
    expect(data.words[0]).toMatchObject({ entry_id: 6486, tl: 'ang', register: '白', homographs: [] });
    expect(data.words[0]).not.toHaveProperty('gloss');
  });

  test('分詞取詞數最少的；一樣多時取常用的詞，不是一律最長優先', async () => {
    const words = async (text: string) =>
      (await annotate(text)).data.words.map((w: Any) => `${w.han} ${w.tl}`);
    // 最長優先會切成「有機＋會」「做工＋課」「有意＋思」
    expect(await words('才有機會補救')).toEqual(['才 tsiah', '有 ū', '機會 ki-huē', '補救 póo-kiù']);
    expect(await words('伊做工課誠老練')).toEqual([
      '伊 i',
      '做 tsò',
      '工課 khang-khuè',
      '誠 tsiânn',
      '老練 láu-liān',
    ]);
    expect(await words('對你有意思')).toEqual(['對 tuì', '你 lí', '有 ū', '意思 ì-sù']);
    // 沒有別的切法時照舊
    expect(await words('有機')).toEqual(['有機 iú-ki']);
    expect(await words('伊去做工')).toEqual(['伊 i', '去 khì', '做工 tsò-kang']);
  });

  test('三個以上的數字連著寫是逐字唸的（年份、電話），用辭典收的那一個讀音', async () => {
    const read = async (text: string) => (await annotate(text)).data.words.map((w: Any) => w.tl).join(' ');
    expect(await read('一八三九年')).toBe('it pat sam kiú nî');
    expect(await read('二空三八年')).toBe('jī khòng sam pat nî');
    // 辭典例句：咱著通報一一三專線（it it sam tsuan-suànn）
    expect(await read('一一三專線')).toBe('it it sam tsuan-suànn');
    // 數字裡剛好有詞目（三八 sam-pat）也照樣逐字唸；整串是詞目、或詞目比數字長的不拆
    expect(await read('二二八公園')).toBe('Jī-jī-pat Kong-hn̂g');
    // 兩個的多半是口語的約數；詞目照詞目
    expect(await read('三四个')).toBe('sann sì ê');
    expect(await read('五四三')).toBe('gōo-sì-sann');
    expect(await read('一个人')).toBe('tsi̍t ê lâng');
  });

  test('「一」在數字的尾數、月份唸 it，算幾個的唸 tsi̍t', async () => {
    const read = async (text: string) => (await annotate(text)).data.words.map((w: Any) => w.tl).join(' ');
    expect(await read('十一點')).toBe('tsa̍p it tiám');
    expect(await read('二十一')).toBe('jī tsa̍p it');
    expect(await read('千一')).toBe('tshian it');
    expect(await read('一百一十')).toBe('tsi̍t pah it tsa̍p');
    expect(await read('一月真寒')).toBe('it gue̍h tsin kuânn');
    expect(await read('一月日')).toBe('tsi̍t gue̍h-ji̍t');
    expect(await read('一百')).toBe('tsi̍t pah');
  });

  test('少見的詞目不蓋過常用的唸法；只問那個詞時照那個詞', async () => {
    const read = async (text: string) => (await annotate(text)).data.words.map((w: Any) => w.tl).join(' ');
    // 「有通」ū-thong 是一個詞（行得通），例句的「有通食」都唸 thang
    expect(await read('我有通食')).toBe('guá ū thang tsia̍h');
    expect(await read('有通')).toBe('ū-thong');
    // 附錄的車站、節氣
    expect(await read('考試得十分')).toBe('khó-tshì tit tsa̍p hun');
    expect(await read('落大雪')).toBe('lo̍h tuā seh');
  });

  test('同音的另一條註記不同時列出來：「恨」hūn 有文讀和白讀', async () => {
    const { data } = await annotate('恨');
    const [word] = data.words;
    expect([word, ...word.homographs].map((w: Any) => `${w.tl}${w.register}`)).toEqual(['hūn文', 'hūn白']);
  });

  test('逐字唸的數字：其他讀音仍然列出，文白註記與連結照舊', async () => {
    const { data } = await annotate('一四二九');
    const nine = data.words[3];
    expect(nine).toMatchObject({ han: '九', tl: 'kiú', register: '文', entry_id: 42 });
    expect(nine.url).toBe('https://sutian.moe.edu.tw/zh-hant/su/42/');
    expect(nine.alternatives.map((a: Any) => `${a.tl}${a.register}`)).toContain('káu白');
  });

  test('數字中間的「〇」「○」辭典沒有收，不標音，但前後仍然算連著', async () => {
    const circle = await annotate('二○三八年');
    expect(circle.data.words.map((w: Any) => `${w.han} ${w.tl}`)).toEqual([
      '二 jī',
      '三 sam',
      '八 pat',
      '年 nî',
    ]);
    const zero = await annotate('二〇三八年');
    expect(zero.data.words.map((w: Any) => `${w.han} ${w.tl}`)).toEqual([
      '二 jī',
      '三 sam',
      '八 pat',
      '年 nî',
    ]);
    expect(zero.data.unknown).toEqual(['〇']);
  });

  test('最長的詞優先；分行保留；查不到的字列在 unknown', async () => {
    const { data, text } = await annotate('歹勢\n毋通㐂㐂');
    expect(data.words.map((w: Any) => w.han)).toEqual(['歹勢', '毋通']);
    expect(data.unknown).toEqual(['㐂']);
    expect(text).toContain('歹勢 pháinn-sè\n毋通 m̄-thang｜㐂 ？｜㐂 ？');
    expect(text).toContain('辭典查不到：㐂');
  });

  test('夾雜的拼音照常轉寫；標音也轉成指定的寫法，原文的臺羅仍在 tl', async () => {
    const { data, text } = await annotate('食飯 guá', { to: 'poj' });
    expect(data.text).toBe('食飯 góa');
    expect(data.words[0]).toMatchObject({ tl: 'tsia̍h', converted: 'chia̍h' });
    expect(text).toContain('食 chia̍h〔白讀〕｜飯 pn̄g〔白讀〕');
  });

  test('送來的是華語：標音照做，但先說那是照字唸，要改寫成台語再標', async () => {
    const { data, text } = await annotate('我們昨天很晚才吃飯嗎');
    expect(data.words.length).toBeGreaterThan(0);
    expect(data.meta.notice).toMatch(/^「我們」「昨天」.*是華語的寫法，辭典的台語例句從來不這樣寫/);
    expect(data.meta.notice).toContain('先用 taigi_search 查');
    expect(text).toContain('是華語的寫法');
  });

  test('沒有漢字、沒有開啟時', async () => {
    const none = await annotate('guá');
    expect(none.data).toMatchObject({ words: [], unknown: [] });
    expect(none.text).toContain('沒有可以標音的漢字');
    const off = await call('taigi_convert', { text: '食飯', to: 'tl' });
    for (const key of ['words', 'unknown', 'source']) expect(off.data).not.toHaveProperty(key);
  });

  test('上限 2,000 字元', async () => {
    expect((await annotate('食'.repeat(2_000))).isError).toBe(false);
    const { isError, text } = await annotate('食'.repeat(2_001));
    expect(isError).toBe(true);
    expect(text).toContain('上限 2,000 個字元');
  });
});
