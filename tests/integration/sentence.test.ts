/** 用整句華語找台語：拿資料庫裡沒有的句子來考（docs/08-testing.md 第 3 節、scripts/sentence-exam.ts）。 */
import { expect, test } from 'vitest';
import { examine, type Kind } from '../../scripts/sentence-exam.ts';

/** 需要的詞至少給了幾成；0.3.4 是短句五成、整句不到兩成 */
const FLOOR: Record<Kind, number> = { 短句: 0.75, 整句: 0.73 };

test('沒看過的句子，回答裡有那句台語需要的詞', { timeout: 180_000 }, async () => {
  const scores = await examine(0);
  for (const [kind, { questions, nothing, words, given }] of Object.entries(scores)) {
    console.info(`${kind} ${questions} 題：需要的詞有給 ${given}／${words}，沒有結果 ${nothing} 題`);
    expect(given / words, kind).toBeGreaterThanOrEqual(FLOOR[kind as Kind]);
  }
  // 整句話幾乎不會什麼都找不到
  expect(scores.整句.nothing / scores.整句.questions).toBeLessThanOrEqual(0.01);
});
