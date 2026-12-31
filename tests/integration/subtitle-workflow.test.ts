/**
 * M2 完成的定義：照技能檔（skills/taigi-subtitle）校對一份華語夾台語的字幕。
 * 字幕是自行編寫的，不是真實節目；故意放了會撞字的華語句子（三小時、金價、青菜）。
 */
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, test } from 'vitest';
import { parseText } from '../../src/core/subtitle.ts';
import { connect } from '../support/client.ts';

const { client, call, close } = await connect();
afterAll(close);
const text = readFileSync('tests/fixtures/mixed.srt', 'utf8');
/** 含台語的句子；其餘都是純華語 */
const TAIGI_CUES = new Set([3, 5, 6, 8, 9, 10, 12, 14, 15]);
/** 字幕裡對照表有收的俗寫：寫法、正字、第幾句 */
const PLANTED: [string, string, number][] = [
  ['母湯', '毋通', 3],
  ['拍謝', '歹勢', 5],
  ['三小', '啥潲', 6],
  ['青菜', '凊彩', 8],
  ['凍蒜', '當選', 9],
  ['阿嬤', '阿媽', 10],
  ['金拍謝', '真歹勢', 12],
  ['靠北', '哭爸', 15],
  ['靠腰', '哭枵', 15],
];

interface Finding {
  found: string;
  confidence: string;
  suggestions: { han: string }[];
  occurrences: { cue: number | null; line: number }[];
}

describe('照技能檔的步驟', () => {
  test('第一輪：純華語的句子沒有 high 或 medium 的誤報', async () => {
    const { data } = await call('taigi_check_text', { text });
    expect(data).toMatchObject({ format: 'srt', stats: { cues: 16 } });
    const cues = data.findings.flatMap((f: Finding) => f.occurrences.map((o) => o.cue));
    expect(cues.length).toBeGreaterThan(0);
    for (const cue of cues) expect(TAIGI_CUES).toContain(cue);
  });

  test('加上第二輪（台語句子用 taigi 模式）：對照表收錄的寫法全部找到', async () => {
    const first = await call('taigi_check_text', { text });
    const lines = parseText(text, 'srt').lines.filter((l) => TAIGI_CUES.has(l.cue ?? 0));
    const second = await call('taigi_check_text', {
      text: lines.map((l) => l.chars.join('')).join('\n'),
      mode: 'taigi',
    });
    const found = new Set<string>();
    const add = (f: Finding, cue: number | null | undefined) => {
      for (const s of f.suggestions) found.add(`${f.found} ${s.han} ${cue}`);
    };
    for (const f of first.data.findings) for (const o of f.occurrences) add(f, o.cue);
    for (const f of second.data.findings) for (const o of f.occurrences) add(f, lines[o.line - 1]?.cue);
    for (const [variant, target, cue] of PLANTED) expect(found).toContain(`${variant} ${target} ${cue}`);
  });

  test('對照表沒收的借音字，用以音找字加提示查得到', async () => {
    const { data } = await call('taigi_sound_match', { query: '謀災', hint: '不知道' });
    expect(data.candidates[0].han).toBe('毋知');
  });
});

test('技能檔的回報網址指向收俗寫的表單，表單檔存在', () => {
  const skill = readFileSync('skills/taigi-subtitle/SKILL.md', 'utf8');
  const [, repo, template] =
    skill.match(/github\.com\/([\w-]+\/[\w-]+)\/issues\/new\?template=([\w.-]+)/) ?? [];
  expect(readFileSync('.github/workflows/monitor.yml', 'utf8')).toContain(`github.repository == '${repo}'`);
  expect(readFileSync(`.github/ISSUE_TEMPLATE/${template}`, 'utf8')).toContain('俗寫');
});

test('技能檔提到的工具與參數都存在', async () => {
  const skill = readFileSync('skills/taigi-subtitle/SKILL.md', 'utf8');
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const name of skill.match(/taigi_\w+/g) ?? []) expect(names).toContain(name);
  const parameters = new Set(tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {})));
  for (const p of ['custom_terms', 'mode', 'hint', 'scope', 'text']) {
    expect(skill).toContain(`\`${p}\``);
    expect(parameters).toContain(p);
  }
});
