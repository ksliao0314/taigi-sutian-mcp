import { afterAll, describe, expect, test } from 'vitest';
import { connect } from '../support/client.ts';

const { call, close } = await connect();
afterAll(close);
const check = (args: Record<string, unknown>) => call('taigi_check_text', args);
// biome-ignore lint/suspicious/noExplicitAny: 測試直接取用輸出欄位
type Any = any;
const brief = (data: Any) =>
  data.findings.map(
    (f: Any) => `${f.found}→${f.suggestions.map((s: Any) => s.han).join('/')} ${f.confidence}`,
  );

const SRT = `1
00:00:01,000 --> 00:00:03,000
這樣真的母湯喔

2
00:00:04,000 --> 00:00:05,000
金拍謝，凍蒜
<i>母湯</i>啦
`;

test('說是字幕檔、卻沒有時間碼（只送了文字行）時，照純文字檢查，不會說沒有找到', async () => {
  const lines = '這樣真的母湯喔\n金拍謝，凍蒜';
  for (const format of ['srt', 'vtt']) {
    const { data } = await check({ text: lines, format });
    expect(brief(data), format).toEqual(brief((await check({ text: lines, format: 'plain' })).data));
    expect(data.findings.length).toBeGreaterThanOrEqual(2);
  }
});

test('詞的中間夾著看不見的字元，照樣認得，位置也對', async () => {
  const { data } = await check({ text: '這樣母\u200b湯喔' });
  expect(brief(data)).toEqual(['母湯→毋通 high']);
  expect(data.findings[0].occurrences[0]).toMatchObject({ line: 1, column: 3 });
});

describe('輸入', () => {
  test.each([
    ['沒有 text', {}, '缺少 text'],
    ['只有空白', { text: ' \n ' }, '缺少 text'],
    ['超過 300,000 字元', { text: '字'.repeat(300_001) }, '上限 300,000 個字元。請分段送'],
    ['mode 不合法', { text: '母湯', mode: 'fast' }, 'scan、taigi'],
    ['format 不合法', { text: '母湯', format: 'ass' }, 'auto、plain、srt、vtt'],
    ['min_confidence 不合法', { text: '母湯', min_confidence: 'all' }, 'high、medium、low'],
    ['max_findings 超出範圍', { text: '母湯', max_findings: 501 }, '1 到 500'],
    ['用字表格式不對', { text: '母湯', custom_terms: ['母湯'] }, 'custom_terms'],
    ['用字表有空字串', { text: '母湯', custom_terms: [{ from: '', to: '毋通' }] }, '1 到 20 個字元'],
    [
      '用字表超過 200 筆',
      { text: '母湯', custom_terms: Array(201).fill({ from: '甲', to: '乙' }) },
      '最多 200 筆',
    ],
  ])('%s：用中文回報錯誤', async (_, args, message) => {
    const { isError, text } = await check(args);
    expect(isError).toBe(true);
    expect(text).toContain(message);
  });

  test('300,000 個字元可以送', async () => {
    const { isError, data } = await check({ text: `母湯${'字'.repeat(299_998)}` });
    expect(isError).toBe(false);
    expect(data.stats).toEqual({
      cues: 0,
      lines: 1,
      chars: 300_000,
      findings: 1,
      occurrences: 1,
      below_minimum: 0,
    });
  });
});

