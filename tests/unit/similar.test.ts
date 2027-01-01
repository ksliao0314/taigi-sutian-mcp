import { expect, test } from 'vitest';
import { gramWeights, pickSimilar } from '../../src/core/similar.ts';

const sentence = (han: string, mandarin: string | null) => ({ han, mandarin });

test('越少見的字組分數越高；沒有記錄的當成少見', () => {
  const weights = gramWeights('他不知道', new Map([['exm 知道', 900]]));
  expect([...weights.keys()]).toEqual(['他不', '不知', '知道']);
  expect(weights.get('不知')).toBeGreaterThan(weights.get('知道') ?? 0);
});

test('單字與標點沒有字組，什麼都不挑', () => {
  const weights = gramWeights('好！', new Map());
  expect(weights.size).toBe(0);
  expect(pickSimilar([sentence('好', '好！')], weights, 3)).toEqual([]);
});

test('同樣的字組多的先挑；一樣多時挑短的；一個都沒有的不挑', () => {
  const weights = gramWeights('不知道', new Map());
  const picked = pickSimilar(
    [
      sentence('無關', '今天天氣好'),
      sentence('只有一半', '我知道'),
      sentence('長的', '我真的是不知道這件事情'),
      sentence('短的', '我不知道'),
      sentence('沒有翻譯', null),
    ],
    weights,
    5,
  );
  expect(picked.map(({ han }) => han)).toEqual(['短的', '長的', '只有一半']);
});

test('前面已經有的部分不再搶前面，讓每一句補上不同的地方', () => {
  const weights = gramWeights('下雨帶雨傘', new Map());
  const picked = pickSimilar(
    [sentence('甲', '要帶雨傘'), sentence('乙', '記得帶雨傘去'), sentence('丙', '又下雨了')],
    weights,
    2,
  );
  expect(picked.map(({ han }) => han)).toEqual(['甲', '丙']);
});

test('台語完全相同的只列一次', () => {
  const weights = gramWeights('不知道', new Map());
  const picked = pickSimilar([sentence('毋知', '不知道'), sentence('毋知', '我不知道')], weights, 3);
  expect(picked).toHaveLength(1);
});
