/** taigi_lookup：docs/05-tools.md 第 1 節的每條行為。 */
import { afterAll, describe, expect, test } from 'vitest';
import { occursIn } from '../../src/core/phrase.ts';
import { connect } from '../support/client.ts';
import { loadLexicon } from '../support/lexicon.ts';

const { call, close } = await connect();
afterAll(close);
const lookup = (query: string, options: Record<string, unknown> = {}) =>
  call('taigi_lookup', { query, ...options });
const ids = (reply: { data: { results: { id: number }[] } }) => reply.data.results.map((r) => r.id);

describe('查詢類型', () => {
  test.each([
    '毋通',
    'm̄-thang',
    'm7-thang1',
    'm thang',
    '1060',
    '１０６０',
    'M̄-THANG',
    'ｍ７－ｔｈａｎｇ１',
    ' 毋通 ',
  ])('「%s」都回同一個詞條', async (query) => {
    expect(ids(await lookup(query))).toEqual([1060]);
  });

  test('白話字也查得到', async () => {
    expect(ids(await lookup('goá'))).toEqual(ids(await lookup('guá')));
  });

  test('完整詞條的內容是官方原文', async () => {
    const { data, text } = await lookup('毋通');
    expect(data.results[0]).toMatchObject({
      han: '毋通',
      tl: 'm̄-thang',
      match: 'exact',
      matched_variant: null,
      type: '主詞目',
      categories: ['副詞'],
      mandarin: ['不可', '不要'],
      senses: [
        {
          pos: '副詞',
          definition: '不可以、不要。是一種語氣較委婉的勸說或請求。',
          examples: [
            { han: '你毋通傷晏轉來。', tl: 'Lí m̄-thang siunn uànn tńg--lâi.', mandarin: '你別太晚回來。' },
          ],
          synonyms: [{ han: '甭', tl: 'bàng' }],
          antonyms: [{ han: '通', tl: 'thang' }],
        },
      ],
    });
    expect(text.split('\n').slice(0, 5)).toEqual([
      '毋通　m̄-thang　〔主詞目〕',
      '【副詞】不可以、不要。是一種語氣較委婉的勸說或請求。',
      '　例：你毋通傷晏轉來。　Lí m̄-thang siunn uànn tńg--lâi.（你別太晚回來。）',
      '　近義：甭 bàng',
      '　反義：通 thang',
    ]);
  });
});

describe('文讀與白讀', () => {
  test('「九」的 káu 標白讀、kiú 標文讀', async () => {
    const { data, text } = await lookup('九');
    const readings = data.results.flatMap((r: { readings: unknown[] }) => r.readings);
    expect(readings).toContainEqual({ tl: 'káu', kind: 'main', register: '白', note: null });
    expect(readings).toContainEqual({ tl: 'kiú', kind: 'main', register: '文', note: null });
    expect(text).toContain('九　káu〔白讀〕　〔主詞目〕');
    expect(text).toContain('九　kiú〔文讀〕　〔主詞目〕');
  });

  test('註記涵蓋同一格並列的全部讀音', async () => {
    const { data, text } = await lookup('1211');
    expect(data.results[0].readings).toEqual([
      { tl: 'hué', kind: 'main', register: '白', note: null },
      { tl: 'hé', kind: 'main', register: '白', note: null },
    ]);
    expect(text).toContain('火　hué〔白讀〕／hé〔白讀〕');
  });

  test('官方沒有標的讀音，register 是空字串', async () => {
    const { data } = await lookup('毋通');
    expect(data.results[0].readings[0].register).toBe('');
  });
});