describe('字幕檔', () => {
  test('合併相同的寫法，列出位置與統計', async () => {
    const { data } = await check({ text: SRT });
    expect(data).toMatchObject({
      format: 'srt',
      mode: 'scan',
      stats: { cues: 2, lines: 3, chars: 16, findings: 3, occurrences: 4 },
    });
    expect(brief(data)).toEqual(['母湯→毋通 high', '金拍謝→真歹勢 high', '凍蒜→當選 medium']);
    expect(data.findings[0]).toMatchObject({
      category: 'homophone',
      count: 2,
      occurrences: [
        { cue: 1, line: 1, column: 5, context: '這樣真的母湯喔' },
        { cue: 2, line: 2, column: 4, context: '母湯啦' },
      ],
      occurrences_truncated: false,
    });
  });

  test('多個詞的建議，每個成分都有詞條', async () => {
    const { data, text } = await check({ text: SRT });
    const [suggestion] = data.findings[1].suggestions;
    expect(suggestion).toMatchObject({ han: '真歹勢', tl: 'tsin pháinn-sè' });
    expect(suggestion.entries.map((e: Any) => e.han)).toEqual(['真', '歹勢']);
    expect(suggestion.registers).toHaveLength(2);
    expect(text).toContain('金拍謝 → 真歹勢（tsin pháinn-sè）　1 處：第 2 句');
    expect(text).toContain('母湯 → 毋通（m̄-thang）　2 處：第 1 句、第 2 句第 2 行');
  });

  test('輸出沒有時間碼，也沒有改過的字幕', async () => {
    for (const mode of ['scan', 'taigi']) {
      const { data, text } = await check({ text: SRT, mode });
      for (const out of [JSON.stringify(data), text]) {
        expect(out).not.toMatch(/\d\d:\d\d|-->|<i>/);
        expect(out).not.toMatch(/這樣真的毋通|真歹勢，/);
      }
    }
  });
});

describe('模式與信心', () => {
  test('scan 預設不報 low，可以放寬或收緊', async () => {
    const text = '母湯，凍蒜，三小時';
    expect(brief((await check({ text })).data)).toEqual(['母湯→毋通 high', '凍蒜→當選 medium']);
    expect(brief((await check({ text, min_confidence: 'high' })).data)).toEqual(['母湯→毋通 high']);
    expect(brief((await check({ text, min_confidence: 'low' })).data)).toContain('三小→啥潲 low');
  });

  test('沒列出來的低信心，說得出有幾處', async () => {
    const text = '母湯，三小時，西安怎麼去';
    const hidden = await check({ text });
    expect(hidden.data.stats).toMatchObject({ occurrences: 1, below_minimum: 2 });
    expect(hidden.text).toContain('另有 2 處信心較低');
    const all = await check({ text, min_confidence: 'low' });
    expect(all.data.stats).toMatchObject({ occurrences: 3, below_minimum: 0 });
    expect(all.text).not.toContain('信心較低，沒有列出');
  });

  test('信心高的也附前後文，並請呼叫端讀過整句', async () => {
    const { text } = await check({ text: '這樣真的母湯喔' });
    expect(text).toContain('前後文：這樣真的母湯喔');
    expect(text).toContain('請讀過每一處的整句');
  });

  test('沒找到時，說明下一步怎麼查', async () => {
    const scan = await check({ text: '今天天氣很好' });
    expect(scan.data.findings).toEqual([]);
    expect(scan.text).toContain('taigi 模式');
    const taigi = await check({ text: '毋通', mode: 'taigi' });
    expect(taigi.data.findings).toEqual([]);
    expect(taigi.text).toContain('taigi_sound_match');
    expect(taigi.text).not.toContain('scan 模式');
  });

  test('華語也通行的寫法標出來，分開列', async () => {
    const { data, text } = await check({ text: '母湯，凍蒜' });
    expect(data.findings.map((f: Any) => f.also_mandarin)).toEqual([false, true]);
    expect(text.indexOf('【很可能要改')).toBeLessThan(text.indexOf('【華語也這樣寫'));
  });
});

