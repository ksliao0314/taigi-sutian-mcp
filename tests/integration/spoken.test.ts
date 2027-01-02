/** 辭典沒收的詞怎麼唸：docs/05-tools.md 第 1 節、docs/09-decisions.md P103、P104 */
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, test } from 'vitest';
import { loadDictionary } from '../../scripts/build-data.ts';
import { spokenWords } from '../../scripts/lib/official.ts';
import { annotateHan } from '../../src/core/annotate.ts';
import { Lexicon } from '../../src/core/lexicon.ts';
import { properName } from '../../src/core/names.ts';
import { searchKey, stripHanMarks } from '../../src/core/text.ts';
import { connect, onWorker } from '../support/client.ts';

const { call, close } = await connect();
afterAll(close);
const json = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../build/${name}`, import.meta.url), 'utf8'));

describe('擴充詞庫的詞，教育部自己的文字裡怎麼唸', () => {
  test.each(['taigi_lookup', 'taigi_search'])('%s 查「斷層」：照教育部的「斷層海岸」', async (tool) => {
    const { data, text } = await call(tool, { query: '斷層' });
    for (const shown of [data.meta.notice, text]) {
      expect(shown).toContain('「斷層」的讀音請照教育部的：tuān-tsân（教育部學科術語「斷層海岸」');
      expect(shown).toContain('tn̄g-tsân、tn̄g-tsàn 不是教育部的讀音');
    }
  });

  test('辭典有收的詞不必說', async () => {
    const { data } = await call('taigi_lookup', { query: '地層' });
    expect(data.meta.notice).not.toContain('的讀音請照教育部的');
  });
});

describe('人名與專有名詞', () => {
  test('查詞：姓照附錄，名字唸文讀', async () => {
    const { data, text } = await call('taigi_lookup', { query: '陳大文' });
    for (const shown of [data.meta.notice, text])
      expect(shown).toContain(
        '如果是人名：姓照辭典附錄的讀音，名字通常唸文讀，是陳 Tân（辭典附錄的姓氏）＋大 tāi〔文讀〕＋文 bûn',
      );
  });

  test('標音：照要求的拼音寫法', async () => {
    const { data, text } = await call('taigi_convert', { text: '陳春花', to: 'poj', annotate_han: true });
    for (const shown of [data.meta.notice, text])
      expect(shown).toContain('陳 Tân（辭典附錄的姓氏）＋春 chhun＋花 hoa〔文讀〕');
  });

  test.each(['甲意', '母湯', '我欲去', '無代誌'])('「%s」不像名稱，不提', async (query) => {
    const { data } = await call('taigi_lookup', { query });
    expect(data.meta.notice).not.toContain('如果是人名');
    expect(data.meta.notice).not.toContain('如果是專有名詞');
  });
});

describe.skipIf(onWorker)('和教育部寫過的讀音核對', () => {
  const { moe } = loadDictionary(false);
  const lexicon = new Lexicon(json('lexicon.json'), json('hanzi-pinyin.json'));
  const read = (han: string) =>
    properName(lexicon, annotateHan(lexicon, han).lines[0] ?? [])
      ?.parts.map(({ tl }) => tl)
      .join(' ');

  test('官方例句裡的人名', () => {
    expect(['馬文才', '朱一貴', '郭懷一', '祝英台'].map((name) => read(name) ?? '照標音')).toEqual([
      'Má bûn tsâi',
      'Tsu it kuì',
      'Kueh huâi it',
      '照標音',
    ]);
  });

  test('唸法和標音相同、或有辭典沒收的字時，不提', () => {
    expect(['王建民', '林志明', '陳𠁞'].map(read)).toEqual([undefined, undefined, undefined]);
  });

  test('替代字的讀音不當成文讀；文讀不只一個時都列', () => {
    expect(read('黃大一')).toBe('N̂g tāi it');
    expect(read('長明宮')).toContain('tióng／');
  });

  test('把辭典有收的詞當成沒收：從別處取出的讀音，百分之九十九以上和辭典相同', () => {
    const own = new Map<string, Set<string>>();
    const sound = (tl: string) => tl.toLowerCase().replace(/[\s-]+/g, '-');
    for (const { hanKey, readings } of moe.entries.values()) {
      if ([...hanKey].length < 2 || readings.length === 0) continue;
      own.set(hanKey, new Set([...(own.get(hanKey) ?? []), ...readings.map(({ tl }) => sound(tl))]));
    }
    const found = new Map<string, Map<string, number>>();
    const rows = [
      ...[...moe.entries.values()].flatMap((e) =>
        e.readings.map(({ tl }) => ({ han: e.han, tl, self: e.hanKey })),
      ),
      ...moe.examples.map(({ han, tl }) => ({ han, tl, self: '' })),
    ];
    for (const { han, tl, self } of rows) {
      for (const [word, spoken] of spokenWords(han, tl)) {
        const key = searchKey(stripHanMarks(word));
        if (!own.has(key) || key === self) continue;
        const counts = found.get(key) ?? new Map<string, number>();
        counts.set(sound(spoken), (counts.get(sound(spoken)) ?? 0) + 1);
        found.set(key, counts);
      }
    }
    const right = [...found].filter(([key, counts]) => {
      const [most] = [...counts].sort((a, b) => b[1] - a[1]);
      return most && own.get(key)?.has(most[0]);
    });
    expect(found.size).toBeGreaterThan(9000);
    expect(right.length / found.size).toBeGreaterThan(0.99);
  });
});
