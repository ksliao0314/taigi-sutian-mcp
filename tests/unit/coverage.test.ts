/** 用法總考和基線比較：哪些算退步（docs/14-coverage.md 第 3 節） */
import { expect, test } from 'vitest';
import { regressions } from '../../scripts/coverage-exam.ts';

test('退步超過一題、而且超過半個百分點才算', () => {
  const before = {
    查詞: { 找得到: [200, 400] as [number, number], 第一名: [9000, 10000] as [number, number] },
  };
  const after = (found: number, first: number) => ({
    查詞: { 找得到: [found, 400] as [number, number], 第一名: [first, 10000] as [number, number] },
  });
  expect(regressions(before, after(200, 9000))).toEqual([]);
  expect(regressions(before, after(199, 8960))).toEqual([]);
  expect(regressions(before, after(197, 9000))).toEqual(['查詞／找得到：50.0% → 49.3%']);
  expect(regressions(before, after(210, 8900))).toEqual(['查詞／第一名：90.0% → 89.0%']);
  expect(regressions(before, {})).toHaveLength(2);
});