describe('taigi 模式', () => {
  const taigi = async (text: string) => brief((await check({ text, mode: 'taigi' })).data);

  test('正字不回報任何東西', async () => {
    expect(await taigi('你毋通傷晏轉來。')).toEqual([]);
  });

  test('比對照表長的詞目優先；一樣長的照樣回報，並說明它也是詞目', async () => {
    expect(await taigi('尪仔')).toEqual([]);
    const { data } = await check({ text: '青菜講講咧', mode: 'taigi' });
    expect(brief(data)).toEqual(['青菜→凊彩 low']);
    expect(data.findings[0].note).toContain('本身也是辭典詞目');
  });

  test('詞目不會把俗寫從中間切斷', async () => {
    expect(await taigi('阮阿母湯煮甲真好食')).toEqual(['母湯→毋通 high']);
  });

  test('疊字加「仔」不是俗寫', async () => {
    expect(await taigi('我會當俗俗仔賣予你')).toEqual([]);
    expect(await taigi('伊是俗仔')).toEqual(['俗仔→術仔 low']);
  });

  test('教育部異用字：兩個字以上是中，單字是低', async () => {
    const { data } = await check({ text: '伊佇遐企台，吃飯', mode: 'taigi' });
    expect(brief(data)).toEqual(['企台→徛台 medium', '吃→食 low']);
    expect(data.findings.map((f: Any) => f.category)).toEqual(['han_variant', 'han_variant']);
  });

  test('異用字不跨過後面的詞目：「袂凍霜」是「袂＋凍霜」', async () => {
    expect(await taigi('伊出手真大方，攏袂凍霜。')).toEqual([]);
  });

  test('華語詞反查，信心一律是低；例句也用的詞不算', async () => {
    const { data } = await check({ text: '我昨天去看你的厝', mode: 'taigi' });
    expect(brief(data)).toEqual(['昨天→昨昏 low']);
    expect(data.findings[0]).toMatchObject({ category: 'mandarin_word', also_mandarin: true });
  });

  test.each([
    ['我有事情欲講', '事情→代誌/工課/代 low'],
    ['食飯之前愛洗手', '之前→進前/以前/代先 low'],
    ['那個人真好', '那個→彼个 low'],
    ['今天下晡較閒', '今天→今仔日 low'],
    ['逐家一起來', '一起→做伙/鬥陣/佮 low'],
  ])('很常見的華語詞，台語例句偶爾用過、或後面的字接得成別的詞，仍然要標：%s', async (sentence, expected) => {
    expect(await taigi(sentence)).toEqual([expected]);
  });

  test('前後兩個詞剛好湊成的不算：「知道理」是「知＋道理」', async () => {
    expect(await taigi('伊真知道理')).toEqual([]);
  });

  test('例句裡的名字不猜聲音', async () => {
    expect(await taigi('阿瑄是我的朋友')).toEqual([]);
  });

  test('華語詞的建議照辭典例句實際用的詞條排，和用華語找台語相同', async () => {
    const { data } = await check({ text: '阮兜的房子真大', mode: 'taigi' });
    expect(data.findings).toHaveLength(1);
    expect(data.findings[0]).toMatchObject({ category: 'mandarin_word', confidence: 'low' });
    expect(data.findings[0].suggestions.map((s: Any) => s.han).slice(0, 2)).toEqual(['厝', '房屋']);
  });

  test('以音找字：最多三個候選，單一個字一律是低', async () => {
    const { data } = await check({ text: '瞅瞅，們', mode: 'taigi' });
    for (const f of data.findings) {
      expect(f.category).toBe('sound_guess');
      expect(f.suggestions.length).toBeLessThanOrEqual(3);
    }
    expect(data.findings.map((f: Any) => f.confidence)).toEqual(['medium', 'low']);
  });

  test('文讀、白讀標示出來', async () => {
    const { data, text } = await check({ text: '玉不琢，不成器', mode: 'taigi' });
    const shown = data.findings.flatMap((f: Any) =>
      f.suggestions.flatMap((s: Any) => s.registers.map((r: string) => [s.tl, r])),
    );
    for (const [tl, register] of shown) {
      const label = { 文: '〔文讀〕', 白: '〔白讀〕', 俗: '〔俗讀〕' }[register as string] ?? '';
      expect(text).toContain(`（${tl}${label}）`);
    }
  });

  test('非漢字原樣跳過', async () => {
    expect(await taigi('OK 123 lí hó！')).toEqual([]);
  });
});

