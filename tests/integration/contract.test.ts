/** 契約測試：每個工具的回傳都符合公布的輸出結構、都有出處與 meta，且不洩漏內部資訊。 */
import { readFileSync } from 'node:fs';
import { fromJsonSchema, type JsonSchemaType } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, inject, test, vi } from 'vitest';
import { LYRICS_NOTICE, NOTICE } from '../../src/mcp/schemas.ts';
import { SqlDictStore } from '../../src/store/sql-store.ts';
import { connect, connectTo, onWorker } from '../support/client.ts';
import { CountingRunner } from '../support/counting.ts';

const database = inject('database');
const { client, call, close } = await connect();
afterAll(close);
const { tools } = await client.listTools();
const firstPublic: Record<string, unknown> = JSON.parse(
  readFileSync('tests/golden/output_schemas_2026-12-30.json', 'utf8'),
);

/** 教育部以外的來源 */
const WORDS = '其他辭典收的詞';
const EXTENDED = {
  '公視台語台「台語新詞辭庫」（Kemdict 整理）': {
    license: 'CC BY 4.0',
    url: 'https://taigiwords.taigitv.org.tw/zh_tw/dic',
    type: WORDS,
  },
  '台灣地名台語讀音（Supaplextw 整理自 Wikidata）': {
    license: 'CC0 1.0',
    url: 'https://github.com/moztw/cc0-sentences',
    type: '地名',
  },
  'iTaigi 華台對照典（ChhoeTaigi 整理）': { license: 'CC0 1.0', url: 'https://itaigi.tw/', type: WORDS },
  '台華線頂對照典（鄭良偉、楊允言，ChhoeTaigi 整理）': {
    license: 'CC BY-SA 4.0',
    url: 'http://ip194097.ntcu.edu.tw/ungian/soannteng/chil/Taihoa.asp',
    type: WORDS,
  },
};

/** 涵蓋每個工具的各種結果：有結果、多筆、經由異用字或俗寫、擴充詞庫、查無結果、截斷 */
const CALLS: [string, Record<string, unknown>][] = [
  ['taigi_lookup', { query: '毋通' }],
  ['taigi_lookup', { query: '九', limit: 20 }],
  ['taigi_lookup', { query: 'ke', limit: 20 }],
  ['taigi_lookup', { query: '企台', detail: 'brief' }],
  ['taigi_lookup', { query: '台灣' }],
  ['taigi_lookup', { query: 'm thang tsia' }],
  ['taigi_lookup', { query: '99999999' }],
  ['taigi_lookup', { query: '母湯' }],
  ['taigi_lookup', { query: '凊采' }],
  ['taigi_lookup', { query: '貓𡳞' }],
  ['taigi_lookup', { query: '人工智慧' }],
  ['taigi_lookup', { query: '九份' }],
  ['taigi_search', { query: '不好意思', scope: 'mandarin' }],
  ['taigi_search', { query: '臺灣', limit: 50 }],
  ['taigi_search', { query: '量子電腦' }],
  ['taigi_search', { query: '吝嗇', scope: 'mandarin', limit: 50 }],
  ['taigi_search', { query: '後來', limit: 50, offset: 20 }],
  ['taigi_search', { query: '英國', limit: 50 }],
  ['taigi_search', { query: '九份', limit: 50 }],
  ['taigi_sound_match', { query: '母湯' }],
  ['taigi_sound_match', { query: '金拍謝', limit: 20 }],
  ['taigi_sound_match', { query: '哇謀災', limit: 20 }],
  ['taigi_sound_match', { query: 'káu', limit: 20 }],
  ['taigi_sound_match', { query: 'phainn se', hint: '不好意思' }],
  ['taigi_sound_match', { query: '㐂㐂' }],
  ['taigi_sound_match', { query: 'pong phai', hint: '滂湃' }],
  ['taigi_check_text', { text: '這樣真的母湯喔\n金拍謝，凍蒜' }],
  ['taigi_check_text', { text: '郎攏佇遐講三小，昨天阮去看瞅瞅，吃飯', mode: 'taigi' }],
  ['taigi_check_text', { text: '今天天氣很好' }],
  ['taigi_check_text', { text: '母湯', custom_terms: [{ from: '母湯', to: '乎乎' }] }],
  ['taigi_convert', { text: 'Guá m̄-thang khì', to: 'poj' }],
  ['taigi_convert', { text: '我毋通食㐂 guá', to: 'poj', annotate_han: true }],
  ['taigi_convert', { text: '人未食', to: 'tl', annotate_han: true }],
];

