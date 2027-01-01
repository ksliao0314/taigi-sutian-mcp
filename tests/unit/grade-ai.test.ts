/** AI 實測的題目與評分（scripts/grade-ai.ts）。 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { grade, parseAnswers, prompts, type Task } from '../../scripts/grade-ai.ts';
import { parseText } from '../../src/core/subtitle.ts';

const tasks = JSON.parse(readFileSync('tests/ai/tasks.json', 'utf8')) as Task[];
const task = (more: Partial<Task>): Task => ({
  id: 'X1',
  group: '測試',
  prompt: '',
  must: [],
  must_not: [],
  note: '',
  ...more,
});

test('題目：編號不重複，每一題都有要核對的內容，十組各四題，另一組是兩份字幕檔', () => {
  expect(new Set(tasks.map((t) => t.id)).size).toBe(tasks.length);
  for (const t of tasks) {
    expect(t.prompt.trim(), t.id).not.toBe('');
    expect(t.must.length + (t.must_lines?.length ?? 0), t.id).toBeGreaterThan(0);
    expect(
      t.must.flat().every((word) => word.trim() !== ''),
      t.id,
    ).toBe(true);
  }
  const sizes = [...Map.groupBy(tasks, (t) => t.group).values()].map((list) => list.length);
  expect(sizes).toEqual([4, 4, 4, 4, 4, 4, 4, 4, 2, 4, 4]);
});

test('字幕檔的題目：要改的那一句真的還沒改', () => {
  for (const { id, prompt, must_lines = [] } of tasks) {
    const cues = new Map(parseText(prompt, 'srt').lines.map(({ cue, chars }) => [cue, chars.join('')]));
    for (const [cue, word] of must_lines) {
      expect(cues.get(cue), `${id} 第 ${cue} 句`).toBeTruthy();
      expect(prompt, id).not.toContain(word);
    }
  }
});

test('要指對是第幾句：同一行裡有句數，也有正字', () => {
  const t = task({ must_lines: [[9, '歹勢']] });
  const ok = (answer: string) => grade(t, { answer, tools: '' }).ok;
  expect(ok('| 9 | 拍謝 | 歹勢 |')).toBe(true);
  expect(ok('第9句：拍謝 → 歹勢')).toBe(true);
  expect(ok('第 19 句：拍謝 → 歹勢')).toBe(false);
  expect(ok('第 9 句\n拍謝 → 歹勢')).toBe(false);
  expect(grade(t, undefined)).toMatchObject({ ok: false, found: 0, missing: ['第 9 句 歹勢'] });
});

test('每一組一份題目：不透露答案，說明回答的格式', () => {
  const all = prompts(tasks);
  expect([...all.keys()]).toEqual([...new Set(tasks.map((t) => t.group))]);
  for (const [group, text] of all) {
    const list = tasks.filter((t) => t.group === group);
    for (const t of list) expect(text).toContain(`【${t.id}】${t.prompt}`);
    expect(text).toContain(`=== ${list[0]?.id} ===`);
    expect(text).toContain(`=== ${list[0]?.id} 工具 ===`);
    expect(text).toContain('不要讀這台電腦上的檔案');
    for (const t of tasks) if (t.note) expect(text).not.toContain(t.note);
  }
});

test('把回答拆成一題一份；回答裡的程式碼區塊與空行照樣保留', () => {
  const answers = parseAnswers(
    [
      '前言不算',
      '=== A1 ===',
      '改好了：',
      '```',
      '1',
      '這件事你毋通亂講',
      '```',
      '',
      '=== A1 工具 ===',
      'mcp__x__taigi_check_text：1 次',
      '=== A2 ===',
      '沒有要改的',
      '=== A2 工具 ===',
      '無',
    ].join('\n'),
  );
  expect([...answers.keys()]).toEqual(['A1', 'A2']);
  expect(answers.get('A1')).toEqual({
    answer: '改好了：\n```\n1\n這件事你毋通亂講\n```',
    tools: 'mcp__x__taigi_check_text：1 次',
  });
  const repeated = parseAnswers('=== A1 ===\n毋通\n=== A1 工具 ===\n無\n=== A1 ===\n（見上）');
  expect(repeated.get('A1')).toEqual({ answer: '毋通\n（見上）', tools: '無' });
  expect(answers.get('A2')).toEqual({ answer: '沒有要改的', tools: '無' });
});

test('要出現的都出現才算對；陣列是其中一個出現就算', () => {
  const t = task({ must: ['毋通', ['開講', '話仙']] });
  expect(grade(t, { answer: '毋通，可以寫話仙', tools: '' })).toMatchObject({ ok: true, missing: [] });
  expect(grade(t, { answer: '毋通', tools: '' })).toMatchObject({ ok: false, missing: ['開講／話仙'] });
  expect(grade(t, { answer: '開講', tools: '' })).toMatchObject({ ok: false, missing: ['毋通'] });
});

test('不該出現的出現了就算錯', () => {
  const t = task({ must: ['歹勢'], must_not: ['西按怎'] });
  expect(grade(t, { answer: '歹勢，我們從西按怎麼去', tools: '' })).toMatchObject({
    ok: false,
    forbidden: ['西按怎'],
  });
});

test('拼音不分大小寫，組合字元寫法不同也算相同', () => {
  const t = task({ must: ['tsia̍h', 'pháinn-sè'] });
  const answer = 'Tsia̍h-pn̄g，PHÁINN-SÈ'.normalize('NFD');
  expect(grade(t, { answer, tools: '' }).ok).toBe(true);
});

test('有沒有查辭典：只認五個工具的名稱', () => {
  const t = task({ must: ['毋通'] });
  const tools =
    'mcp__x__taigi_lookup 2 次、mcp__x__taigi_lookup、taigi_convert；另外讀了 feedback_taigi_lyrics.md';
  expect(grade(t, { answer: '毋通', tools }).tools).toEqual(['taigi_lookup', 'taigi_convert']);
  expect(grade(t, { answer: '毋通', tools: '無' }).tools).toEqual([]);
});

test('沒有回答的題目算錯', () => {
  expect(grade(task({ must: ['毋通'] }), undefined)).toMatchObject({ answered: false, ok: false });
});
