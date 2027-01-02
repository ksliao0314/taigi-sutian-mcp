/**
 * 正字檢查：看前後的字，找出單字的借音與借義。
 * 規格：docs/05-tools.md 第 4 節第 6 層；數字的來源：docs/08-testing.md。
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, inject, test } from 'vitest';
import { loadMoe } from '../../scripts/adapters/moe.ts';
import { loadSingles } from '../../scripts/adapters/variants.ts';
import { borrowedChars } from '../../scripts/lib/lexicon.ts';
import { checkText, type Finding } from '../../src/core/check.ts';
import type { PinyinFile } from '../../src/core/hanzi.ts';
import { Lexicon, type LexiconFile } from '../../src/core/lexicon.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { loadLexicon, readBuilt } from '../support/lexicon.ts';

const SINGLES = readFileSync('data/variants/singles.csv', 'utf8');
const [HEADER = ''] = SINGLES.split(/\r?\n/);
const lexicon = loadLexicon();

const check = (text: string, using: Lexicon = lexicon): Finding[] =>
  checkText(using, parseText(text, 'plain'), { mode: 'taigi', minConfidence: 'low', customTerms: [] })
    .findings;
/** 寫法 → 第一個建議 */
const firsts = (text: string) => Object.fromEntries(check(text).map((f) => [f.found, f.suggestions[0]?.han]));
const isBorrowed = (f: Finding) => f.note?.includes('借音或借義') ?? false;

describe('單字對照表的檢查', () => {
  const { entries } = loadMoe(readFileSync('data/sources/moe-official/kautian.ods'));

  test('143 列全部對得上教育部詞目與讀音', () => {
    const { singles, problems } = loadSingles(SINGLES, entries);
    expect(problems).toEqual([]);
    expect(singles).toHaveLength(143);
  });

  test.each([
    ['讀音不符', '甲,共,kah,homophone', '讀音不符'],
    ['超過一個字', '甲己,家己,ka-kī,homophone', '各是一個字'],
    ['與正字相同', '共,共,kā,homophone', '相同'],
    ['類型不合法', '甲,共,kā,sound', 'type 不合法'],
    ['重複', '甲,共,kā,homophone\n甲,共,kā,homophone', '重複'],
  ])('%s', (_, rows, message) => {
    const { problems } = loadSingles(`${HEADER}\n${rows}\n`, entries);
    expect(problems.join()).toContain(message);
  });
});

describe('看前後的字判斷', () => {
  test('同一個字在不同的句子裡是不同的字', () => {
    expect(firsts('伊甲我講')).toEqual({ 甲: '共' });
    expect(firsts('阿爸甲阿母攏佇厝')).toEqual({ 甲: '佮' });
    expect(firsts('阿母乎我一粒柑仔')).toEqual({ 乎: '予' });
    expect(firsts('今仔日卡寒')).toEqual({ 卡: '較' });
  });

  test('兩邊都是人稱時分不出「共」和「佮」，兩個都列', () => {
    const [finding] = check('我甲你做伙去');
    expect(finding?.suggestions.map((s) => s.han)).toEqual(['共', '佮']);
  });

  test('本來就寫對的不回報', () => {
    for (const text of ['疼甲欲死', '食甲真飽', '你欲食飯無', '伊共我講', '這本冊真好看']) {
      expect(check(text), text).toEqual([]);
    }
  });

  test('相鄰的兩個字都是借音時，兩個都換', () => {
    expect(firsts('囥直我ㄟ心肝內')).toEqual({ 直: '佇', ㄟ: '的' });
  });

  test('換掉借音的字之後是詞目，整個詞一起回報', () => {
    expect(firsts('我欲返去')).toEqual({ 返去: '轉去' });
    expect(firsts('這毋是我的，不是')).toEqual({ 不是: '毋是' });
    expect(firsts('我嘸知影')).toEqual({ 嘸知影: '毋知影' });
  });

  test('華語詞裡的字也換', () => {
    expect(check('伊是不是欲來').find((f) => f.found === '是不是')?.suggestions[0]?.han).toBe('是毋是');
  });

  test.each([
    ['伊每天攏真早起來', '每天', ['逐工', '逐日', '每日']],
    ['這不行啦', '不行', ['袂使', '袂使得', '袂當']],
    ['伊不小心跋倒', '不小心', ['無細膩', '生狂', '無張持']],
    ['伊正在食飯', '正在', ['當咧', '咧', '佇']],
    // 例句「伊處罰」不是「伊處」
    ['去他處揣頭路', '他處', ['別位', '別搭']],
  ])('辭典有詞條的，自己拼的寫法不能排在前面：%s', (text, found, wanted) => {
    const finding = check(text).find((f) => f.found === found);
    expect(finding?.suggestions.map(({ han }) => han)).toEqual(wanted);
  });

  test('辭典有詞條、拼的寫法例句也有但比較少用，排在後面；例句更常用的排在前面', () => {
    const wordings = (text: string, found: string) =>
      check(text)
        .find((f) => f.found === found)
        ?.suggestions.map(({ han }) => han);
    expect(wordings('這沒用啦', '沒用')).toEqual(['下痟', '無用']);
    expect(wordings('伊的錢較多', '較多')?.[0]).toBe('較濟');
  });

  test.each([
    ['伊有很多朋友', '很多', '濟'],
    ['你走很快', '很快', '緊'],
    ['兩个人咧打架', '打架', '相拍'],
    ['咱去山上耍', '山上', '山頂'],
    ['他們攏來矣', '他們', '𪜶'],
    ['這真好吃', '好吃', '好食'],
    ['否則就莫去', '否則', '若無'],
    // 換字之後雖然也是詞目（拍電話），例句多半說敲電話
    ['伊咧打電話', '打電話', '敲電話'],
  ])('常見的華語詞：第一個建議和用華語找台語相同，不照聲音猜：%s', (text, found, wanted) => {
    const finding = check(text).find((f) => f.found === found);
    expect(finding?.category).toBe('mandarin_word');
    expect(finding?.suggestions[0]?.han).toBe(wanted);
  });

  test('辭典的華語文字就這樣寫的，不照聲音猜成別的詞', () => {
    for (const text of ['彼雙鞋子', '彼个女孩', '個人各自去', '感覺很熱', '供奉神明']) {
      expect(check(text).filter((f) => f.category === 'sound_guess')).toEqual([]);
    }
  });

  test('不是漢字的俗寫也認得', () => {
    expect(firsts('這是我ㄟ冊')).toEqual({ ㄟ: '的' });
  });

  test('信心一律是 low，最多三個建議，各有詞條與讀音', () => {
    const findings = check('伊甲我講，阿母乎我一粒柑仔，我欲返去').filter(isBorrowed);
    expect(findings.map((f) => f.found)).toEqual(['甲', '乎', '返去']);
    for (const { confidence, suggestions } of findings) {
      expect(confidence).toBe('low');
      expect(suggestions.length).toBeLessThanOrEqual(3);
      for (const { parts } of suggestions) expect(parts.every((p) => p.tl !== '')).toBe(true);
    }
  });

  test('scan 模式不做這一層', () => {
    const { findings, belowMinimum } = checkText(lexicon, parseText('伊甲我講', 'plain'), {
      mode: 'scan',
      minConfidence: 'low',
      customTerms: [],
    });
    expect([findings.length, belowMinimum]).toEqual([0, 0]);
  });

  test('用字表指定不要回報的，就不回報', () => {
    const { findings } = checkText(lexicon, parseText('伊甲我講', 'plain'), {
      mode: 'taigi',
      minConfidence: 'low',
      customTerms: [{ from: '甲', to: '甲' }],
    });
    expect(findings).toEqual([]);
  });
});