/** 給 AI 的下一步，會走到的各種情形。第三欄是一定要出現的一句 */
const GUIDED: [string, Record<string, unknown>, string][] = [
  [
    'taigi_search',
    { query: '度估' },
    '「度估」如果是照聲音寫的借音字（如「母湯」），請用 taigi_sound_match 查',
  ],
  ['taigi_search', { query: '度估', scope: 'mandarin' }, '盹龜（編號 5296）'],
  ['taigi_search', { query: '度估', scope: 'mandarin' }, '可以換一個較短或較常見的說法再搜尋'],
  ['taigi_search', { query: 'abcxyz' }, '已知拼音時請用 taigi_lookup'],
  ['taigi_search', { query: '臺灣', limit: 5 }, '把 offset 設為 5 可看下一頁'],
  [
    'taigi_lookup',
    { query: '度估' },
    '挑意思與句子相符的；都不合就用 taigi_sound_match 查，並在 hint 填意思',
  ],
  ['taigi_lookup', { query: '拔辣' }, '如果是照聲音寫的借音字（如「母湯」），請用 taigi_sound_match 查'],
  ['taigi_lookup', { query: 'tshin-tshaih' }, '查不到這個拼音'],
  ['taigi_lookup', { query: 'm thang tsia' }, '可能是好幾個詞連在一起。依序拆開'],
  ['taigi_lookup', { query: '無代誌' }, '但教育部辭典的例句就這樣寫'],
  ['taigi_lookup', { query: '毋免客氣' }, '拆開來每個詞教育部辭典都有收'],
  ['taigi_lookup', { query: '毋要緊' }, '教育部辭典收的是「無要緊」「袂要緊」，沒有「毋要緊」'],
  ['taigi_sound_match', { query: '毋要緊' }, '教育部辭典收的是「無要緊」「袂要緊」，沒有「毋要緊」'],
  ['taigi_lookup', { query: '好食' }, '「好食」沒有釋義，辭典把它列為「歹食」的反義詞'],
  ['taigi_lookup', { query: 'ke', limit: 2 }, '可以把 limit 調大'],
  ['taigi_lookup', { query: 'ke', limit: 2 }, '請依釋義確認是哪一個詞'],
  ['taigi_sound_match', { query: '度估' }, '第一個不一定是對的詞'],
  ['taigi_sound_match', { query: '無代誌' }, '但教育部辭典的例句就這樣寫'],
  ['taigi_sound_match', { query: '俗拉' }, '填 hint 再查一次'],
  ['taigi_sound_match', { query: '哇謀災' }, '也可能是多個詞相連'],
  ['taigi_sound_match', { query: '㐂湯' }, '可以改用拼音再查一次'],
  ['taigi_check_text', { text: '他上課一直度估' }, '沒列出來不代表沒有'],
  ['taigi_check_text', { text: '他上課一直度估' }, '只換借音字，原本是華語的字詞不要翻成台語'],
  [
    'taigi_check_text',
    { text: '這碗麵金價好吃' },
    '另有 1 處信心較低，沒有列出。把 min_confidence 設為 low 可以看到',
  ],
  ['taigi_check_text', { text: '母湯，拍謝', max_findings: 1 }, '把 offset 設為 1 可以接著看'],
  ['taigi_check_text', { text: '母湯' }, '哪些拿不準沒改，都要告訴使用者'],
  ['taigi_check_text', { text: '母湯' }, '不要拿這幾個字的台語讀音去比'],
  [
    'taigi_check_text',
    { text: '這領衫金價媠', mode: 'taigi' },
    '「金價」在華語或辭典裡也有，但整段既然是台語',
  ],
  ['taigi_check_text', { text: '伊講度估', mode: 'taigi' }, 'taigi 模式也會漏'],
  ['taigi_check_text', { text: '阮佇遮等你', mode: 'taigi' }, LYRICS_NOTICE],
  ['taigi_convert', { text: '我 guá', to: 'poj' }, '請把 annotate_han 設為 true'],
  ['taigi_convert', { text: '阮佇遮等你', to: 'tl', annotate_han: true }, LYRICS_NOTICE],
];

