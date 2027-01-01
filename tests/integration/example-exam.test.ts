import { DatabaseSync } from 'node:sqlite';
import { expect, inject, test } from 'vitest';
import { exampleExam } from '../../scripts/lib/example-exam.ts';
import type { PinyinFile } from '../../src/core/hanzi.ts';
import type { LexiconFile } from '../../src/core/lexicon.ts';
import { readBuilt } from '../support/lexicon.ts';

/** 對照表沒有的借音寫法放進沒看過的例句，整段檢查找不找得到。0.3.5 是 1,000 句、誤報 318 處（docs/12-optimization.md 第八輪） */
test('沒看過的例句換成借音寫法：第一個建議就是正字的句數，與正字例句的誤報', () => {
  const db = new DatabaseSync(inject('database'), { readOnly: true });
  const examples = db.prepare('SELECT han FROM example ORDER BY id').all() as { han: string }[];
  db.close();
  const { spelled, rows, falseAlarms, doubts } = exampleExam(
    readBuilt<LexiconFile>('lexicon.json'),
    readBuilt<PinyinFile>('hanzi-pinyin.json'),
    examples.map(({ han }) => han),
  );
  expect([spelled.reduce((a, b) => a + b, 0), rows[1]]).toEqual([1679, 280]);
  expect(spelled[0]).toBeGreaterThanOrEqual(1052);
  expect(rows[0]).toBeGreaterThanOrEqual(173);
  expect(falseAlarms).toBeLessThanOrEqual(322);
  // 不當成建議、只提醒「把握不夠」的
  expect(doubts[0]).toBeGreaterThanOrEqual(109);
  expect(doubts[1]).toBeLessThanOrEqual(291);
}, 60_000);
