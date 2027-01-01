/**
 * 對照表沒收的寫法：只量、不收（docs/08-testing.md「沒看過的寫法」、P53）。
 * 這裡的數字是基線，不是門檻：變差要查原因，變好就把數字往上改。
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, inject, test } from 'vitest';
import { checkText } from '../../src/core/check.ts';
import { readSoundInput, soundMatch } from '../../src/core/sound.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { searchText } from '../../src/core/text.ts';
import { type Expected, rankOf, readGolden, topRate } from '../support/golden.ts';
import { loadLexicon } from '../support/lexicon.ts';

const lexicon = loadLexicon();
const cases = readGolden<{ q: string; expect: Expected[] }>('sound_match_unseen.hanzi.jsonl');
const hints = new Map(
  readGolden<{ q: string; hint: string }>('sound_match_unseen.hints.jsonl').map((h) => [h.q, h.hint]),
);
const single = cases.filter((c) => c.expect.length === 1);
const several = cases.filter((c) => c.expect.length > 1);

// 擴充詞庫的對應，和工具一樣帶入（src/mcp/linked.ts）
const db = new DatabaseSync(inject('database'), { readOnly: true });
const links = db.prepare(
  "SELECT DISTINCT moe_entry_id AS id FROM ext_entry WHERE mandarin_key = ? AND moe_entry_id IS NOT NULL AND source_id != 'moe-terms'",
);

const match = (q: string, hint: string) => {
  const input = readSoundInput(lexicon, q);
  if (!('text' in input)) throw new Error(q);
  const linked = links.all(searchText(q)).flatMap(({ id }) => lexicon.indexOf(Number(id)) ?? []);
  return soundMatch(lexicon, input, { limit: 10, hint, segment: true, linked });
};

test('題庫：85 題，都不在對照表裡，每題都有意思提示', () => {
  expect([single.length, several.length]).toEqual([74, 11]);
  // 收進對照表的寫法就不算沒看過，要從這個題庫拿掉
  expect(cases.filter((c) => lexicon.variants.has(c.q)).map((c) => c.q)).toEqual([]);
  expect(cases.filter((c) => !hints.get(c.q)).map((c) => c.q)).toEqual([]);
});

describe('以音找字', () => {
  const ranks = (hinted: boolean) =>
    single.map((c) =>
      rankOf(lexicon, match(c.q, hinted ? (hints.get(c.q) ?? '') : '').candidates, c.expect[0] as Expected),
    );
  const rates = (hinted: boolean) => {
    const found = ranks(hinted);
    return [1, 5, 10].map((k) => Math.floor(topRate(found, k)));
  };

  test('單一詞，沒有提示：前 1、5、10 名', () => {
    expect(rates(false)).toEqual([77, 97, 98]);
  });

  test('單一詞，有提示：前 1、5、10 名', () => {
    expect(rates(true)).toEqual([90, 100, 100]);
  });

  test('多詞：切對幾題、每個詞都在前 5 名的幾題', () => {
    let boundaries = 0;
    let allInTopFive = 0;
    for (const { q, expect: words } of several) {
      const chunks = match(q, hints.get(q) ?? '').segments ?? [];
      if (chunks.length !== words.length) continue;
      if (!words.every((w, i) => chunks[i]?.syllables === w.tl.split(/-+/).length)) continue;
      boundaries++;
      if (words.every((w, i) => rankOf(lexicon, chunks[i]?.candidates ?? [], w) <= 5)) allInTopFive++;
    }
    expect([boundaries, allInTopFive]).toEqual([11, 7]);
  });
});

/** 放進句子「伊講○○」，用 taigi 模式檢查，信心不設下限 */
test('整段檢查：建議正確、有標出來但建議不同、完全沒標', () => {
  let correct = 0;
  let partial = 0;
  for (const { q, expect: words } of cases) {
    const want = words.map((w) => w.han).join('');
    const { findings } = checkText(lexicon, parseText(`伊講${q}`, 'plain'), {
      mode: 'taigi',
      minConfidence: 'low',
      customTerms: [],
    });
    const inside = findings.filter((f) => q.includes(f.found));
    if (inside.some((f) => f.found === q && f.suggestions.some((s) => s.han === want))) correct++;
    else if (inside.length > 0) partial++;
  }
  expect([correct, partial, cases.length - correct - partial]).toEqual([30, 21, 34]);
});