/** 只在文字版的句子，另外由哪個欄位或說明帶到 */
const COVERED = [
  /^漢字標音（/, // words 的 alternatives
  /^各詞的詞條：/, // words 的 homographs
  /^「對應華語」不在官方現行檔內/, // meta.mandarin_source
  /^教育部辭典沒有收/, // is_moe
  /^【.+】$/, // confidence 與 also_mandarin
];

describe('給 AI 的下一步：文字版與結構化資料都看得到', () => {
  // 有些 AI 工具只把結構化資料交給 AI，有些只給文字（docs/12-optimization.md 第 7 節）
  test.each(GUIDED)('%s %j：%s', async (name, args, sentence) => {
    const { data, text } = await call(name, args);
    expect(text).toContain(sentence);
    expect(data.meta.notice).toContain(sentence);
  });

  test.each([...CALLS, ...GUIDED.map(([name, args]) => [name, args] as const)])(
    '%s %j：文字版的每一句建議，meta.notice 都有',
    async (name, args) => {
      const { data, text } = await call(name, args);
      const advice = text
        .split('\n\n')
        // 結尾的授權聲明，以及帶著出處的詞條與檢查結果，不是建議
        .filter((part) => !part.includes(NOTICE) && !part.includes('出處：') && !part.includes('　前後文：'))
        .filter((part) => /請|taigi_\w+|可以|設為|不要/.test(part) && !COVERED.some((c) => c.test(part)));
      for (const part of advice) expect(data.meta.notice).toContain(part);
    },
  );

  test('整段是台語的提醒：scan 模式、華語詞都不說', async () => {
    for (const args of [
      { text: '這領衫金價媠', min_confidence: 'low' },
      { text: '伊昨天有來', mode: 'taigi' },
    ]) {
      const { data } = await call('taigi_check_text', args);
      expect(data.findings.length).toBeGreaterThan(0);
      expect(data.meta.notice).not.toContain('在華語或辭典裡也有');
    }
  });

  test('有查到、沒有更多的時候不囉唆', async () => {
    for (const [name, args] of [
      ['taigi_lookup', { query: '毋通' }],
      ['taigi_search', { query: '吝嗇', scope: 'mandarin', limit: 50 }],
      ['taigi_sound_match', { query: '母湯' }],
      ['taigi_convert', { text: 'Guá m̄-thang khì', to: 'poj' }],
    ] as const) {
      expect((await call(name, args)).data.meta.notice).not.toMatch(/taigi_|借音字/);
    }
  });
});

test('台語歌詞的警語：使用說明、檢查與標音的說明和輸出都有', async () => {
  expect(LYRICS_NOTICE).toBe('歌詞表記方式雜亂，須以實際發音為準，本回答僅供參考');
  expect(client.getInstructions()).toContain(LYRICS_NOTICE);
  for (const name of ['taigi_check_text', 'taigi_convert']) {
    expect(tools.find((t) => t.name === name)?.description, name).toContain(LYRICS_NOTICE);
  }
  const outputs = [
    await call('taigi_check_text', { text: '阮佇遮等你', mode: 'taigi' }),
    await call('taigi_check_text', { text: '阮佇遮等你' }),
    await call('taigi_convert', { text: '阮佇遮等你', to: 'tl', annotate_han: true }),
  ];
  for (const { text, data } of outputs) {
    expect(text).toContain(LYRICS_NOTICE);
    // 有些 AI 工具只看結構化資料
    expect(data.meta.notice).toContain(LYRICS_NOTICE);
  }
});