/** 一半例句用來統計，另一半用來測，再對調：測的句子規則都沒有看過 */
describe.each([0, 1])('沒看過的正字例句，第 %i 半', (half) => {
  const file = readBuilt<LexiconFile>('lexicon.json');
  const pinyin = readBuilt<PinyinFile>('hanzi-pinyin.json');
  const db = new DatabaseSync(inject('database'), { readOnly: true });
  const examples = db.prepare('SELECT han FROM example ORDER BY id').all() as { han: string }[];
  db.close();
  const borrowed = borrowedChars(
    file,
    pinyin,
    examples.filter((_, i) => i % 2 !== half),
  );
  const trained = new Lexicon({ ...file, borrowed }, pinyin);
  const unseen = examples.filter((_, i) => i % 2 === half).map(({ han }) => han);

  test('原文：每 100 句誤報不到 1 處', () => {
    let reported = 0;
    for (const han of unseen) for (const f of check(han, trained)) if (isBorrowed(f)) reported += f.count;
    // 基線：75 處與 58 處
    expect(reported).toBeLessThanOrEqual(unseen.length / 100);
  });

  test('把正字換成借音字：九成以上標得出來，而且建議裡有原來的字', () => {
    const spellings = new Map<string, string[]>();
    for (const [char, target] of file.borrowed.rows) {
      spellings.set(target, [...(spellings.get(target) ?? []), char]);
    }
    // 固定的亂數，每次都換一樣的字
    let seed = 11 + half;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    let total = 0;
    let found = 0;
    for (const han of unseen.filter((_, i) => i % 2 === 0)) {
      const changed: { at: number; char: string }[] = [];
      const text = [...han].map((char, at) => {
        const options = spellings.get(char);
        if (!options || random() >= 0.7) return char;
        changed.push({ at, char });
        return options[Math.floor(random() * options.length)] ?? char;
      });
      const findings = check(text.join(''), trained);
      for (const { at, char } of changed) {
        total++;
        const right = findings.some(({ found: written, occurrences, suggestions }) =>
          occurrences.some(({ column }) => {
            const offset = at - (column - 1);
            return (
              offset >= 0 &&
              offset < [...written].length &&
              suggestions.some((s) => [...s.han][offset] === char)
            );
          }),
        );
        if (right) found++;
      }
    }
    expect(total).toBeGreaterThan(6000);
    // 基線：92.8% 與 93.7%
    expect(found / total).toBeGreaterThanOrEqual(0.92);
  });
});

test('一長串沒有斷開的借音字：每一處都找得到，花的時間和字數成正比', () => {
  check('保佛'.repeat(500));
  const began = performance.now();
  const [finding] = check('保佛'.repeat(75_000));
  expect(finding).toMatchObject({ found: '保佛', count: 75_000 });
  // 逐一互相比對時，同樣的文字要 8 秒以上
  expect(performance.now() - began).toBeLessThan(4_000);
});
