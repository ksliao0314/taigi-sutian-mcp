/** 照辭典例句的佐證調整順序（scripts/lib/usage.ts）。 */
import { expect, test } from 'vitest';
import { mandarinWords, orderByUsage, USAGE } from '../../scripts/lib/usage.ts';
import { LongestMatch } from '../../src/core/longest.ts';

const rows = (...ids: number[]) => ids.map((entryId) => ({ entryId }));
const order = (
  ids: number[],
  counts: Record<number, number>,
  group: (id: number) => number = () => 0,
  least: (id: number) => number = () => 1,
) =>
  orderByUsage(
    rows(...ids),
    new Map(Object.entries(counts).map(([id, n]) => [Number(id), n])),
    (row) => group(row.entryId),
    (row) => least(row.entryId),
  ).map((row) => row.entryId);

test('沒有佐證時順序不變', () => {
  expect(order([1, 2, 3], {})).toEqual([1, 2, 3]);
});

test('有佐證的排到沒有佐證的前面', () => {
  expect(order([1, 2, 3], { 3: 1 })).toEqual([3, 1, 2]);
});

test(`佐證要到前一個的 ${USAGE.ahead} 倍才超過它，差一點的不動`, () => {
  expect(order([1, 2], { 1: 5, 2: 9 })).toEqual([1, 2]);
  expect(order([1, 2], { 1: 5, 2: 10 })).toEqual([2, 1]);
  // 超過了第二個，但不到第一個的兩倍：停在中間
  expect(order([1, 2, 3], { 1: 8, 2: 0, 3: 9 })).toEqual([1, 3, 2]);
});

test('只在同一組裡移動：佐證再多也不會超過前一組', () => {
  const group = (id: number) => (id <= 2 ? 0 : 1);
  expect(order([1, 2, 3, 4], { 4: 50, 2: 3 }, group)).toEqual([2, 1, 4, 3]);
});

test('後面加進來、但屬於前面那一組的，先回到自己的組再比佐證', () => {
  const group = (id: number) => (id === 2 ? 1 : 0);
  expect(order([1, 2, 3], { 1: 4, 3: 3 }, group)).toEqual([1, 3, 2]);
  expect(order([1, 2, 3], { 1: 4, 3: 8 }, group)).toEqual([3, 1, 2]);
});

test('佐證不到規定的句數就不動', () => {
  expect(order([1, 2], { 2: 2 }, undefined, () => 3)).toEqual([1, 2]);
  expect(order([1, 2], { 2: 3 }, undefined, () => 3)).toEqual([2, 1]);
});

test('每個詞條的句數下限可以不同；沒有往前移的，後面佐證比它少的也超不過它', () => {
  const least = (id: number) => (id === 3 ? 1 : 3);
  expect(order([1, 2, 3], { 3: 1 }, undefined, least)).toEqual([3, 1, 2]);
  expect(order([1, 2, 3], { 2: 2, 3: 1 }, undefined, least)).toEqual([1, 2, 3]);
});

test('華語翻譯切成查得到的華語詞，長的優先', () => {
  const known = new LongestMatch(new Set(['下雨', '下', '雨', '明天']));
  expect([...mandarinWords('明天會下雨，雨很大。', known)]).toEqual(['明天', '下雨', '雨']);
});