describe('AI 工具會留著連線當時的輸出結構，部署新版之後拿它檢查新的回傳', () => {
  test('公布的結構不禁止多的欄位，以後加欄位不會讓舊的連線出錯', () => {
    for (const { name, outputSchema } of tools) {
      expect(JSON.stringify(outputSchema), name).not.toContain('"additionalProperties":false');
    }
  });

  // 第一個公開版（2026-12-30）的結構禁止多的欄位；確定沒有人還連著那一版之後，這一條才可以刪
  test.each([
    ...CALLS,
    ['taigi_search', { query: '很聰明', scope: 'mandarin' }],
    ['taigi_search', { query: '廁所在哪裡', scope: 'mandarin' }],
    ['taigi_lookup', { query: '廁所' }],
    ['taigi_lookup', { query: '蟑螂' }],
    ['taigi_lookup', { query: '嘎逼' }],
    ['taigi_sound_match', { query: 'za bo' }],
    ['taigi_check_text', { text: '在那邊講一些有的沒的，風台' }],
  ] satisfies [string, Record<string, unknown>][])('%s %j 符合第一個公開版的結構', async (name, args) => {
    const { data } = await call(name, args);
    const schema = fromJsonSchema(firstPublic[name] as JsonSchemaType);
    expect(await schema['~standard'].validate(data)).not.toHaveProperty('issues');
  });
});