describe('呼叫端的用字表', () => {
  test('優先於對照表；to 和 from 相同表示不回報', async () => {
    const custom_terms = [
      { from: '母湯', to: '毋湯' },
      { from: '拍謝', to: '拍謝' },
      { from: '真的', to: '有影' },
    ];
    for (const mode of ['scan', 'taigi']) {
      const { data } = await check({ text: '真的母湯，拍謝', custom_terms, mode });
      expect(brief(data), mode).toEqual(['真的→有影 high', '母湯→毋湯 high']);
      expect(data.findings[0].suggestions[0]).toMatchObject({ tl: 'ū-iánn', entries: [{ han: '有影' }] });
      expect(data.findings[1]).toMatchObject({
        category: 'custom',
        note: '教育部辭典查不到「毋湯」',
        suggestions: [{ tl: null, registers: [], entries: [] }],
      });
    }
  });

  test('同形的詞條不只一個時，讀音用例句最常用的', async () => {
    const custom_terms = [
      { from: '麥', to: '莫' },
      { from: '郎', to: '人' },
    ];
    const { data } = await check({ text: '郎麥去', custom_terms });
    const read = data.findings.map((f: { suggestions: { han: string; tl: string }[] }) =>
      f.suggestions.map(({ han, tl }) => `${han} ${tl}`).join(),
    );
    expect(read.sort()).toEqual(['人 lâng', '莫 mài']);
  });

  test('不留到下一次呼叫', async () => {
    await check({ text: '母湯', custom_terms: [{ from: '母湯', to: '母湯' }] });
    expect(brief((await check({ text: '母湯' })).data)).toEqual(['母湯→毋通 high']);
  });
});

describe('上限', () => {
  test('同一種寫法只列前 20 處，次數照實計', async () => {
    const { data } = await check({ text: '母湯\n'.repeat(25) });
    expect(data.findings[0]).toMatchObject({ count: 25, occurrences_truncated: true });
    expect(data.findings[0].occurrences).toHaveLength(20);
    expect(data.meta.truncated).toBe(false);
  });

  test('max_findings：列出最重要的，註明還有幾種，offset 接著看', async () => {
    const { data, text } = await check({ text: '凍蒜，母湯', max_findings: 1 });
    expect(data.findings.map((f: { found: string }) => f.found)).toEqual(['母湯']);
    expect(data.stats).toMatchObject({ findings: 2, occurrences: 2 });
    expect(data.meta.truncated).toBe(true);
    expect(text).toContain('還有 1 種寫法沒有列出');
    // 只讀結構化輸出的工具也要知道還有
    expect(data.meta.notice).toContain('把 offset 設為 1 可以接著看');

    const rest = await check({ text: '凍蒜，母湯', max_findings: 1, offset: 1 });
    expect(rest.data.findings.map((f: { found: string }) => f.found)).toEqual(['凍蒜']);
    expect(rest.data.meta.truncated).toBe(false);
    expect(rest.data.meta.notice).not.toContain('offset');
    expect(rest.text).toContain('以下是第 2 到 2 種');

    const beyond = await check({ text: '凍蒜，母湯', offset: 9 });
    expect(beyond.data).toMatchObject({ findings: [], meta: { truncated: false } });
    expect(beyond.text).toContain('offset 9 之後沒有寫法了');
  });

  test('一次最多列 40 種；信心低的每種只列 5 處，全部的處數照算', async () => {
    const words = ['昨天', '明天', '眼睛', '耳朵', '鼻子', '嘴巴', '頭髮', '手指', '膝蓋', '肚子'];
    const more = ['椅子', '桌子', '窗戶', '廚房', '客廳', '鑰匙', '襪子', '褲子', '裙子', '帽子'];
    const others = ['蚊子', '蒼蠅', '螞蟻', '蝴蝶', '蜻蜓', '青蛙', '烏龜', '老鼠', '兔子', '猴子'];
    const fruits = ['香蕉', '鳳梨', '葡萄', '西瓜', '芒果', '橘子', '柚子', '木瓜', '草莓', '蘋果'];
    const people = ['丈夫', '妻子', '孩子', '女兒', '兒子', '媳婦', '女婿', '鄰居', '警察', '醫生'];
    const verbs = ['聊天', '吵架', '睡覺', '洗澡', '吃飯', '喝水', '走路', '跌倒', '生氣', '高興'];
    const text = [...words, ...more, ...others, ...fruits, ...people, ...verbs]
      .map((w) => `${w}。`.repeat(7))
      .join('\n');
    const { data } = await check({ text, mode: 'taigi' });
    expect(data.stats.findings).toBeGreaterThan(40);
    expect(data.findings).toHaveLength(40);
    const low = data.findings.filter((f: { confidence: string }) => f.confidence === 'low');
    expect(low.length).toBeGreaterThan(0);
    for (const f of low) {
      expect(f.occurrences.length).toBeLessThanOrEqual(5);
      expect(f.occurrences_truncated).toBe(f.count > f.occurrences.length);
    }
    const next = await check({ text, mode: 'taigi', offset: 40 });
    expect(data.findings.length + next.data.findings.length).toBe(data.stats.findings);
  });
});

