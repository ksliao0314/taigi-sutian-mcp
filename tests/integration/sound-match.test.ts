import { afterAll, describe, expect, test } from 'vitest';
import { connect } from '../support/client.ts';

const { call, close } = await connect();
afterAll(close);
const match = (args: Record<string, unknown>) => call('taigi_sound_match', args);
// biome-ignore lint/suspicious/noExplicitAny: 測試直接取用輸出欄位
type Any = any;
const hans = (list: Any[]) => list.map((c) => c.han);

describe('判斷輸入', () => {
  test('漢字：說明理解成什麼音', async () => {
    const { data, text } = await match({ query: '母湯' });
    expect(data).toMatchObject({ input_type: 'hanzi', interpreted_as: 'mu-thang' });
    expect(text).toContain('把「母湯」理解成 mu-thang');
  });

  test('拼音：不標調、數字調、調符、白話字都可以', async () => {
    for (const query of ['m thang', 'm7-thang1', 'm̄-thang', 'M̄-THANG']) {
      const { data } = await match({ query });
      expect(data.input_type, query).toBe('romanization');
      expect(data.candidates[0].id, query).toBe(1060);
    }
    expect((await match({ query: 'm7-thang1' })).data.interpreted_as).toBe('m̄-thang');
    expect((await match({ query: 'm thang' })).data.interpreted_as).toBe('m-thang');
    expect((await match({ query: 'chin-chiàⁿ' })).data.candidates[0].han).toBe('真正');
  });

  test('標點與空白不影響', async () => {
    const { data } = await match({ query: ' 「母湯」！ ' });
    expect(data.candidates[0]).toMatchObject({ id: 1060, via: 'table' });
  });

  test.each([
    ['漢字裡夾了數字', { query: '母湯3' }, '不是漢字'],
    ['認不出來的文字', { query: 'hello world' }, '不是漢字'],
    ['超過 12 個漢字', { query: '一二三四五六七八九十一二三' }, '上限 12 個'],
    ['超過 12 個音節', { query: Array(13).fill('li').join(' ') }, '上限 12 個'],
    ['沒有 query', {}, '缺少 query'],
    ['limit 超出範圍', { query: '母湯', limit: 21 }, '1 到 20'],
    ['segment 不合法', { query: '母湯', segment: 'yes' }, 'auto、never'],
    ['hint 太長', { query: '母湯', hint: '字'.repeat(51) }, '上限 50'],
  ])('%s：用中文回報錯誤', async (_, args, message) => {
    const { isError, text } = await match(args);
    expect(isError).toBe(true);
    expect(text).toContain(message);
  });

  test.each([
    // 不是臺羅的拼法：照英文或漢語拼音的習慣，有沒有空格都可以
    ['bo ai', '不要', 'romanization', '無愛'],
    ['za bo', '女人', 'romanization', '查某'],
    ['zabo', '女人', 'romanization', '查某'],
    ['zui', '水', 'romanization', '水'],
    // 注音，或漢字夾注音、夾字母
    ['ㄏㄨㄚㄏㄧˋ', '高興', 'hanzi', '歡喜'],
    ['A賽', undefined, 'hanzi', '會使'],
    // 華語的 ㄣ、ㄥ 也可能是台語的 ng
    ['崩', '飯', 'hanzi', '飯'],
  ])('隨手拼的「%s」（%s）：讀得懂，第一個就是', async (query, hint, type, expected) => {
    const { data } = await match(hint ? { query, hint } : { query });
    expect(data.input_type).toBe(type);
    expect(data.candidates[0].han).toBe(expected);
  });

  test('沒有空格的羅馬字：能讀成一個音節就不切碎', async () => {
    expect((await match({ query: 'zui' })).data.interpreted_as).toBe('tsui');
  });

  test('12 個音節可以查', async () => {
    const { isError } = await match({ query: '一二三四五六七八九十一二' });
    expect(isError).toBe(false);
  });

  test('有的字查不到讀音：不是錯誤，說明原因', async () => {
    const { isError, data, text } = await match({ query: '㐂湯' });
    expect(isError).toBe(false);
    expect(data).toMatchObject({ interpreted_as: '？-thang', candidates: [] });
    expect(text).toContain('查不到讀音');
  });
});