describe('漢字', () => {
  test('詞目優先於異用字', async () => {
    const { data } = await lookup('台');
    expect(data.results.map((r: { han: string }) => r.han)).toEqual(['台']);
    expect(data.results[0].match).toBe('exact');
  });

  test('查異用字會回到詞目，並標示經由異用字命中', async () => {
    const { data, text } = await lookup('企台');
    expect(data.results[0]).toMatchObject({ han: '徛台', match: 'han_variant', matched_variant: '企台' });
    expect(text).toContain('「企台」是另一種寫法，教育部推薦用字是「徛台」。');
  });

  test.each([
    ['要', '欲', 'beh'],
    ['合', '佮', 'kah'],
    ['土', '塗', 'thôo'],
    ['事', '代', 'tāi'],
  ])('「%s」自己是詞目，也是「%s」的異用字：詞目照列，另外建議推薦用字', async (query, han, tl) => {
    const { data, text } = await lookup(query);
    expect(data.results[0].han).toBe(query);
    expect(data.suggestions.map((s: { han: string }) => s.han)).toContain(han);
    expect(data.meta.notice).toContain(`${han}（${tl}`);
    expect(text).toContain('辭典也把這個寫法列為下面這幾個詞的異用字');
  });

  test('「台」「臺」寫法不同時也查得到，標示為另一種寫法', async () => {
    const { data } = await lookup('台北');
    expect(data.results[0]).toMatchObject({ han: '臺北', match: 'han_variant', matched_variant: '台北' });
  });

  test('替代字：用不含註記的字查得到，並標示', async () => {
    const { data, text } = await lookup('一', { limit: 20 });
    const entry = data.results.find((r: { id: number }) => r.id === 1);
    expect(entry).toMatchObject({ han: '一', is_substitute: true });
    expect(text).toContain('一〔替代字〕　tsi̍t');
  });
});

describe('拼音', () => {
  test('有標調時只回聲調相同的', async () => {
    const { data } = await lookup('káu', { limit: 20 });
    expect(data.results.length).toBeGreaterThan(1);
    for (const r of data.results) {
      expect(r.match).toBe('exact');
      expect(r.readings.map((x: { tl: string }) => x.tl.toLowerCase())).toContain('káu');
    }
  });

  test('沒標調時用去調比對並標示', async () => {
    const { data, text } = await lookup('m thang');
    expect(data.results[0].match).toBe('toneless');
    expect(text).toContain('不計聲調');
  });

  test('標了調但沒有這個聲調時，退回去調比對', async () => {
    const { data } = await lookup('m2-thang');
    expect(data.results[0]).toMatchObject({ id: 1060, match: 'toneless' });
  });

  test('用任何一個讀音都查得到同一個詞條', async () => {
    const { data } = await lookup('袂得過');
    const [entry] = data.results;
    expect(entry.readings.length).toBeGreaterThan(1);
    for (const { tl } of entry.readings) expect(ids(await lookup(tl, { limit: 20 }))).toContain(entry.id);
  });

  test('主詞目優先，再依常用度', async () => {
    const { data } = await lookup('kau', { limit: 20 });
    const rank = ['主詞目', '臺華共同詞', '單字不成詞者', '近反義詞不單列詞目者', '附錄'];
    const ranks = data.results.map((r: { type: string }) => rank.indexOf(r.type));
    expect(ranks).toEqual([...ranks].sort());
  });
});

describe('detail 與 limit', () => {
  test('brief 不含釋義明細', async () => {
    const { data, text } = await lookup('毋通', { detail: 'brief' });
    expect(data.results[0]).not.toHaveProperty('senses');
    expect(data.results[0].gloss).toBe('不可以、不要。是一種語氣較委婉的勸說或請求。');
    expect(text).not.toContain('例：');
  });

  test('超過 limit 時標示截斷', async () => {
    const short = await lookup('káu', { limit: 1 });
    expect(short.data.results).toHaveLength(1);
    expect(short.data.meta.truncated).toBe(true);
    expect((await lookup('毋通')).data.meta.truncated).toBe(false);
  });
});

