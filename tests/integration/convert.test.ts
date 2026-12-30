/** taigi_convert：docs/05-tools.md 第 5 節（拼音轉換）。轉寫的正確率門檻在 tests/unit/corpus.test.ts。 */
import { afterAll, expect, test } from 'vitest';
import { connect } from '../support/client.ts';

const { call, close } = await connect();
afterAll(close);
const convert = (text: string, to: string, options = {}) => call('taigi_convert', { text, to, ...options });

test('三種寫法互轉，不必指定來源', async () => {
  const tl = 'Guá m̄-thang khì Tâi-uân.';
  const poj = 'Góa m̄-thang khì Tâi-oân.';
  for (const input of [tl, poj, 'Gua2 m7-thang khi3 Tai5-uan5.']) {
    expect((await convert(input, 'tl')).data.text).toBe(tl);
    expect((await convert(input, 'poj')).data.text).toBe(poj);
  }
  expect((await convert(tl, 'tl-numeric')).data.text).toBe('Gua2 m7-thang khi3 Tai5-uan5.');
  expect((await convert(tl, 'tl-numeric', { explicit_tone_1_4: true })).data.text).toBe(
    'Gua2 m7-thang1 khi3 Tai5-uan5.',
  );
});

test('漢字、標點、換行原樣保留；英文列在 unparsed', async () => {
  const { data, text } = await convert('「毋通 m̄-thang」\nYouTube 頻道', 'poj');
  expect(data).toMatchObject({ text: '「毋通 m̄-thang」\nYouTube 頻道', unparsed: ['YouTube'] });
  expect(text).toContain('無法解析、原樣保留：YouTube');
});

test('有漢字卻沒有要求標音時提醒；只有拼音時不提', async () => {
  expect((await convert('阮足愛食果子', 'tl')).text).toContain('請把 annotate_han 設為 true');
  expect((await convert('m̄-thang', 'poj')).text).not.toContain('annotate_han');
});

test('unparsed 太多時截斷並標示', async () => {
  const words = Array.from(
    { length: 120 },
    (_, i) => `x${String.fromCharCode(97 + (i % 26))}${'q'.repeat(1 + Math.floor(i / 26))}`,
  );
  const { data } = await convert(words.join(' '), 'tl');
  expect(data.unparsed).toHaveLength(100);
  expect(data.meta.truncated).toBe(true);
});

test('上限 20,000 字元', async () => {
  expect((await convert('a '.repeat(10_000), 'tl')).isError).toBe(false);
  const { isError, text } = await convert('a '.repeat(10_001), 'tl');
  expect(isError).toBe(true);
  expect(text).toContain('上限 20,000 個字元');
});

test.each<[string, Record<string, unknown>, string]>([
  ['缺少 text', { to: 'tl' }, '缺少 text'],
  ['空白', { text: ' ', to: 'tl' }, '缺少 text'],
  ['缺少 to', { text: 'guá' }, 'to 只能是 tl、poj、tl-numeric 其中之一'],
  [
    'annotate_han 不是布林',
    { text: 'guá', to: 'tl', annotate_han: 'yes' },
    'annotate_han 必須是 true 或 false',
  ],
  ['多餘的參數', { text: 'guá', to: 'tl', from: 'poj' }, '不支援的參數：from'],
])('輸入不合法：%s', async (_name, args, message) => {
  const { isError, text } = await call('taigi_convert', args);
  expect(isError).toBe(true);
  expect(text).toContain(message);
});
