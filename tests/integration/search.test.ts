/** taigi_search：docs/05-tools.md 第 2 節的每個範圍與排序規則。 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { build } from '../../scripts/build-data.ts';
import { NOTICE } from '../../src/mcp/schemas.ts';
import { openSqliteStore } from '../../src/store/sqlite.ts';
import { connect, connectTo, onWorker } from '../support/client.ts';

const { call, close } = await connect();
afterAll(close);
const search = (query: string, options: Record<string, unknown> = {}) =>
  call('taigi_search', { query, ...options });

interface Result {
  id: number;
  han: string;
  type: string;
  mandarin: string[];
  matched_in: string;
  snippet: string;
}
const TYPES = ['主詞目', '臺華共同詞', '單字不成詞者', '近反義詞不單列詞目者', '附錄'];
const isSorted = (values: number[]) => values.every((v, i) => i === 0 || (values[i - 1] ?? 0) <= v);

test('全形與半形的字母找到同樣的結果，回傳的仍是原文', async () => {
  for (const [query, original] of [
    ['K金', '二十四Ｋ金'],
    ['X光', 'Ｘ光'],
  ] as const) {
    const { data } = await search(query);
    expect(JSON.stringify(data)).toContain(original);
    const wide = query.replace(/[A-Z]/, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));
    expect((await search(wide)).data).toEqual(data);
  }
});

test('用簡體字查，和用繁體字查的結果相同', async () => {
  for (const [simplified, traditional] of [
    ['不好意思', '不好意思'],
    ['谢谢', '謝謝'],
    ['头发', '頭髮'],
    ['厕所', '廁所'],
    ['吃饭', '吃飯'],
    ['以后', '以後'],
  ] as const) {
    const ids = async (query: string) => (await search(query)).data.results.map((r: Result) => r.id);
    expect(await ids(simplified), simplified).toEqual(await ids(traditional));
  }
});

describe('用華語找台語', () => {
  test.each([
    ['不好意思', '歹勢'],
    ['不要', '毋通'],
    ['什麼', '啥物'],
  ])('「%s」的前三名含「%s」', async (query, expected) => {
    const { data } = await search(query, { scope: 'mandarin' });
    expect(data.results.slice(0, 3).map((r: Result) => r.han)).toContain(expected);
  });

  test.each([
    ['小心', [1, 3, 4, 5, 6]],
    ['垃圾', [1, 2, 3, 4, 5, 6]],
  ])(
    '「%s」的順序：對應華語、釋義的短語、擴充詞庫指到的詞條、對應華語包含、釋義包含、例句的翻譯',
    async (query, expected) => {
      const { data } = await search(query, { scope: 'mandarin', limit: 50 });
      const phrase = new RegExp(`(^|指|[^\\p{L}])${query}([^\\p{L}]|$)`, 'u');
      const tiers = data.results.map((r: Result) => {
        if (r.mandarin.includes(query)) return 1;
        if (r.matched_in === 'definition' && phrase.test(r.snippet ?? '')) return 2;
        if (r.matched_in === 'mandarin' && r.snippet === query) return 3;
        if (r.mandarin.some((m) => m.includes(query))) return 4;
        return r.matched_in === 'definition' ? 5 : 6;
      });
      expect([...new Set(tiers)]).toEqual(expected);
    },
  );

  test.each([
    ['懷孕', '有身'], // 對應華語還有「身」「身軀」，意思專一、釋義就這樣寫的先列
    ['老鼠', '鳥鼠'], // 兩個字的華語詞先列兩個字的台語詞，不是「鼠」
    ['害羞', '驚見笑'], // 對應華語沒有，釋義有
  ])('「%s」的前三名含「%s」：常用而且意思貼近的先列', async (query, expected) => {
    const { data } = await search(query, { scope: 'mandarin' });
    expect(data.results.slice(0, 3).map((r: Result) => r.han)).toContain(expected);
    expect(data.meta.notice).toContain(NOTICE);
    expect(data.meta.notice).not.toContain('改用');
  });

  test.each([
    ['房子', '厝', '房子'], // 對應華語是「房子」的還有房屋，辭典例句幾乎都用厝
    ['沒有', '無', '沒有'],
    ['小孩', '囡仔', '小孩子'], // 對應華語只是包含「小孩」，但例句多半用它
    ['還沒', '猶未', '還沒有'],
  ])('沒有調查過的華語詞，辭典例句實際用的詞條先列：%s → %s', async (query, han, snippet) => {
    const { data } = await search(query, { scope: 'mandarin' });
    expect(data.results[0]).toMatchObject({ han, matched_in: 'mandarin', snippet });
  });

  test('寫法相同的詞條，例句常唸的讀音先列', async () => {
    const { data } = await search('沒有', { scope: 'mandarin' });
    expect(data.results.slice(0, 2).map((r: Result & { tl: string }) => r.tl)).toEqual(['bô', 'bû']);
  });

  test('官方「詞彙比較」調查過的華語詞：越多腔調這樣說的越前面，並說明各有幾個', async () => {
    const { data, text } = await search('聊天', { scope: 'mandarin' });
    expect(data.results[0]).toMatchObject({ han: '開講', matched_in: 'mandarin', snippet: '聊天' });
    expect(data.meta.notice).toContain('辭典調查過十個腔調怎麼說「聊天」：開講 8 個');
    expect(text).toContain('辭典調查過十個腔調怎麼說「聊天」：開講 8 個');
  });

  test.each([
    ['看醫生', '看醫生', '看醫生'], // 對應華語沒有這個詞
    ['清明節', '清明', '清明節'],
    ['么子', '屘囝', '么兒、么子'], // 表裡一格寫了兩個說法
  ])('「詞彙比較」也查得到：%s', async (query, han, snippet) => {
    const { data } = await search(query, { scope: 'mandarin' });
    expect(data.results[0]).toMatchObject({ han, matched_in: 'mandarin', snippet });
  });

  test.each([
    // 最多腔調用的說法不是詞目：附羅馬字並標明
    ['曬太陽', '：曝日頭（pha̍k-ji̍t-thâu，不是詞目） 9 個、曝日 1 個。'],
    ['打雷', '：霆雷（tân-luî，不是詞目） 8 個、霆雷公 4 個。'],
    // 每一種說法都不是詞目
    ['辣椒醬', '辭典調查過十個腔調怎麼說「辣椒醬」：'],
    // 假名對到用羅馬字當詞目的詞條；寫法就是羅馬字時不重複
    ['啤酒', '：麥仔酒 10 個、bì-lù 9 個、'],
    ['玩偶', 'o-lín-gió（不是詞目） 4 個'],
    // 只差在附註的分開說；太多種時只列前幾種
    ['去世', '「去世」：死去 9 個'],
    ['去世', '，另外還有 7 種說法。'],
  ])('十個腔調的每一種說法都說，不是詞目的標明：%s %s', async (query, sentence) => {
    const { data, text } = await search(query, { scope: 'mandarin', limit: 1 });
    expect(data.meta.notice).toContain(sentence);
    expect(text).toContain(sentence);
  });

  test('十個腔調怎麼說：翻頁不重複說，改用別的說法找時說的是那個說法', async () => {
    expect((await search('聊天', { offset: 5 })).data.meta.notice).not.toContain('辭典調查過');
    expect((await search('生病了')).data.meta.notice).toContain('怎麼說「生病」');
    expect((await search('聊天', { scope: 'headword' })).data.meta.notice).not.toContain('辭典調查過');
  });

  test('調查過、但沒有詞條的華語詞：不當成借音字', async () => {
    const { data } = await search('兩百八十', { scope: 'mandarin' });
    expect(data.meta.notice).toContain('怎麼說「兩百八十」');
    expect(data.meta.notice).not.toContain('借音字');
  });

  test('「詞彙比較」的漢字和詞目相同、讀音不同時，不當成同一個詞', async () => {
    // 「大秤」說 tuā-niū，寫作「大量」；詞目「大量」唸 tāi-liōng，是「很多」
    const { data } = await search('大秤', { scope: 'mandarin' });
    expect(data.results.map((r: Result) => r.han)).not.toContain('大量');
  });

  test('去掉程度副詞與語尾才找得到時，說明改用什麼找', async () => {
    const { data, text } = await search('很聰明', { scope: 'mandarin' });
    expect(data.meta.notice).toContain('沒有「很聰明」這個詞，改用「聰明」找');
    expect(data.results.slice(0, 3).map((r: Result) => r.han)).toContain('巧');
    expect(text).toContain('沒有「很聰明」這個詞，改用「聰明」找');
  });

  test('只在釋義裡找到的說法：去掉程度副詞與語尾以後有對應華語的也列，排在後面', async () => {
    const { data, text } = await search('很亂', { scope: 'mandarin' });
    const found = data.results.map((r: Result) => r.han);
    expect(found[0]).toBe('挐絞絞'); // 釋義就寫「形容很亂」
    expect(found.indexOf('亂')).toBeGreaterThan(0); // 對應華語是「亂」
    const said = '對應華語沒有「很亂」這個詞，另外用「亂」找的排在後面。請確認意思';
    expect(data.meta.notice).toContain(said);
    expect(text).toContain(said);
    const later = await search('年輕的', { scope: 'mandarin' });
    expect(later.data.results.map((r: Result) => r.han)).toContain('少年');
    expect(later.data.meta.notice).toContain('另外用「年輕」找的排在後面');
  });

  test.each([
    ['很快', '緊'],
    ['很少', '少'],
    ['以前的', '較早'],
    // 例句補進來的（這款）比臺華共同詞（這種）先列：用得一樣多時，共同詞不會超過它
    ['這種', '這款'],
  ])('例句多半這樣用的說法，直接排第一：「%s」→「%s」', async (query, expected) => {
    const { data } = await search(query, { scope: 'mandarin' });
    expect(data.results[0]).toMatchObject({ han: expected, matched_in: 'mandarin' });
    expect(data.meta.notice).not.toContain('另外用');
  });

  test('沒有單一詞條可以對應的說法，說明例句多半怎麼寫；只在第一頁說', async () => {
    const { data, text } = await search('放在', { scope: 'mandarin' });
    const said = '辭典例句的華語翻譯有「放在」的 30 句，台語有 19 句寫「囥佇」。';
    expect(data.meta.notice).toContain(said);
    expect(text).toContain(said);
    const next = await search('放在', { scope: 'mandarin', offset: 10 });
    expect(next.data.meta.notice).not.toContain('囥佇');
    expect((await search('房子', { scope: 'mandarin' })).data.meta.notice).not.toContain('辭典例句');
    expect((await search('放在', { scope: 'headword' })).data.meta.notice).not.toContain('囥佇');
  });

  test.each(['這種', '整天', '他們的', '有錢', '弟弟', '給'])(
    '照例句補進來的「%s」，命中處是例句的華語翻譯',
    async (query) => {
      const { data } = await search(query, { scope: 'mandarin' });
      expect(data.results[0].matched_in).toBe('mandarin');
      expect(data.results[0].snippet).toContain(query);
    },
  );

  test('只有釋義這樣寫、例句幾乎都用它的排第一，命中處列得出查的詞', async () => {
    const { data } = await search('努力', { scope: 'mandarin' });
    expect(data.results[0]).toMatchObject({ han: '拍拚', matched_in: 'mandarin' });
    expect(data.results[0].snippet).toContain('努力');
  });

  test.each([
    ['超車'], // 不是「超」加「車」
    ['好壞'], // 不是「好」加「壞」
    ['人死了'], // 剩一個字的，只認「很」「非常」這種不會認錯的
    ['差一點'],
    ['很好'], // 對應華語本來就有，不必加找
  ])('「%s」不加找別的說法', async (query) => {
    const { data } = await search(query, { scope: 'mandarin' });
    expect(data.results.length).toBeGreaterThan(0);
    expect(data.meta.notice).not.toContain('另外用');
    expect(data.meta.notice).not.toContain('改用');
  });

  test.each(['喜歡。', '「喜歡？」', ' 喜歡！'])('句子頭尾的標點不影響：%s', async (query) => {
    const bare = await call('taigi_search', { query: '喜歡', scope: 'mandarin' });
    const { data } = await call('taigi_search', { query, scope: 'mandarin' });
    expect(data.results).toEqual(bare.data.results);
    expect(data.results.length).toBeGreaterThan(0);
  });

  test('整句查不到時拆成詞來找，說明拆成哪幾個', async () => {
    const { data } = await search('廁所在哪裡', { scope: 'mandarin' });
    expect(data.meta.notice).toContain('改用「廁所」、「在」、「哪裡」找');
    const found = data.results.map((r: Result) => r.han);
    expect(found).toContain('便所');
    expect(found).toContain('佗位');
    // 每一段輪流列，前三筆就看得到三段各怎麼說
    expect(found.slice(0, 3)).toEqual(['便所', '佗位', '咧']);
  });

  test.each([
    ['水太燙', ['水', '傷', '燙']],
    ['這個太貴了', ['這个', '傷', '貴']],
    ['他最高', ['伊', '上', '懸']],
  ])('全是單字的短句也拆開來找：%s', async (query, expected) => {
    const { data } = await search(query, { scope: 'mandarin', limit: 20 });
    const found = data.results.map((r: Result) => r.han.replace(/【.】/, ''));
    expect(found).toEqual(expect.arrayContaining(expected));
    expect(data.meta.notice).toContain('改用');
  });

  test('一整句長的也拆開來找', async () => {
    const { data } = await search('明天早上八點要去學校，記得帶便當', { scope: 'mandarin' });
    const found = data.results.map((r: Result) => r.han);
    for (const han of ['明仔早起', '會記得', '便當', '紮']) expect(found).toContain(han);
  });

  test('整句裡的程度副詞也找', async () => {
    const top = async (query: string) =>
      (await search(query, { scope: 'mandarin' })).data.results.map((r: Result) => r.han);
    expect(await top('這件衣服太貴了，我買不起。')).toContain('傷');
    expect(await top('他最喜歡吃魚')).toContain('上');
  });

  test.each(['guá m̄ tsai', 'Tse m̄ sī siánn-mih tuā tāi-tsì.', 'hello world how are you'])(
    '一串拼音或英文不拆成字母，改提醒用查詞：%s',
    async (query) => {
      const { data } = await search(query, { scope: 'mandarin' });
      expect(data.results).toEqual([]);
      expect(data.meta.notice).toContain('已知拼音時請用 taigi_lookup');
      expect(data.meta.notice).not.toContain('改用「');
      expect(data.meta.notice).not.toContain('用字最像');
    },
  );

  describe('沒有單一詞條可以對應的，附上辭典裡最像的例句', () => {
    const LEAD = '用字最像的有這幾句，意思不一定相同';
    /** 從提示裡讀出每一句：台語、拼音、華語、詞條編號 */
    const quoted = (notice: string) =>
      [...notice.matchAll(/\d\. (.+?)\u3000(.+?)（(.+?)）\u3000出自詞條「.+?」\S+\/su\/(\d+)\/ 。/gu)].map(
        ([, han, tl, mandarin, id]) => ({ han, tl, mandarin, id: Number(id) }),
      );

    test.each([
      ['我不知道', '阮毋知啦！'],
      ['聽不懂', '我聽攏無！'],
      ['再說一次', '你閣講一遍。'],
      ['太貴了', '我嫌傷貴'],
      ['好喝', '好啉'],
    ])('「%s」→「%s」，結構化資料與文字版都有', async (query, expected) => {
      const { data, text } = await search(query, { scope: 'mandarin' });
      expect(data.meta.notice).toContain(LEAD);
      expect(data.meta.notice).toContain(expected);
      expect(text).toContain(expected);
      expect(quoted(data.meta.notice)).toHaveLength(3);
    });

    test('台語、拼音、華語逐字照錄，連到那一句所在的詞條；長句列五句', async () => {
      const whole = '他說他明天早上要去買菜，叫我不要等他。';
      for (const query of ['我很累', '幾點了', '不要吵', '下雨了', whole]) {
        const { data } = await search(query, { scope: 'mandarin' });
        const sentences = quoted(data.meta.notice);
        expect(sentences, query).toHaveLength(query === whole ? 5 : 3);
        expect(new Set(sentences.map(({ han }) => han)).size, query).toBe(sentences.length);
        for (const { id, ...sentence } of sentences) {
          const { data: entry } = await call('taigi_lookup', { query: String(id) });
          const examples = entry.results[0].senses.flatMap((s: { examples: unknown[] }) => s.examples);
          expect(examples, `${query} ${sentence.han}`).toContainEqual(sentence);
        }
      }
    });

    test('查的就是一個詞時不附；翻頁、只查詞目時也不附', async () => {
      for (const query of ['知道', '很快', '不好意思', '毋通', '你']) {
        const { data } = await search(query, { scope: 'mandarin' });
        expect(data.meta.notice, query).not.toContain(LEAD);
      }
      expect((await search('好喝', { scope: 'mandarin', offset: 10 })).data.meta.notice).not.toContain(LEAD);
      expect((await search('好喝', { scope: 'headword' })).data.meta.notice).not.toContain(LEAD);
    });

    test('查不到詞條時，可能是借音字的提醒排在例句前面', async () => {
      const { data } = await search('幼咪咪', { scope: 'mandarin' });
      expect(data.results).toEqual([]);
      const { notice } = data.meta;
      expect(notice).toContain('taigi_sound_match');
      expect(notice.indexOf('taigi_sound_match')).toBeLessThan(notice.indexOf(LEAD));
      // 例句的華語翻譯裡沒有一樣的字的，就不附
      expect((await search('哇災影', { scope: 'mandarin' })).data.meta.notice).not.toContain(LEAD);
    });
  });

  test('只有釋義、例句裡提到這個詞：說明結果不一定是它的台語說法', async () => {
    const said = '對應華語沒有「有些」這個詞。下面是釋義、例句裡提到它的，不一定是這個意思';
    const { data, text } = await search('有些', { scope: 'mandarin', include_extended: false });
    expect(data.meta.notice).toContain(said);
    expect(text).toContain(said);
    // 擴充詞庫有整個詞相同的：排在這些前面，兩種都說清楚
    const both = (await search('有些', { scope: 'mandarin' })).data;
    expect(both.results[0]).toMatchObject({ han: '有寡', is_moe: false });
    expect(both.meta.notice).toContain('擴充詞庫有，提前列出 2 筆（不是教育部用字，引用時請說明）');
    expect(both.meta.notice).toContain('其他的是釋義、例句裡提到它的，不一定是這個意思');
    for (const query of ['知道', '很快', '歡喜', '一個人']) {
      expect((await search(query, { scope: 'mandarin' })).data.meta.notice, query).not.toContain('提到它的');
    }
  });

  test('單字可以搜尋', async () => {
    const { data } = await search('你', { scope: 'mandarin' });
    expect(data.results[0]).toMatchObject({ han: '你', snippet: '你' });
  });
});