describe('查無結果不是錯誤', () => {
  test('漢字：建議包含這個字串的詞目', async () => {
    const { isError, data } = await lookup('毋通按');
    expect(isError).toBe(false);
    expect(data.results).toEqual([]);
    const partial = await lookup('物館');
    expect(partial.data.results).toEqual([]);
    expect(partial.data.suggestions).toHaveLength(5);
    for (const s of partial.data.suggestions) expect(s.han).toContain('物館');
  });

  test.each([
    ['蟑螂', '虼蚻', '如果查的是華語詞，對應的台語詞是：'],
    ['嘎逼', '咖啡', '發音接近的：'],
    ['物館', '博物館', '詞目裡包含這幾個字的：'],
  ])('「%s」建議「%s」，文字與結構化資料都說明是為什麼', async (query, han, label) => {
    const { data, text } = await lookup(query);
    expect(data.results).toEqual([]);
    expect(data.suggestions[0]).toMatchObject({ han });
    expect(text).toContain(label);
    expect(data.meta.notice).toContain(label + han);
  });

  test('好幾個詞連在一起，例句就這樣寫：附上例句與拆開來的詞，不猜聲音', async () => {
    const { data, text } = await lookup('無代誌');
    expect(data.results).toEqual([]);
    expect(data.suggestions.map((s: { han: string }) => s.han)).toEqual(['無', '代誌']);
    expect(data.meta.notice).toMatch(
      /例句：[^　]*無代誌[^　]*　\S.*　出自詞條「.+」https:\/\/sutian\.moe\.edu\.tw\S+ 。/,
    );
    expect(data.meta.notice).toContain('拆開來是：無 bô＋代誌 tāi-tsì。');
    expect(text).not.toContain('查不到');
  });

  test('例句沒有，但拆開來每個詞都有收：說明白，也提醒可能是借音字', async () => {
    const { data } = await lookup('毋免客氣');
    expect(data.suggestions.map((s: { han: string }) => s.han)).toEqual(['毋免', '客氣']);
    expect(data.meta.notice).toContain('拆開來每個詞教育部辭典都有收');
    expect(data.meta.notice).toContain('請用 taigi_sound_match 查，並在 hint 填意思');
  });

  test.each([
    ['毋要緊', ['無要緊', '袂要緊'], '毋要緊'],
    ['毋一定', ['無一定'], '毋一定'],
    ['無知影', ['毋知影'], '無知影'],
    ['伊毋要緊', ['無要緊', '袂要緊'], '毋要緊'],
  ])('「%s」的否定字和辭典收的不同：指出辭典收的，不說可以這樣寫', async (query, listed, written) => {
    const { data, text } = await lookup(query);
    const found = new Set(data.suggestions.map((s: { han: string }) => s.han.replace(/【.】/gu, '')));
    expect([...found]).toEqual(listed);
    expect(data.meta.notice).toContain(
      `教育部辭典收的是${listed.map((h) => `「${h}」`).join('')}，沒有「${written}」。`,
    );
    expect(text).toContain('辭典收的是這幾個：');
    expect(data.meta.notice).not.toContain('就可以這樣寫');
  });

  test('兩種否定都有人說的（袂去、無去），例句用過就不算弄錯', async () => {
    expect((await lookup('我袂去')).data.meta.notice).not.toContain('教育部辭典收的是');
  });

  test.each(['每一工', '每一頓', '每一間'])(
    '「%s」：「每」很少用，但例句裡常常接「一」，不能說查不到',
    async (query) => {
      const { notice } = (await lookup(query)).data.meta;
      expect(notice).toContain('意思相符就可以這樣寫');
      expect(notice).not.toContain('不要自己造一個寫法');
    },
  );

  test.each(['母湯按', '細漢仔湯', '安捏講', '歹謝喔'])('「%s」不會被當成寫法沒有問題', async (query) => {
    expect((await lookup(query)).data.meta.notice).not.toContain('意思相');
  });

  test('簡體字寫的台語詞一樣查得到', async () => {
    expect((await lookup('欢喜')).data.results[0]).toMatchObject({ han: '歡喜' });
    expect((await lookup('吃饭')).data.suggestions[0]).toMatchObject({ han: '食' });
  });

  test.each([
    ['有點', ['有淡薄', '有', '點']],
    ['住在', ['蹛']],
    ['他的', ['伊', '的']],
  ])('很常見的華語說法「%s」：有建議，不說查不到', async (query, first) => {
    const { data } = await lookup(query);
    expect(data.suggestions.map((s: { han: string }) => s.han).slice(0, first.length)).toEqual(first);
  });

  test.each([
    ['母湯按', '母湯', '毋通', '是俗寫，正字是'],
    ['安捏講', '安捏', '按呢', '是俗寫，正字是'],
    ['甲意你', '甲意', '佮意', '是俗寫，正字是'],
    ['大誌足濟', '大誌', '代誌', '可能是俗寫，意思相符的話正字是'],
  ])('短語「%s」裡有俗寫「%s」：指出正字是「%s」', async (query, found, han, label) => {
    const { data, text } = await lookup(query);
    expect(data.results).toEqual([]);
    expect(data.suggestions[0]).toMatchObject({ han });
    expect(data.meta.notice).toContain(`「${found}」${label}「${han}」`);
    expect(text).toContain(`「${found}」${label}「${han}」`);
  });

  test('拆得開、但有很少單獨使用的字：兩種可能都說，不說可以這樣寫', async () => {
    const { data } = await lookup('拔辣');
    expect(data.suggestions.map((s: { han: string }) => s.han)).toEqual(['拔', '辣']);
    expect(data.meta.notice).toContain('也可能是照聲音寫的借音字');
    expect(data.meta.notice).toContain('請用 taigi_sound_match 查');
    expect(data.meta.notice).not.toContain('意思相符就可以這樣寫');
  });

  test.each([
    ['吃飯', '食飯', ['食', '飯']],
    ['給我', '予我', ['予', '我']],
    ['他的', '伊的', ['伊', '的']],
  ])('日常的華語說法「%s」：說明例句多半寫「%s」，列拆開來的詞', async (query, han, parts) => {
    const { data, text } = await lookup(query);
    expect(data.meta.notice).toMatch(new RegExp(`「${query}」的 \\d+ 句，台語有 \\d+ 句寫「${han}」。`));
    expect(text).toContain(`寫「${han}」。`);
    expect(data.suggestions.map((s: { han: string }) => s.han).slice(0, parts.length)).toEqual(parts);
  });

  test('辭典的華語文字裡有、但沒有詞條對應的：拆開來列每一段', async () => {
    const { data } = await lookup('一次');
    expect(data.meta.notice).toContain(
      '辭典的華語文字裡有「一次」，但沒有單一詞條可以對應，所以拆成「一」「次」找。',
    );
    expect(data.suggestions.map((s: { han: string }) => s.han)).toContain('擺');
  });

  test('例句的華語翻譯裡就有的說法（有些、再來）：是華語，附上那幾句，不說是借音字、不猜聲音', async () => {
    for (const query of ['有些', '每個人', '再來']) {
      const { data, text } = await lookup(query);
      expect(data.meta.notice, query).toContain(`辭典例句的華語翻譯裡，和「${query}」用字最像的有這幾句`);
      expect(text, query).not.toContain('發音接近');
    }
  });

  test('每個詞辭典都有收，卻是華語的說法（都是）：附上台語怎麼寫（攏是）', async () => {
    const { data } = await lookup('都是');
    expect(data.meta.notice).toContain('攏是');
  });

  test('只在一句翻譯裡剛好接起來的字（耍賴打滾）不算華語的說法', async () => {
    const { data } = await lookup('賴打');
    expect(JSON.stringify(data.meta.notice ?? '')).not.toContain('辭典例句的華語翻譯裡，和「賴打」');
  });

  test('例句裡剛好跨過兩個詞的字不算', () => {
    const lexicon = loadLexicon();
    expect(occursIn(lexicon, '伊講無代誌矣', '無代誌')).toBe(true);
    expect(occursIn(lexicon, '伊的代誌', '的代')).toBe(false);
  });

  test('好幾個詞的拼音：依序列出每一段聲音相同的詞', async () => {
    const { data } = await lookup('guá beh khì');
    expect(data.suggestions.map((s: { han: string }) => s.han)).toEqual(['我', '欲', '去']);
  });

  test('連著寫的拼音：切成音節再查', async () => {
    for (const query of ['tngkhi', 'tńgkhì', 'tng2khi3']) {
      const { data } = await lookup(query);
      expect(data.results[0]?.han, query).toBe('轉去');
      expect(data.results[0]?.match, query).toBe(query === 'tngkhi' ? 'toneless' : 'exact');
    }
    const { data } = await lookup('guábehkhì');
    expect(data.suggestions.map((s: { han: string }) => s.han)).toEqual(['我', '欲', '去']);
  });

  test('釋義裡只是提到的，不說是對應的台語詞', async () => {
    for (const place of ['澎湖', '金門', '福建']) {
      expect((await lookup(place)).data.meta.notice, place).not.toContain('對應的台語詞是');
    }
  });

  test('去掉「很」「吧」才對得到的華語詞：說明是哪個詞的台語，不說就是查的那個詞', async () => {
    for (const [query, term, han] of [
      ['很累', '累', '忝'],
      ['網吧', '網', '網'],
    ] as const) {
      const { data, text } = await lookup(query);
      expect(data.meta.notice).not.toContain('對應的台語詞是');
      expect(text).toContain(`辭典的對應華語沒有「${query}」。「${term}」的台語是下面這幾個，意思相符才用：`);
      expect(data.suggestions[0].han).toContain(han);
    }
  });

  test('諺語自己有句號時，不再加一個', async () => {
    const { data } = await lookup('戲尾');
    expect(data.meta.notice).toContain('好酒沉甕底，好戲佇戲尾。');
    expect(data.meta.notice).not.toContain('。。');
  });

  test.each(['A賽', 'a賽', 'Ａ賽', 'ａ賽'])('對照表的英文字母不分大小寫、全形半形：%s', async (query) => {
    expect((await lookup(query)).data.results[0]).toMatchObject({ han: '會使' });
  });

  test('沒有釋義的詞目：說它是哪個詞的反義詞，並附上那個詞條', async () => {
    const { data, text } = await lookup('好食');
    expect(data.results[0]).toMatchObject({ id: 18210, gloss: null });
    expect(data.suggestions[0]).toMatchObject({ id: 1006, han: '歹食', gloss: '不好吃、很難吃。' });
    expect(text).toContain('「好食」沒有釋義，辭典把它列為「歹食」的反義詞。');
    expect((await lookup('毋通')).data.meta.notice).not.toContain('沒有釋義');
  });

  test.each([
    ['ó·-á', '烏鴉'],
    ['pháiᴺ-sè', '歹勢'],
    ['m⁷-thang¹', '毋通'],
    ['pháinn\u2212sè', '歹勢'],
    ['毋\u200b通', '毋通'],
  ])('常見的打法「%s」也查得到', async (query, han) => {
    expect((await lookup(query)).data.results[0]).toMatchObject({ han });
  });

  test('只有擴充詞庫收的華語詞：同時建議對應的教育部詞條', async () => {
    const { data } = await lookup('廁所');
    expect(data.results[0]).toMatchObject({ han: '廁所', is_moe: false });
    expect(data.suggestions[0]).toMatchObject({ han: '便所' });
    expect(data.meta.notice).toContain('對應的台語詞是：便所');
  });

  test('華語詞改用搜尋，借音字改用以音找字', async () => {
    const { isError, text } = await lookup('不好意思');
    expect(isError).toBe(false);
    expect(text).toContain('taigi_search');
    expect(text).toContain('taigi_sound_match');
  });

  test('拼音：建議音節開頭相同的詞', async () => {
    const { data } = await lookup('m thang tsia');
    expect(data.results).toEqual([]);
    expect(data.suggestions[0].id).toBe(1060);
  });

  test('編號不存在', async () => {
    const { isError, data } = await lookup('99999999');
    expect(isError).toBe(false);
    expect(data).toMatchObject({ results: [], suggestions: [] });
  });
});

