import { DatabaseSync } from 'node:sqlite';
import { expect, inject, test } from 'vitest';
import type { Sentence } from '../../scripts/lib/exam.ts';
import { exampleExam } from '../../scripts/lib/example-exam.ts';
import type { PinyinFile } from '../../src/core/hanzi.ts';
import type { LexiconFile } from '../../src/core/lexicon.ts';
import { readBuilt } from '../support/lexicon.ts';

/** 對照表沒有的借音寫法放進沒看過的例句，整段檢查找不找得到。0.3.5 是 1,000 句、誤報 318 處（docs/12-optimization.md 第八輪） */
test('沒看過的例句：換成借音寫法，第一個建議就是正字的句數；正字例句的誤報；只有拼音，換成漢字的句數', () => {
  const db = new DatabaseSync(inject('database'), { readOnly: true });
  const examples = db.prepare('SELECT han, tl FROM example ORDER BY id').all() as unknown as Sentence[];
  db.close();
  const { spelled, rows, falseAlarms, romanized } = exampleExam(
    readBuilt<LexiconFile>('lexicon.json'),
    readBuilt<PinyinFile>('hanzi-pinyin.json'),
    examples,
  );
  expect([spelled.reduce((a, b) => a + b, 0), rows[1]]).toEqual([1679, 280]);
  expect(spelled[0]).toBeGreaterThanOrEqual(1052);
  expect(rows[0]).toBeGreaterThanOrEqual(173);
  expect(falseAlarms).toBeLessThanOrEqual(322);
  // 只有拼音，換成漢字：0.3.6 是 168、66、291、110（docs/08-testing.md「只有拼音」）
  const whole = Object.values(romanized).map((r) => [r.sentences, r.whole]);
  expect(whole.map(([total]) => total)).toEqual([600, 600, 600, 600]);
  for (const [i, least] of [405, 283, 464, 367].entries())
    expect(whole[i]?.[1]).toBeGreaterThanOrEqual(least);
}, 90_000);
