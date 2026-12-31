/**
 * 語料考卷的算法（scripts/lib/exam.ts）。語料不在版本庫裡，這裡拿辭典例句當句子來驗。
 * 規格：docs/08-testing.md 第 7 節。
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, inject, test } from 'vitest';
import { annotated, quarter, reported, type Sentence } from '../../scripts/lib/exam.ts';
import { loadLexicon } from '../support/lexicon.ts';

const lexicon = loadLexicon();

describe('把正確的句子當考卷', () => {
  const db = new DatabaseSync(inject('database'), { readOnly: true });
  const examples = db.prepare('SELECT han, tl FROM example ORDER BY id').all() as unknown as Sentence[];
  db.close();
  const some = examples.slice(0, 500);

  test('固定的四分之一：同一句永遠分在同一份，四份差不多大', () => {
    const sizes = [0, 0, 0, 0];
    for (const { han } of examples) sizes[quarter(han)] = (sizes[quarter(han)] ?? 0) + 1;
    expect(sizes.reduce((sum, n) => sum + n, 0)).toBe(examples.length);
    for (const size of sizes) expect(Math.abs(size / examples.length - 0.25)).toBeLessThan(0.02);
    expect(quarter(some[0]?.han ?? '')).toBe(quarter(some[0]?.han ?? ''));
  });

  test('回報數：正字例句在 scan 模式沒有 high 與 medium，加一句借音字就多一處', () => {
    const clean = reported(lexicon, some, 'scan');
    expect([clean.high, clean.medium]).toEqual([0, 0]);
    const more = reported(lexicon, [...some, { han: '你母湯按呢做', tl: '' }], 'scan');
    expect(more.high + more.medium).toBe(1);
    expect(more.sentences).toBe(clean.sentences + 1);
  });

  test('標音：和例句的臺羅逐音節比，夾羅馬字或對不齊的句子不算', () => {
    const all = annotated(lexicon, some);
    expect(all.sentences).toBeLessThanOrEqual(some.length);
    expect(all.same).toBeLessThanOrEqual(all.sentences);
    expect(all.right / all.syllables).toBeGreaterThan(0.95);
    const first = some[0] ?? { han: '', tl: '' };
    expect(annotated(lexicon, [first]).sentences).toBe(1);
    // 漢字欄夾羅馬字的句子不算
    expect(annotated(lexicon, [{ han: `${first.han}ABC`, tl: first.tl }]).sentences).toBe(0);
    // 音節數對不齊的句子不算
    expect(annotated(lexicon, [{ han: first.han, tl: `${first.tl} tsi̍t` }]).sentences).toBe(0);
  });
});