describe('俗寫對照表', () => {
  test('整串命中：排在最前面，信心高，不重複列出', async () => {
    const { data } = await match({ query: '母湯' });
    expect(data.table_match).toEqual({ han: '毋通', tl: 'm̄-thang', note: null });
    const [first, ...rest] = data.candidates;
    expect(first).toMatchObject({
      id: 1060,
      via: 'table',
      confidence: 'high',
      distance: 0,
      matched_reading: 'm̄-thang',
    });
    expect(rest.map((c: Any) => c.id)).not.toContain(1060);
    expect(rest.every((c: Any) => c.via === 'sound')).toBe(true);
  });

  test.each([
    ['奧客', '難纏的客人'],
    ['母湯', '別這樣'],
    ['好康', '好處'],
  ])('整串命中時填了提示，也不拆開：%s', async (query, hint) => {
    const { data, text } = await match({ query, hint });
    expect(data.candidates[0].via).toBe('table');
    expect(data).not.toHaveProperty('segmentation');
    expect(text).not.toContain('由多個詞組成');
  });

  test('正字由多個詞組成：每個成分一段', async () => {
    const { data, text } = await match({ query: '金拍謝' });
    expect(data.table_match).toMatchObject({ han: '真歹勢', tl: 'tsin pháinn-sè' });
    expect(data.segmentation.map((s: Any) => [s.syllables, hans(s.candidates)])).toEqual([
      [1, ['真']],
      [2, ['歹勢']],
    ]);
    expect(data.segmentation.flatMap((s: Any) => s.candidates).every((c: Any) => c.via === 'table')).toBe(
      true,
    );
    expect(text).toContain('「金拍謝」的正字是「真歹勢」（tsin pháinn-sè）');
  });

  test('帶出備註', async () => {
    const { data, text } = await match({ query: '三小' });
    expect(data.table_match.han).toBe('啥潲');
    expect(data.table_match.note).toContain('粗俗語');
    expect(text).toContain('粗俗語');
  });

  test('拼音輸入不查對照表', async () => {
    expect((await match({ query: 'm thang' })).data.table_match).toBeNull();
  });
});

describe('信心', () => {
  test('拼音帶調而且完全相同：高；沒標調：至多中', async () => {
    expect((await match({ query: 'm̄-thang' })).data.candidates[0].confidence).toBe('high');
    expect((await match({ query: 'm-thang' })).data.candidates[0].confidence).toBe('medium');
  });

  test('聲音差距 0.15 以下是中，其餘是低', async () => {
    const { data } = await match({ query: 'pai se', limit: 20 });
    for (const c of data.candidates) {
      expect(c.confidence).toBe(c.distance <= 0.15 ? 'medium' : 'low');
    }
    expect(new Set(data.candidates.map((c: Any) => c.confidence))).toContain('low');
  });
});

describe('文讀與白讀', () => {
  test('標明命中的是哪一種讀音', async () => {
    const { data, text } = await match({ query: 'káu', limit: 20 });
    const nine = data.candidates.find((c: Any) => c.han === '九');
    expect(nine).toMatchObject({ matched_reading: 'káu', matched_register: '白' });
    expect(text).toContain('命中讀音：káu〔白讀〕');
    const kiu = (await match({ query: 'kiú', limit: 20 })).data.candidates.find((c: Any) => c.han === '九');
    expect(kiu).toMatchObject({ matched_reading: 'kiú', matched_register: '文' });
  });
});

describe('意思提示', () => {
  test('對應華語或釋義相符的往前排，聲音差距照實回報', async () => {
    const plain = await match({ query: '北起', limit: 20 });
    const hinted = await match({ query: '北起', hint: '白痴', limit: 20 });
    const rank = (r: typeof plain) => hans(r.data.candidates).indexOf('白痴');
    expect(rank(hinted)).toBe(0);
    expect(rank(plain)).not.toBe(0);
    const distance = (r: typeof plain) => r.data.candidates.find((c: Any) => c.han === '白痴')?.distance;
    expect(distance(hinted)).toBe(distance(plain));
  });

  test('可以寫好幾個意思', async () => {
    const { data } = await match({ query: '北起', hint: '笨蛋、白痴' });
    expect(data.candidates[0].han).toBe('白痴');
  });

  test('把握不高又沒有提示時，建議填 hint', async () => {
    const advice = '填 hint 再查一次';
    const unsure = await match({ query: '俗拉' });
    expect(unsure.text).toContain(advice);
    // 有些 AI 工具只看結構化資料
    expect(unsure.data.meta.notice).toContain(advice);
    for (const args of [{ query: '俗拉', hint: '膽小' }, { query: '母湯' }]) {
      const reply = await match(args);
      expect(reply.text).not.toContain(advice);
      expect(reply.data.meta.notice).not.toContain(advice);
    }
  });

  test('沒有提示時，提醒排序沒有考慮意思', async () => {
    const reminder = '第一個不一定是對的詞';
    const plain = await match({ query: '度估' });
    // 只看聲音排第一的是別的詞
    expect(plain.data.candidates[0].han).toBe('豬哥');
    expect(plain.text).toContain(reminder);
    expect(plain.data.meta.notice).toContain(reminder);
    const hinted = await match({ query: '度估', hint: '打瞌睡' });
    expect(hinted.data.candidates[0].han).toBe('盹龜');
    // 對照表有的寫法不需要提醒；把握不高時已經有另一句
    for (const reply of [hinted, await match({ query: '母湯' }), await match({ query: '俗拉' })]) {
      expect(reply.text).not.toContain(reminder);
      expect(reply.data.meta.notice).not.toContain(reminder);
    }
  });
});

