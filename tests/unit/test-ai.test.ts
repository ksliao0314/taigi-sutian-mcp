/** AI 實測重複很多輪的紀錄與統計（scripts/test-ai.ts）。作答本身要用到 AI 的額度，不在自動測試裡。 */
import { describe, expect, test } from 'vitest';
import type { Task } from '../../scripts/grade-ai.ts';
import { readSession, type Session, summarize } from '../../scripts/test-ai.ts';

const line = (event: unknown) => JSON.stringify(event);
const use = (...names: string[]) =>
  line({ type: 'assistant', message: { content: names.map((name) => ({ type: 'tool_use', name })) } });
const done = (result: string, more = {}) => line({ type: 'result', subtype: 'success', result, ...more });

describe('讀一次作答的紀錄', () => {
  test('取最後的回答，工具照實際呼叫的次數算', () => {
    const log = [
      line({ type: 'system', subtype: 'init' }),
      use('ToolSearch', 'mcp__taigi__taigi_lookup'),
      use('mcp__taigi__taigi_lookup', 'mcp__taigi__taigi_sound_match'),
      done('=== A1 ===\n毋通\n=== A1 工具 ===\n無', { duration_ms: 1_500, usage: { output_tokens: 20 } }),
      '',
    ].join('\n');
    const session = readSession(log);
    expect(session?.answers.get('A1')?.answer).toBe('毋通');
    expect(Object.fromEntries(session?.calls ?? [])).toEqual({ lookup: 2, sound_match: 1 });
    expect(session).toMatchObject({ seconds: 1.5, written: 20 });
  });

  test('送給工具的字數：文字參數加起來，選項也算', () => {
    const input = { text: '這件事母湯', mode: 'scan', max_findings: 5 };
    const part = { type: 'tool_use', name: 'mcp__taigi__taigi_check_text', input };
    const log = [line({ type: 'assistant', message: { content: [part, part] } }), done('好')].join('\n');
    expect(Object.fromEntries(readSession(log)?.sent ?? [])).toEqual({ check_text: 18 });
  });

  test.each([
    ['中斷，最後一行沒寫完', `${use('mcp__taigi__taigi_lookup')}\n{"type":"res`],
    ['出錯', done('額度用完', { is_error: true })],
    ['沒有內容', done('')],
  ])('沒有順利結束的不算：%s', (_, log) => {
    expect(readSession(log)).toBeNull();
  });
});

test('統計：每一輪答對幾題、平均、標準差、每一題答對幾輪、平均每輪呼叫幾次', () => {
  const task = (id: string, must: string): Task => ({
    id,
    group: '測試',
    prompt: '',
    must: [must],
    must_not: [],
    note: '',
  });
  const session = (answers: Record<string, string>, lookups: number): Session => ({
    answers: new Map(Object.entries(answers).map(([id, answer]) => [id, { answer, tools: '' }])),
    calls: new Map([['lookup', lookups]]),
    sent: new Map([['lookup', lookups * 10]]),
    seconds: lookups,
    written: 0,
  });
  const { scores, mean, deviation, passed, calls, sent, seconds } = summarize(
    [task('A1', '毋通'), task('B1', '歹勢')],
    [[session({ A1: '毋通' }, 1), session({ B1: '歹勢' }, 2)], [session({ A1: '毋通', B1: '拍謝' }, 3)]],
  );
  expect(scores).toEqual([2, 1]);
  expect(mean).toBe(1.5);
  expect(deviation).toBeCloseTo(Math.SQRT1_2);
  expect(Object.fromEntries(passed)).toEqual({ A1: 2, B1: 1 });
  expect(calls.get('lookup')).toBe(3);
  expect(sent.get('lookup')).toBe(30);
  expect(seconds).toBe(3);
});
