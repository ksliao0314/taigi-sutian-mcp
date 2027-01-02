/** 送來的不只是要查的詞：附了拼音、寫成問句、一次好幾個。docs/05-tools.md「查詢的寫法」 */
import { afterAll, describe, expect, test } from 'vitest';
import { connect } from '../support/client.ts';

const { call, close } = await connect();
afterAll(close);

describe('查詞', () => {
  test('附的拼音和辭典相同', async () => {
    const { data, text } = await call('taigi_lookup', { query: '毋通（m̄-thang）' });
    expect(data.results[0]).toMatchObject({ id: 1060, han: '毋通' });
    for (const shown of [data.meta.notice, text])
      expect(shown).toContain('只查了裡面的「毋通」。附的拼音 m̄-thang 和這裡的讀音 m̄-thang 相同。');
  });

  test('附的拼音辭典沒有', async () => {
    const { data } = await call('taigi_lookup', { query: '毋通 bô-thang' });
    expect(data.results[0]).toMatchObject({ id: 1060 });
    expect(data.meta.notice).toContain('附的拼音 bô-thang 不在這裡列的讀音裡');
  });

  test('附的是借音字時，不拿拼音去比正字', async () => {
    const { data } = await call('taigi_lookup', { query: '母湯（bú-thong）' });
    expect(data.results[0]).toMatchObject({ id: 1060, matched_variant: '母湯' });
    expect(data.meta.notice).not.toContain('附的拼音');
  });

  test('寫成問句', async () => {
    const { data } = await call('taigi_lookup', { query: '毋通怎麼唸？' });
    expect(data.results[0]).toMatchObject({ id: 1060 });
  });
});

test('用華語找台語：問句只查要問的詞', async () => {
  const ids = async (query: string) =>
    (await call('taigi_search', { query, scope: 'mandarin' })).data.results.map((r: { id: number }) => r.id);
  expect(await ids('「不可以」的台語怎麼說？')).toEqual(await ids('不可以'));
});

describe('以音找字', () => {
  test('一次送好幾個，分開比', async () => {
    const { data, text } = await call('taigi_sound_match', { query: '母湯、拍謝、歐北講' });
    expect(data.candidates).toEqual([]);
    expect(data.segmentation.map((s: { candidates: { han: string }[] }) => s.candidates[0]?.han)).toEqual([
      '毋通',
      '歹勢',
      '烏白講',
    ]);
    for (const shown of [data.meta.notice, text])
      expect(shown).toContain('「母湯」毋通、「拍謝」歹勢、「歐北講」烏白講');
  });

  test('正字是好幾個詞的，也照順序列', async () => {
    const { data } = await call('taigi_sound_match', { query: '呷飽 母湯' });
    const firsts = data.segmentation.map((s: { candidates: { han: string }[] }) => s.candidates[0]?.han);
    expect(firsts.at(-1)).toBe('毋通');
    expect(firsts[0]).toMatch(/^食/);
  });

  test('括號裡的意思當成提示', async () => {
    const [noted, hinted] = await Promise.all([
      call('taigi_sound_match', { query: '拍謝（抱歉）' }),
      call('taigi_sound_match', { query: '拍謝', hint: '抱歉' }),
    ]);
    expect(noted.data).toEqual(hinted.data);
  });

  test.each(['一兼二顧，摸喇仔兼洗褲', 'tsit kiam ji koo, bong la a kiam se khoo'])(
    '「%s」是一句諺語，不分開',
    async (query) => {
      const { data } = await call('taigi_sound_match', { query });
      expect(data.candidates[0]?.han).toBe('一兼二顧，摸蜊仔兼洗褲。');
    },
  );

  test('加起來太長時請他一次查一個', async () => {
    const { text } = await call('taigi_sound_match', { query: '母湯、拍謝、歐北講、三不五時、呷飽未' });
    expect(text).toContain('請一次查一個詞');
  });

  test('注音和同音的漢字一樣讀；台語方音符號照台語的音', async () => {
    const first = async (query: string) =>
      (await call('taigi_sound_match', { query })).data.candidates[0]?.han;
    expect(await first('ㄕˋㄎㄢˋㄇㄞˋ')).toBeTruthy();
    expect(await first('ㄇㄨˇㄊㄤ')).toBe('毋通');
    expect(await first('ㆠㄧˋ')).toBeTruthy();
  });
});
