/**
 * 正字檢查：每個字都是詞目、合起來卻是借音的寫法。
 * 規格：docs/05-tools.md 第 4 節；數字的來源：docs/08-testing.md。
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, inject, test } from 'vitest';
import { singleWords } from '../../scripts/lib/lexicon.ts';
import { checkText, type Finding } from '../../src/core/check.ts';
import type { PinyinFile } from '../../src/core/hanzi.ts';
import { Lexicon, type LexiconFile } from '../../src/core/lexicon.ts';
import { SingleRuns } from '../../src/core/singles.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { loadLexicon, readBuilt } from '../support/lexicon.ts';

const file = readBuilt<LexiconFile>('lexicon.json');
const pinyin = readBuilt<PinyinFile>('hanzi-pinyin.json');
const lexicon = loadLexicon();
/** 只量聲音規則：把兩張對照表都拿掉 */
const withoutTable = new Lexicon({ ...file, variants: [], borrowed: { ...file.borrowed, rows: [] } }, pinyin);

const check = (text: string, { using = lexicon }: { using?: Lexicon } = {}): Finding[] =>
  checkText(using, parseText(text, 'plain'), { mode: 'taigi', minConfidence: 'low', customTerms: [] })
    .findings;
const suggests = (f: Finding | undefined, han: string) => f?.suggestions.some((s) => s.han === han) ?? false;
const isAlike = (f: Finding) => f.category === 'sound_guess' && f.note?.includes('合起來的發音像下面的詞');

describe('幾個單字合起來像另一個詞', () => {
  test.each([
    ['熊熊', '雄雄'],
    ['瞎狼', '啥人'],
    ['作夥', '做伙'],
    ['裝孝維', '裝痟的'],
  ])('對照表沒有的「%s」也找得到「%s」，信心一律是 low', (spelling, target) => {
    const finding = check(`這個${spelling}`, { using: withoutTable }).find((f) => f.found === spelling);
    expect(finding).toMatchObject({ category: 'sound_guess', confidence: 'low', count: 1 });
    expect(suggests(finding, target)).toBe(true);
    expect(finding?.suggestions.length).toBeLessThanOrEqual(3);
  });

  test('有單字借音的片段，也用那個正字的讀音：整個詞一起列，不只換一個字', () => {
    for (const text of ['伊講嘸災', '我嘛嘸災']) {
      const [finding, ...others] = check(text);
      expect(others).toEqual([]);
      expect(finding).toMatchObject({ found: '嘸災', category: 'sound_guess', confidence: 'low' });
      expect(finding?.suggestions[0]?.han).toBe('毋知');
    }
  });

  test('單看聲音不夠的，前後的字接得上才回報', () => {
    for (const [text, spelling, target] of [
      ['風台欲來', '風台', '風颱'],
      ['伊起肖矣', '起肖', '起痟'],
    ] as const) {
      const finding = check(text, { using: withoutTable }).find((f) => f.found === spelling);
      expect(finding).toMatchObject({ category: 'sound_guess', confidence: 'low' });
      expect(finding?.suggestions[0]?.han).toBe(target);
      expect(check(`伊講${spelling}`, { using: withoutTable }).filter(isAlike)).toEqual([]);
    }
  });

  test('疊字只會對到疊字', () => {
    for (const { han } of check('伊熊熊走入來', { using: withoutTable }).flatMap((f) => f.suggestions)) {
      expect([...han][0]).toBe([...han][1]);
    }
  });

  test('辭典例句就這樣寫的不回報', () => {
    expect(check('這軀衫真媠')).toEqual([]);
  });

  test('不同的片段太多時停下來，並且說得出來', () => {
    const chars = ['熊', '熊', '瞎', '狼'];
    const known = chars.map(() => true);
    const limited = new SingleRuns(withoutTable, { fragments: 1, tables: 1 });
    limited.find(chars, chars, known);
    expect(limited.skipped).toBe(true);
    const enough = new SingleRuns(withoutTable);
    expect(enough.find(chars, chars, known).map(({ from, to }) => [from, to])).toEqual([
      [2, 4],
      [0, 2],
    ]);
    expect(enough.skipped).toBe(false);
  });

  test('對照表的二、三字借音拿掉之後，只靠聲音找得到的比例', () => {
    const rows = [...lexicon.variants.values()].filter(
      ({ variant, type, targets }) =>
        type !== 'semantic' &&
        targets.length === 1 &&
        [2, 3].includes([...variant].length) &&
        withoutTable.byHan(variant).length === 0,
    );
    const hits = rows.flatMap(({ variant, targets: [target] }) =>
      check(`這個${variant}`, { using: withoutTable }).filter(
        (f) => f.found === variant && suggests(f, target?.han ?? ''),
      ),
    );
    // 沒有門檻，只記錄基線：289 個裡找到 117 個，其中 90 個是這條規則找到的，其餘 27 個含有辭典沒有的字
    expect([rows.length, hits.length, hits.filter(isAlike).length]).toEqual([289, 117, 90]);
  });

  test('沒看過的正字例句：每 100 句誤報約 1 處', () => {
    const db = new DatabaseSync(inject('database'), { readOnly: true });
    const examples = db.prepare('SELECT han FROM example ORDER BY id').all() as { han: string }[];
    db.close();
    expect(examples).toHaveLength(17_907);
    // 一半用來統計，另一半用來測，再對調
    let reported = 0;
    for (const half of [0, 1]) {
      const singles = singleWords(
        file,
        pinyin,
        examples.filter((_, i) => i % 2 !== half),
      );
      const trained = new Lexicon({ ...file, singles }, pinyin);
      for (const { han } of examples.filter((_, i) => i % 2 === half)) {
        for (const f of check(han, { using: trained })) if (isAlike(f)) reported += f.count;
      }
    }
    expect(reported).toBeLessThanOrEqual(179);
  });
});

describe('看不出是不是借音的，只指出位置', () => {
  const read = (text: string, options = {}) =>
    checkText(lexicon, parseText(text, 'plain'), {
      mode: 'taigi',
      minConfidence: 'low',
      customTerms: [],
      ...options,
    });
  const places = (text: string, options = {}) => read(text, options).unread.map(({ found }) => found);

  test('例句沒有這樣接過、聲音又有點像某個詞的，不放進 findings', () => {
    const result = read('伊真歡喜\n心內的話謀地講');
    expect(result.unread).toMatchObject([{ found: '謀地', cue: null, line: 2 }]);
    expect(result.findings).toEqual([]);
    expect(places('這擺漏溝好幾个人')).toContain('漏溝');
  });

  test('同一個寫法只列第一次；已經回報的、例句這樣接過的不列', () => {
    expect(places('心內的話謀地講\n我嘛謀地講')).toEqual(['謀地']);
    expect(places('阮兜真三赤')).not.toContain('三赤');
    expect(places('我欲去買菜')).toEqual([]);
  });

  test('只要信心中等以上的，或 scan 模式，都不列', () => {
    expect(places('心內的話謀地講', { minConfidence: 'medium' })).toEqual([]);
    expect(places('心內的話謀地講', { mode: 'scan' })).toEqual([]);
  });
});