describe('詞目', () => {
  test('包含即算，也含異用字；完全相同的在最前面', async () => {
    const { data } = await search('歹勢', { scope: 'headword' });
    expect(data.results[0].han).toBe('歹勢');
    for (const r of data.results) expect(r).toMatchObject({ matched_in: 'headword' });
    const variant = await search('企台', { scope: 'headword' });
    expect(variant.data.results[0]).toMatchObject({ han: '徛台', snippet: '企台' });
  });

  test('單字可以搜尋，總數正確', async () => {
    const { data } = await search('食', { scope: 'headword', limit: 50 });
    expect(data.results[0].han).toBe('食');
    expect(data.total).toBeGreaterThan(50);
    expect(data.meta.truncated).toBe(true);
  });
});

test.each([
  ['definition', '小孩'],
  ['example', '囡仔'],
])('範圍 %s', async (scope, query) => {
  const { data } = await search(query, { scope, limit: 50 });
  expect(data.results.length).toBeGreaterThan(0);
  for (const r of data.results) {
    expect(r.matched_in).toBe(scope);
    expect(r.snippet).toContain(query);
  }
});

describe('範圍 all 的排序', () => {
  test('對應華語相同 → 詞目相同 → 詞目或對應華語包含 → 釋義 → 例句', async () => {
    const { data } = await search('歡喜', { limit: 50 });
    const more = await search('歡喜', { limit: 50, offset: 50 });
    const results: Result[] = [...data.results, ...more.data.results];
    const tiers = results.map((r) => {
      if (r.matched_in === 'mandarin' && r.snippet === '歡喜') return 1;
      if (r.matched_in === 'headword' && r.snippet === '歡喜') return 2;
      if (r.matched_in === 'headword' || r.mandarin.includes(r.snippet)) return 3;
      return r.matched_in === 'definition' ? 4 : 5;
    });
    expect(new Set(tiers).size).toBeGreaterThanOrEqual(4);
    expect(isSorted(tiers)).toBe(true);
  });

  test('同一層內主詞目優先', async () => {
    const { data } = await search('地名', { scope: 'definition', limit: 50 });
    expect(isSorted(data.results.map((r: Result) => TYPES.indexOf(r.type)))).toBe(true);
  });

  test('一個詞條只出現一次', async () => {
    const { data } = await search('不要', { limit: 50 });
    const ids = data.results.map((r: Result) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('翻頁與結尾', () => {
  test('offset 接續前一頁', async () => {
    const first = await search('臺灣', { limit: 5 });
    const second = await search('臺灣', { limit: 5, offset: 5 });
    const both = await search('臺灣', { limit: 10 });
    expect([...first.data.results, ...second.data.results]).toEqual(both.data.results);
    expect(first.text).toContain('把 offset 設為 5');
  });

  test('超過最後一筆', async () => {
    const many = await search('的時候', { scope: 'mandarin', offset: 300 });
    expect(many.data.meta.truncated).toBe(false);
    expect(many.text).toContain('offset 300 之後沒有結果');
    expect(many.text).not.toContain('找不到');
    const { isError, data } = await search('歹勢', { offset: 1000 });
    expect(isError).toBe(false);
    expect(data.results).toEqual([]);
    expect(data.total).toBeGreaterThan(0);
    expect(data.meta.truncated).toBe(false);
  });

  test('查無結果不是錯誤', async () => {
    const { isError, data } = await search('薛丁格');
    expect(isError).toBe(false);
    expect(data).toMatchObject({ results: [], total: 0 });
  });
});

test('只有一個字、沒有指定範圍，照樣找對應華語與詞目', async () => {
  for (const [query, first] of [
    ['餓', '枵'],
    ['毋', '毋'],
    ['给', '予'],
  ] as const) {
    const { isError, data } = await search(query);
    expect(isError).toBe(false);
    expect(data.results[0].han).toBe(first);
  }
});

describe('輸入不合法', () => {
  test.each<[string, Record<string, unknown>, string]>([
    ['單字搜尋釋義', { query: '食', scope: 'definition' }, '至少要連續兩個字'],
    ['單字搜尋例句', { query: '食', scope: 'example' }, '至少要連續兩個字'],
    ['範圍不對', { query: '歹勢', scope: 'mandrin' }, 'scope 只能是'],
    ['limit 超出範圍', { query: '歹勢', limit: 0 }, 'limit 必須是 1 到 50 的整數'],
    ['offset 是負數', { query: '歹勢', offset: -1 }, 'offset 必須是'],
    ['太長', { query: '長'.repeat(51) }, '上限 50 個字元'],
    ['多餘的參數', { query: '不要', sort: 'freq' }, '不支援的參數：sort'],
  ])('%s', async (_name, args, message) => {
    const { isError, text } = await call('taigi_search', args);
    expect(isError).toBe(true);
    expect(text).toContain(message);
  });

  test('特殊字元只當成一般文字', async () => {
    for (const query of ['%%', '歹%', "'; DROP TABLE entry; --", '"歹勢"', '__']) {
      const { isError, text } = await search(query, { scope: 'headword' });
      expect(isError, text).toBe(false);
    }
  });
});

// 整份資料要重建一次，單獨跑約 20 秒，機器忙的時候更久
test.skipIf(onWorker)(
  '建置時關閉對應華語：華語範圍改搜釋義與例句翻譯',
  async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'taigi-'));
    const report = build({ outDir, includeMandarinGloss: false, includeExtended: false });
    expect(report.mandarin_gloss).toBeNull();
    expect(report.tables.mandarin_gloss).toBe(0);
    const without = await connectTo(openSqliteStore(join(outDir, 'taigi.sqlite')));
    const { data } = await without.call('taigi_search', { query: '懷孕', scope: 'mandarin' });
    const found = data.results.find((r: Result) => r.han === '懷胎');
    expect(found).toMatchObject({ matched_in: 'definition', mandarin: [] });
    expect(data.meta.mandarin_source).toBeNull();
    // 「詞彙比較」在官方檔裡，不受影響
    const surveyed = await without.call('taigi_search', { query: '不好意思', scope: 'mandarin' });
    expect(surveyed.data.results[0]).toMatchObject({ han: '歹勢', matched_in: 'mandarin', mandarin: [] });
    await without.close();
  },
  120_000,
);
