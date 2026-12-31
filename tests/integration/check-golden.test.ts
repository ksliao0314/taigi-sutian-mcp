/** 正字檢查的題庫與誤報門檻（docs/08-testing.md「正字檢查」）。 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, inject, test } from 'vitest';
import { checkText, type Finding, type Mode } from '../../src/core/check.ts';
import type { Confidence } from '../../src/core/sound.ts';
import { parseText, type TextFormat } from '../../src/core/subtitle.ts';
import { readGolden } from '../support/golden.ts';
import { loadLexicon } from '../support/lexicon.ts';

const lexicon = loadLexicon();
const run = (text: string, mode: Mode, minConfidence: Confidence, format: TextFormat | 'auto' = 'plain') =>
  checkText(lexicon, parseText(text, format), { mode, minConfidence, customTerms: [] }).findings;
const suggested = (f: Finding) => f.suggestions[0]?.han;

interface Case {
  id: string;
  mode: Mode;
  format?: TextFormat;
  text: string;
  expect: {
    found: string;
    suggest: string;
    confidence?: Confidence;
    count?: number;
    cue?: number;
    line?: number;
  }[];
}

test.each(readGolden<Case>('check_text.jsonl'))('題庫 $id：$text', ({ mode, format, text, expect: want }) => {
  const findings = run(text, mode, mode === 'scan' ? 'medium' : 'low', format ?? 'auto');
  expect(findings.map((f) => f.found).sort()).toEqual(want.map((w) => w.found).sort());
  for (const { found, suggest, cue, line, ...rest } of want) {
    const finding = findings.find((f) => f.found === found);
    expect(finding && suggested(finding)).toBe(suggest);
    expect(finding).toMatchObject(rest);
    if (cue !== undefined) expect(finding?.occurrences[0]?.cue).toBe(cue);
    if (line !== undefined) expect(finding?.occurrences[0]?.line).toBe(line);
  }
});

test('對照表的每一列放進台語句子，都回報出對應的建議', () => {
  const missed = [...lexicon.variants.values()].filter(({ variant, targets }) => {
    const want = targets.map((t) => t.han).join('');
    return !run(`這個${variant}`, 'taigi', 'low').some((f) => f.found === variant && suggested(f) === want);
  });
  expect(lexicon.variants.size).toBe(494);
  expect(missed.map((v) => v.variant)).toEqual([]);
});

describe('誤報', () => {
  const db = new DatabaseSync(inject('database'), { readOnly: true });
  const column = (sql: string) =>
    db
      .prepare(sql)
      .all()
      .map((row) => String(row.text));
  const mandarin = [
    ...column('SELECT mandarin AS text FROM example WHERE mandarin IS NOT NULL'),
    ...column('SELECT definition AS text FROM sense'),
  ];
  const taigi = column('SELECT han AS text FROM example');
  db.close();

  /** 各信心等級共回報幾處 */
  const tally = (texts: readonly string[], mode: Mode) => {
    const counts = { high: 0, medium: 0, low: 0 };
    for (const text of texts) for (const f of run(text, mode, 'low')) counts[f.confidence] += f.count;
    return counts;
  };

  test('華語文字 41,205 句，scan 模式：high 是 0', () => {
    expect(mandarin).toHaveLength(41_205);
    // low 沒有門檻，只記錄基線：多半是解釋日語借詞的句子（運將、歐巴桑），
    // 其中一處是「合作夥伴」的「作夥」，華語斷詞把它從 high 降下來
    expect(tally(mandarin, 'scan')).toEqual({ high: 0, medium: 1, low: 191 });
  });

  test('正字例句 17,907 句，scan 模式：high、medium 都是 0', () => {
    expect(taigi).toHaveLength(17_907);
    const { high, medium, low } = tally(taigi, 'scan');
    expect({ high, medium }).toEqual({ high: 0, medium: 0 });
    // 對照表的寫法本身也是詞的（尪仔、青菜、郎）；異用字清單不可以再增加
    expect(low).toBeLessThanOrEqual(64);
  });

  test.each([
    ['scan', 10],
    ['taigi', 3],
  ] as const)('%s 模式：整段不換行，花的時間不超過有換行的 %i 倍', { timeout: 60_000 }, (mode, times) => {
    // 曾經每碰到一個候選就把整行重算一次，三十萬字不換行會跑十幾秒，等於可以拖垮伺服器
    const texts = mandarin.slice(0, 10_000);
    const time = (text: string) => {
      const start = performance.now();
      run(text, mode, 'low');
      return performance.now() - start;
    };
    time(texts.join('\n'));
    const apart = Math.min(time(texts.join('\n')), time(texts.join('\n')));
    const together = Math.min(time(texts.join('')), time(texts.join('')));
    expect(together / apart).toBeLessThan(times);
  });

  test('正字例句，taigi 模式：不超過逐筆看過的數量', () => {
    const { high, medium, low } = tally(taigi, 'taigi');
    expect(high).toBe(0);
    expect(medium).toBeLessThanOrEqual(10);
    expect(low).toBeLessThanOrEqual(20);
  });
});