test('公布五個工具，都標示為唯讀並有中文標題', () => {
  expect(tools.map((t) => t.name).sort()).toEqual([
    'taigi_check_text',
    'taigi_convert',
    'taigi_lookup',
    'taigi_search',
    'taigi_sound_match',
  ]);
  for (const t of tools) {
    expect(t.title).toMatch(/\p{Script=Han}/u);
    expect(t.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  }
});

test('伺服器的使用說明只提到已經提供的工具', () => {
  const mentioned = new Set(client.getInstructions()?.match(/taigi_\w+/g));
  expect(mentioned).toEqual(new Set(tools.map((t) => t.name)));
  for (const t of tools) {
    for (const name of t.description?.match(/taigi_\w+/g) ?? []) expect(mentioned).toContain(name);
  }
});

describe.each(CALLS)('%s %j', (name, args) => {
  test('符合輸出結構，有 meta 與出處', async () => {
    const { isError, data, text } = await call(name, args);
    expect(isError).toBe(false);
    const schema = tools.find((t) => t.name === name)?.outputSchema;
    const checked = await fromJsonSchema(schema as JsonSchemaType)['~standard'].validate(data);
    expect(checked.issues).toBeUndefined();

    expect(data.meta.data_version).toBe('moe@2027-01-01');
    // 前面可以有這次回傳要注意的事，著作權聲明一定要在
    expect(data.meta.notice.endsWith(NOTICE)).toBe(true);
    expect(typeof data.meta.truncated).toBe('boolean');
    expect(text).toContain(NOTICE);
    // biome-ignore lint/suspicious/noExplicitAny: 各工具的欄位不同
    const segments = (data.segmentation ?? []).flatMap((s: any) => s.candidates);
    const { results = [], suggestions = [], candidates = [], findings = [] } = data;
    // biome-ignore lint/suspicious/noExplicitAny: 各工具的欄位不同
    const proposed = findings.flatMap((f: any) => f.suggestions.flatMap((s: any) => s.entries));
    for (const entry of [...results, ...suggestions, ...candidates, ...segments, ...proposed]) {
      const { name: source, license, url } = entry.source;
      if (entry.is_moe && entry.id === null) {
        // 教育部學科術語的對譯：教育部的寫法，但不是辭典詞目
        expect(entry.source).toEqual({
          name: '教育部學科術語臺灣台語對譯',
          license: '教育部網站資料開放宣告',
          url: 'https://stti.moe.edu.tw/',
        });
        expect(entry.type).toBe('教育部學科術語對譯，不是辭典詞目');
        expect(text).toContain('學科術語的對譯出自教育部，但不是辭典的詞目');
      } else if (entry.is_moe) {
        expect(entry.source).toEqual({
          name: '教育部《臺灣台語常用詞辭典》',
          license: 'CC BY-ND 3.0 TW',
          url: `https://sutian.moe.edu.tw/zh-hant/su/${entry.id}/`,
        });
      } else {
        // 後面可能接著說用字怎麼來的
        expect(EXTENDED).toHaveProperty([source], { license, url, type: entry.type.split('，')[0] });
        expect(entry.id).toBeNull();
        expect(text).toContain('其他辭典的內容請依各筆標示的授權使用');
      }
      expect(entry.han).not.toContain('【');
      expect(text).toContain(`出處：${source}（${license}）${url}`);
      if (name === 'taigi_check_text') continue;
      for (const r of entry.readings) {
        expect(['', '文', '白', '俗']).toContain(r.register);
        const label = { 文: '〔文讀〕', 白: '〔白讀〕', 俗: '〔俗讀〕' }[r.register as string] ?? '';
        expect(text).toContain(`${r.tl}${r.note ? `（${r.note}）` : ''}${label}`);
      }
      if (entry.mandarin.length > 0) {
        expect(text).toContain(`對應華語：${entry.mandarin.join('、')}`);
        // 學科術語（沒有詞目編號）的對應華語出自它自己的來源
        if (entry.is_moe && entry.id !== null) expect(text).toContain(data.meta.mandarin_source.url);
      }
      for (const s of entry.senses ?? []) {
        expect(text).toContain(s.definition);
        for (const x of s.examples) expect(text).toContain(x.han);
      }
    }
  });
});

test('工具清單固定不變：不宣告會通知，硬要訂閱的連線也立刻結束', async () => {
  expect(client.getServerCapabilities()?.tools).toEqual({ listChanged: false });
  // 開著等通知的連線，每一條會佔住三到五分鐘
  const subscription = await client.listen({ toolsListChanged: true });
  expect(subscription.honoredFilter).toEqual({});
  expect(await subscription.closed).toBe('graceful');
});

test.skipIf(onWorker)('每次呼叫的讀取列數在預算內（docs/06-architecture.md 第 6 節）', async () => {
  const runner = new CountingRunner(database);
  const counted = await connectTo(new SqlDictStore(runner));
  await counted.call('taigi_convert', { text: 'a', to: 'tl' });
  const budget: Record<string, number> = {
    taigi_lookup: 200,
    taigi_search: 3_000,
    taigi_sound_match: 200,
    taigi_check_text: 400,
  };
  const heavy: typeof CALLS = ['kau', 'ke', 'thau', 'tsiu', 'si', 'ka', 'káu', '食', '相', '一'].flatMap(
    (query) => [
      ['taigi_lookup', { query, limit: 20 }],
      ['taigi_search', { query, scope: 'headword', limit: 50 }],
      ['taigi_search', { query, limit: 50 }],
    ],
  );
  // 問句、附上的拼音、漢羅、一次好幾個詞、連著寫的拼音：拆開來查好幾次，也要在預算內
  const shapes: typeof CALLS = [
    ['taigi_lookup', { query: '「毋通（m̄-thang）」怎麼唸', limit: 20 }],
    ['taigi_lookup', { query: '我 beh 去 tshī-tiûnn 買菜', limit: 20 }],
    ['taigi_lookup', { query: 'guábehkhìtshītiûnn', limit: 20 }],
    ['taigi_lookup', { query: '這個要怎麼說才好', limit: 20 }],
    ['taigi_lookup', { query: '當初阿爸好心共無地去的阿叔收留，予伊暫時蹛佇阮兜', limit: 20 }],
    ['taigi_search', { query: '「我們家的人都很喜歡吃飯」台語怎麼說', limit: 50 }],
    ['taigi_sound_match', { query: '母湯、拍謝、歐北講、揪甘心、凍未條', limit: 20 }],
    ['taigi_sound_match', { query: 'guá beh khì tshī-tiûnn bé tshài tsú pn̄g', limit: 20 }],
  ];
  for (const [name, args] of [...CALLS, ...heavy, ...shapes]) {
    runner.reset();
    await counted.call(name, args);
    expect(runner.rows, JSON.stringify([name, args])).toBeLessThanOrEqual(budget[name] ?? 0);
    expect(runner.roundTrips, JSON.stringify([name, args])).toBeLessThanOrEqual(15);
  }
  await counted.close();
});

test.skipIf(onWorker)('內部錯誤不洩漏細節，紀錄裡也沒有查詢內容', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const broken = await connectTo(
    new SqlDictStore({
      batch: async () => {
        throw new Error('SQLITE_ERROR: no such table: secret_table');
      },
    }),
  );
  const { isError, text } = await broken.call('taigi_lookup', { query: '毋通' });
  expect(isError).toBe(true);
  expect(text).toBe('伺服器發生內部錯誤，請稍後再試。');
  expect(log.mock.calls.flat().join('\n')).not.toMatch(/毋通|secret_table/);
  await broken.close();
  log.mockRestore();
});