describe('切成多個詞', () => {
  test('三個音節以上而且整串不像：每段給候選', async () => {
    const { data } = await match({ query: '哇謀災', hint: '我不知道' });
    expect(data.segmentation.map((s: Any) => s.syllables)).toEqual([1, 2]);
    expect(hans(data.segmentation[0].candidates)).toContain('我');
    expect(hans(data.segmentation[1].candidates)).toContain('毋知');
    for (const s of data.segmentation) expect(s.candidates.length).toBeLessThanOrEqual(5);
  });

  test('整句的拼音：看詞常不常用、例句裡接不接在一起，各段第一個候選接起來寫在說明裡', async () => {
    const whole = async (query: string) => {
      const { data, text } = await match({ query });
      const joined = data.segmentation.map((s: Any) => s.candidates[0].han.replace(/【.*?】/g, '')).join('');
      expect(data.meta.notice).toContain(`各段的第一個候選接起來是「${joined}」`);
      expect(text).toContain(`各段的第一個候選接起來是「${joined}」`);
      return joined;
    };
    expect(await whole('guá beh khì tshī-tiûnn bé tshài')).toBe('我欲去市場買菜');
    expect(await whole('gua beh khi tshi tiunn be tshai')).toBe('我欲去市場買菜');
    // 整串的聲音像「桂花」，兩個詞才是對的
    expect(await whole('kuí huè')).toBe('幾歲');
  });

  test('借音字切開的不寫接起來的結果：沒有那麼準', async () => {
    const { data } = await match({ query: '哇謀災' });
    expect(data.segmentation).toBeDefined();
    expect(data.meta.notice).not.toContain('接起來');
  });

  test('拼音本來就是一個詞的不切', async () => {
    for (const query of ['tshī-tiûnn', 'tshi tiunn', 'kám-siā', 'pháinn-sè', 'sian sinn', 'bo iau kin']) {
      expect((await match({ query })).data).not.toHaveProperty('segmentation');
    }
  });

  test('segment: never 不切；整串就很像也不切', async () => {
    expect((await match({ query: '哇謀災', segment: 'never' })).data).not.toHaveProperty('segmentation');
    expect((await match({ query: 'sui tang tang' })).data).not.toHaveProperty('segmentation');
    expect((await match({ query: '母湯' })).data).not.toHaveProperty('segmentation');
    expect((await match({ query: '拍謝', hint: '不好意思' })).data).not.toHaveProperty('segmentation');
  });
});

test('limit 控制候選數，沒列完時註明', async () => {
  const { data } = await match({ query: 'si', limit: 3 });
  expect(data.candidates).toHaveLength(3);
  expect(data.meta.truncated).toBe(true);
});

describe('寫法有別的依據', () => {
  test('擴充詞庫對到的教育部詞條，聲音也像的排第一，並寫明不是教育部整理的', async () => {
    const { data, text } = await match({ query: '剉冰' });
    expect(data.candidates[0]).toMatchObject({ id: 12991, han: '礤冰', is_moe: true, confidence: 'low' });
    expect(data.meta.notice).toContain(
      '其他台語辭典把「剉冰」對到教育部詞條「礤冰」，這個對應不是教育部整理的',
    );
    expect(data.meta.notice).toContain('iTaigi');
    expect(text).toContain('這個對應不是教育部整理的');
  });

  test('教育部收錄的異用字：推薦用字排第一，照教育部的說', async () => {
    const { data } = await match({ query: '土虱' });
    expect(data.candidates[0].han).toBe('塗虱');
    expect(data.meta.notice).toContain('「土虱」是教育部收錄的異用字，推薦用字是「塗虱」。');
    expect(data.meta.notice).not.toContain('其他台語辭典把');
  });

  test('對照表有的、本來就是詞目的，照原本的順序，不加說明', async () => {
    for (const [query, han] of [
      ['青菜', '凊彩'],
      ['咖啡', '咖啡'],
    ]) {
      const { data } = await match({ query });
      expect(data.candidates[0].han, query).toBe(han);
      expect(data.meta.notice, query).not.toContain('其他台語辭典把');
    }
  });

  test('聲音不像的不提：那是在翻譯華語詞', async () => {
    const { data } = await match({ query: '屁股長' });
    expect(data.meta.notice).not.toContain('其他台語辭典把');
  });
});