describe('信心低的建議附上辭典釋義', () => {
  const noteOf = async (text: string, found: string) => {
    const reply = await call('taigi_check_text', { text, mode: 'taigi' });
    const finding = reply.data.findings.find((f: { found: string }) => f.found === found);
    return { ...reply, finding };
  };

  test('照錄原文，結構化資料與文字都有', async () => {
    const { finding, text } = await noteOf('愛呷乎飽，穿乎燒', '乎');
    expect(finding).toMatchObject({ confidence: 'low', suggestions: [{ han: '予' }] });
    expect(finding.note).toContain('辭典釋義　予：給予。／被……。／任由。');
    expect(finding.note).toContain('／動詞後綴。');
    expect(text).toContain(finding.note);
  });

  test('每個建議各附各的', async () => {
    const { finding } = await noteOf('伊甲我講', '甲');
    expect(finding.note).toMatch(/共：給。用來加強語氣。.*　佮：和、及、與、跟。/);
  });

  test('放不下的那一條起不列，不會切在句子中間', async () => {
    const { finding } = await noteOf('阿嬤共我講', '阿嬤');
    for (const part of finding.note.split('辭典釋義　')[1].split('　')) {
      expect(part).toMatch(/[。……]$/);
    }
  });

  test('信心高的不附', async () => {
    const { finding } = await noteOf('母湯按呢', '母湯');
    expect(finding.confidence).toBe('high');
    expect(finding.note ?? '').not.toContain('辭典釋義');
  });
});

test('同一個詞辭典收了兩條的只建議一次', async () => {
  const { data } = await check({ text: '伊去站台', mode: 'taigi' });
  const found = data.findings.find((f: { found: string }) => f.found === '站台');
  expect(found.suggestions.map((s: { tl: string }) => s.tl)).toEqual(['khiā-tâi']);
});

test('對照表的英文字母不分大小寫、全形半形', async () => {
  const { data } = await check({ text: 'a賽，Ａ賽，A賽', mode: 'taigi' });
  expect(brief(data).map((f: string) => f.replace(/→.*/, ''))).toEqual(['a賽', 'Ａ賽', 'A賽']);
});

test('建議只換了其中一個字時，讀音是整個建議的，釋義寫明是哪個字的', async () => {
  const { data, text } = await call('taigi_check_text', { text: '伊是不是欲來', mode: 'taigi' });
  expect(text).toContain('是不是 → 是毋是（sī m̄ sī）');
  expect(data.findings[0].suggestions[0]).toMatchObject({ tl: 'sī m̄ sī', entries: [{ han: '毋' }] });
  expect(data.findings[0].note).toContain('辭典釋義　毋：');
});
