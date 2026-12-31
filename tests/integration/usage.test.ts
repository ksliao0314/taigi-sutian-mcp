/** 用華語找台語：照辭典例句實際用的詞條排序（docs/02-data.md 第 4 節、docs/09-decisions.md P71）。 */
import { beforeAll, describe, expect, test } from 'vitest';
import { loadDictionary } from '../../scripts/build-data.ts';
import { buildMandarinTerms, type MandarinTerm, usageExam } from '../../scripts/lib/terms.ts';

let source: ReturnType<typeof loadDictionary>;
let plain: Map<string, MandarinTerm[]>;
let learned: Map<string, MandarinTerm[]>;

const byTerm = (terms: readonly MandarinTerm[]) => {
  const out = new Map<string, MandarinTerm[]>();
  for (const term of terms) {
    const list = out.get(term.key) ?? [];
    out.set(term.key, list);
    list.push(term);
  }
  return out;
};
const han = (entryId: number | undefined) => source.moe.entries.get(entryId ?? 0)?.hanKey;
const tl = (entryId: number | undefined) => source.moe.entries.get(entryId ?? 0)?.readings[0]?.tl;

beforeAll(() => {
  source = loadDictionary();
  plain = byTerm(buildMandarinTerms(source.moe, source.gloss, []));
  learned = byTerm(buildMandarinTerms(source.moe, source.gloss));
});

describe('順序', () => {
  test.each([
    ['房子', '厝'], // 對應華語是「房子」的還有房屋，例句幾乎都用厝
    ['穿', '穿'], // 原本先列「軁」（穿過）
    ['叫', '叫'],
    ['老公', '翁'],
    ['實在', '實在'],
  ])('「%s」先列例句實際用的「%s」', (term, expected) => {
    expect(han(learned.get(term)?.[0]?.entryId)).toBe(expected);
    expect(han(plain.get(term)?.[0]?.entryId)).not.toBe(expected);
  });

  test.each([
    ['辭職', '辭職'], // 原本先列「失業」
    ['建議', '建議'],
  ])('詞目和華語詞寫法相同的，例句用過一次就先列：%s', (term, expected) => {
    expect(han(learned.get(term)?.[0]?.entryId)).toBe(expected);
    expect(han(plain.get(term)?.[0]?.entryId)).not.toBe(expected);
  });

  test.each([
    ['很多', '十'], // 「很多」的例句裡剛好有「十」的只有兩句
    ['慘', '忝'],
  ])('寫法不同的要三句：「%s」不會因為兩句就先列「%s」', (term, other) => {
    expect(han(learned.get(term)?.[0]?.entryId)).not.toBe(other);
    expect(learned.get(term)).toEqual(plain.get(term));
  });

  test('寫法與讀音都相同的詞條分不出是哪一個，都算佐證：「又」「再」先列「閣」', () => {
    for (const term of ['又', '再']) expect(han(learned.get(term)?.[0]?.entryId), term).toBe('閣');
  });

  test('寫法相同、讀音不同的詞條，例句常唸的先列', () => {
    expect(tl(plain.get('沒有')?.[0]?.entryId)).toBe('bû');
    expect(tl(learned.get('沒有')?.[0]?.entryId)).toBe('bô');
  });

  test('「詞彙比較」調查過的華語詞照腔調數，不看例句', () => {
    let surveyed = 0;
    for (const [term, list] of plain) {
      if (!list.some((t) => t.dialects > 0)) continue;
      surveyed++;
      expect(learned.get(term), term).toEqual(list);
    }
    expect(surveyed).toBeGreaterThan(900);
  });

  test('只在同一種之內移動：對應華語仍然在釋義的短語前面', () => {
    const rank = { gloss: 0, common: 0, usage: 0, def: 1, local: 2, char: 3 };
    for (const [term, list] of learned) {
      const ranks = list.map((t) => rank[t.kind]);
      expect(ranks, term).toEqual([...ranks].sort((a, b) => a - b));
      expect(list.map((t) => t.seq)).toEqual(list.map((_, i) => i + 1));
    }
  });

  test('沒有多出或少掉連結，只多了補進來的那幾條', () => {
    for (const [term, list] of learned) {
      const before = (plain.get(term) ?? []).map((t) => t.entryId).sort((a, b) => a - b);
      const after = list.filter((t) => t.kind !== 'usage').map((t) => t.entryId);
      expect(
        after.sort((a, b) => a - b),
        term,
      ).toEqual(before);
    }
    expect(learned.size).toBe(plain.size);
  });
});

test('對應華語只是包含這個華語詞、但例句多半用它的詞條，補在最前面', () => {
  const added = [...learned].flatMap(([term, list]) =>
    list.filter((t) => t.kind === 'usage').map((t) => `${term}→${han(t.entryId)}`),
  );
  // 官方檔更新後這份清單可能會變，變了要逐條看過
  expect(added.sort()).toEqual(
    [
      '不然→無',
      '全家→規家伙仔',
      '古→古早',
      '姑表→姑表',
      '孩子→囡仔',
      '小孩→囡仔',
      '年糕→甜粿',
      '忙→無閒',
      '整→規',
      '沒→無',
      '灰心→失志',
      '睡→睏',
      '竟→煞',
      '還沒→猶未',
    ].sort(),
  );
  for (const term of ['小孩', '還沒', '睡']) expect(learned.get(term)?.[0]?.kind, term).toBe('usage');
});

test('考卷：例句一半統計、另一半考，第一名就是那一句用的詞條的比例', () => {
  const { plain: before, learned: after } = usageExam(source.moe, source.gloss);
  const rate = ([hits, times]: readonly number[]) => (hits ?? 0) / (times ?? 1);
  expect(after[1]).toBeGreaterThan(100_000);
  // 2026-12-31 量到 41.4% → 50.3%
  expect(rate(before)).toBeLessThan(0.42);
  expect(rate(after)).toBeGreaterThanOrEqual(0.5);
});
