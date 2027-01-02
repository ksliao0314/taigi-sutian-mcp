/** taigi_convert 的連讀變調：停頓照詞性判斷、呼叫端可以自己標。docs/03-romanization.md 第 9 節 */
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, test } from 'vitest';
import { loadDictionary } from '../../scripts/build-data.ts';
import { annotateHan } from '../../src/core/annotate.ts';
import { Lexicon } from '../../src/core/lexicon.ts';
import { piecesOf, speak } from '../../src/core/sandhi.ts';
import { pauses } from '../../src/core/stops.ts';
import { parseWord } from '../../src/core/tl.ts';
import { connect, onWorker } from '../support/client.ts';

const { call, close } = await connect();
afterAll(close);

const parses = (tl: string) => parseWord(tl, { acceptPoj: false }) !== null;
const speakHan = async (text: string, to = 'tl') =>
  (await call('taigi_convert', { text, to, annotate_han: true, sandhi: true })).data;

describe('漢字：自己判斷停頓', () => {
  test.each([
    [
      '阮阿母今仔日欲去臺北。',
      'guan ā-bú / kīn-a-ji̍t / be khi Tāi-pak。',
      '名詞、時間詞停；代名詞、副詞、動詞不停',
    ],
    ['孫仔真古錐', 'sūn-á / tsīn koo-tsui', '「仔」併入前一個詞；真是副詞'],
    ['阿爸的冊', 'ā-pah / ē tsheh', '「的」前面唸本調'],
    ['我的冊', 'gua ē tsheh', '代名詞在「的」前面也變調'],
    ['台灣的冊', 'tāi uân / ē tsheh', '辭典沒有當詞目的專有名詞是一個詞'],
    ['天光矣', 'thinn-kng --ah', '主謂詞兩個字都唸本調；語尾助詞是輕聲'],
    ['你有食無？', 'li ù tsia̍h --bô？', '問句的「無」是輕聲'],
    ['目睭金金金', 'bak-tsiu / ki̋m-kīm-kim', '三連音'],
    ['有人來', 'ù lāng lâi', '「有人」的「人」是代名詞'],
  ])('%s → %s（%s）', async (text, expected) => {
    const data = await speakHan(text);
    expect(data.spoken).toBe(expected);
    expect(data.meta.notice).toContain('照辭典的詞性判斷');
  });

  test('自己標了停頓的那一行照標的算', async () => {
    const data = await speakHan('阮阿母今仔日/欲去臺北');
    expect(data.spoken).toBe('guan ā-bu kīn-a-ji̍t / be khi Tāi-pak');
    expect(data.meta.notice).not.toContain('照辭典的詞性判斷');
    expect((await speakHan('去--矣')).spoken).toBe('khì --ah');
  });

  test('照要求的拼音寫法', async () => {
    expect((await speakHan('食飽矣', 'poj')).spoken).toBe('chià-pá --ah');
    expect((await speakHan('食飽矣', 'tl-numeric')).spoken).toBe('tsia3-pa2 --ah');
  });

  test('本調的標音不變，說明這只是唸法', async () => {
    const { data, text } = await call('taigi_convert', {
      text: '阿母',
      to: 'tl',
      annotate_han: true,
      sandhi: true,
    });
    expect(data.words[0].tl).toBe('a-bú');
    for (const shown of [data.meta.notice, text]) expect(shown).toContain('正式的拼音一律寫本調');
    expect(text).toContain('實際的唸法（連讀變調以後）：\nā-bú');
  });
});

test('拼音：沒標停頓、很多詞連在一起時提醒', async () => {
  const long = await call('taigi_convert', { text: 'guán a-bú kin-á-ji̍t beh khì', to: 'tl', sandhi: true });
  expect(long.data.meta.notice).toContain('這段拼音沒有標停頓，有 5 個詞連在一起算');
  const short = await call('taigi_convert', { text: 'sim-kuann', to: 'tl', sandhi: true });
  expect(short.data.spoken).toBe('sīm-kuann');
  expect(short.data.meta.notice).not.toContain('沒有標停頓');
});

test('沒有要求時不回傳，也不提', async () => {
  const { data, text } = await call('taigi_convert', { text: 'sim-kuann', to: 'tl' });
  expect(data).not.toHaveProperty('spoken');
  expect(text).not.toContain('變調以');
});

describe.skipIf(onWorker)('整本辭典', () => {
  const json = (name: string) =>
    JSON.parse(readFileSync(new URL(`../../build/${name}`, import.meta.url), 'utf8'));
  const { moe } = loadDictionary();
  const readings = [...moe.entries.values()].flatMap((entry) => entry.readings.map(({ tl }) => tl));

  test('每個讀音都變得出來：音節數一樣，最後一個音節不變', () => {
    const wrong = readings.filter((tl) => {
      const base = tl.match(/[^\s-]+/g) ?? [];
      const changed = speak(piecesOf(tl)).text.match(/[^\s-]+/g) ?? [];
      return base.length !== changed.length || base.at(-1) !== changed.at(-1);
    });
    expect(readings.length).toBeGreaterThan(27_000);
    expect(wrong).toEqual([]);
  });

  test('變調以後還是解析得出來的拼音', () => {
    const wrong = readings.filter((tl) => parses(tl) && !parses(speak(piecesOf(tl)).text));
    expect(wrong).toEqual([]);
  });

  test('每句例句都判斷得出停頓：每個詞一個，最後一個不是連著的', () => {
    const lexicon = new Lexicon(json('lexicon.json'), json('hanzi-pinyin.json'));
    for (const { han } of moe.examples) {
      const words = annotateHan(lexicon, han).lines[0] ?? [];
      const joints = pauses(han, words, lexicon);
      expect(joints).toHaveLength(words.length);
      if (joints.length > 0) expect(joints.at(-1)).not.toBe('link');
    }
  });
});