describe('輸入不合法時用中文說明怎麼修正', () => {
  test.each<[string, Record<string, unknown>, string]>([
    ['缺少 query', {}, '缺少 query'],
    ['空白', { query: '　 ' }, '缺少 query'],
    ['太長', { query: '毋'.repeat(51) }, '上限 50 個字元'],
    ['無法辨識', { query: 'hello world' }, '不是漢字、詞目編號，也不是可辨識的台語拼音'],
    ['limit 超出範圍', { query: '毋通', limit: 21 }, 'limit 必須是 1 到 20 的整數'],
    ['detail 不對', { query: '毋通', detail: 'all' }, 'detail 只能是 brief、full 其中之一'],
    ['多餘的參數', { query: '毋通', lang: 'zh' }, '不支援的參數：lang'],
  ])('%s', async (_name, args, message) => {
    const { isError, text } = await call('taigi_lookup', args);
    expect(isError).toBe(true);
    expect(text).toContain(message);
    expect(text).not.toMatch(/validation|invalid|expected/i);
  });

  test('剛好 50 個擴充區漢字可以查', async () => {
    expect((await lookup('𪜶'.repeat(50))).isError).toBe(false);
  });
});

describe('擴充詞庫對到的教育部詞條', () => {
  test('辭典與對照表都沒有的寫法，先列它，不再猜聲音', async () => {
    const { data, text } = await lookup('剉冰');
    expect(data.results).toEqual([]);
    expect(data.suggestions.map((s: { han: string }) => s.han)).toEqual(['礤冰']);
    expect(data.meta.notice).toContain('這個對應不是教育部整理的，請確認意思相符再用。出自iTaigi');
    expect(text).toContain('其他台語辭典對到的教育部詞條（意思相符的話，用這裡的寫法）：');
    expect(text).not.toContain('可能是照聲音寫的借音字');
  });

  test('辭典的對應華語就有的，照辭典的，不提擴充詞庫', async () => {
    const { data } = await lookup('廁所');
    expect(data.suggestions[0].han).toBe('便所');
    expect(data.meta.notice).not.toContain('其他台語辭典把');
  });
});
