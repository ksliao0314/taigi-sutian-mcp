import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { loadMoe } from '../../scripts/adapters/moe.ts';
import type { MoeData } from '../../scripts/adapters/types.ts';
import { loadVariants } from '../../scripts/adapters/variants.ts';
import { build } from '../../scripts/build-data.ts';
import { hanKey } from '../../src/core/text.ts';
import { keyTonal, parseWord } from '../../src/core/tl.ts';
import { loadLexicon } from '../support/lexicon.ts';

const SEED = readFileSync('data/variants/seed.csv', 'utf8');
const [HEADER = ''] = SEED.split(/\r?\n/);

let moe: MoeData;
beforeAll(() => {
  moe = loadMoe(readFileSync('data/sources/moe-official/kautian.ods'));
});

describe('俗寫對照表的檢查', () => {
  test('490 列全部對得上教育部詞目與讀音', () => {
    const { variants, problems } = loadVariants(SEED, moe.entries);
    expect(problems).toEqual([]);
    expect(variants).toHaveLength(490);
    for (const v of variants) {
      for (const t of v.targets) {
        const readings = moe.entries.get(t.entryId)?.readings.map((r) => r.keyTonal) ?? [];
        expect(readings, v.variant).toContain(keyTonal(parseWord(t.tl, { acceptPoj: false }) ?? []));
      }
    }
  });

  test('同字同音的詞條不只一個時，選的是人看過的那一個', () => {
    const { variants } = loadVariants(SEED, moe.entries);
    const chosen: Record<string, number> = {};
    for (const { han, tl, entryId } of variants.flatMap((v) => v.targets)) {
      const key = keyTonal(parseWord(tl, { acceptPoj: false }) ?? []);
      const same = [...moe.entries.values()].filter(
        (e) => e.hanKey === hanKey(han) && e.readings.some((r) => r.keyTonal === key),
      );
      if (same.length > 1) chosen[han] = entryId;
    }
    // 對照表多了新的同字同音時這裡會失敗：看過釋義、確定選對，再加進來
    expect(chosen).toEqual({
      某: 5067, // 妻子；另一個是單字不成詞者
      焦: 8565, // 乾；另一個是姓氏
      翁: 6486, // 丈夫；另一個是姓氏
      閣: 10907, // 又、再；另一個 10906 是樓房
      跤: 13605, // 計算皮箱等物的單位；另一個 10059 是腿、足
      的: 4370, // 詞尾，用來稱呼某種身份的人；另一個 4371 是所有格
      練: 11281, // 反覆學習；另一個是姓氏
    });
  });

  test.each([
    ['不是詞目', '甲乙,母湯丙,bó-thng-piánn,homophone,1,0,', '不是教育部詞目'],
    ['讀音不符', '母湯,毋通,m̄-khì,homophone,1,0,', '讀音不符'],
    ['拼音無法解析', '母湯,毋通,xyz,homophone,1,0,', '拼音無法解析'],
    ['成分數不同', '金拍謝,真+歹勢,tsin,homophone,1,0,', '成分數不同'],
    ['旗標不合法', '母湯,毋通,m̄-thang,homophone,yes,0,', '必須是 0 或 1'],
    ['類型不合法', '母湯,毋通,m̄-thang,sound,1,0,', 'type 不合法'],
    ['與正字相同', '毋通,毋通,m̄-thang,homophone,1,0,', '相同'],
  ])('%s', (_, row, message) => {
    const { variants, problems } = loadVariants(`${HEADER}\n${row}\n`, moe.entries);
    expect(variants).toEqual([]);
    expect(problems.join()).toContain(message);
  });

  test('重複的俗寫', () => {
    const row = '母湯,毋通,m̄-thang,homophone,1,0,';
    const { problems } = loadVariants(`${HEADER}\n${row}\n${row}\n`, moe.entries);
    expect(problems.join()).toContain('重複');
  });
});

describe('對照表有錯時不產出資料', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taigi-variants-'));
  afterAll(() => rmSync(dir, { recursive: true }));

  test('多一列對不上的，建置就失敗', () => {
    const variantsFile = join(dir, 'seed.csv');
    writeFileSync(variantsFile, `${SEED.trimEnd()}\n測試錯列,毋通,m̄-khì,homophone,1,0,\n`);
    expect(() =>
      build({ outDir: dir, includeMandarinGloss: false, includeExtended: false, variantsFile }),
    ).toThrow('測試錯列');
  });
});

test('資料庫與記憶體詞表裡的對照表一致', () => {
  const lexicon = loadLexicon();
  const db = new DatabaseSync(inject('database'), { readOnly: true });
  const rows = db
    .prepare(
      `SELECT v.variant, v.scan_safe, v.also_mandarin, group_concat(t.han, '+' ORDER BY t.seq) AS target
       FROM variant v JOIN variant_target t ON t.variant_id = v.id
       GROUP BY v.id`,
    )
    .all();
  expect(rows).toHaveLength(490);
  expect(lexicon.variants.size).toBe(490);
  for (const row of rows) {
    const v = lexicon.variants.get(String(row.variant));
    expect(v?.targets.map((t) => t.han).join('+')).toBe(row.target);
    for (const t of v?.targets ?? []) {
      expect(hanKey(lexicon.entry(lexicon.indexOf(t.entryId) ?? -1).han)).toBe(hanKey(t.han));
    }
    expect([v?.scanSafe, v?.alsoMandarin]).toEqual([row.scan_safe === 1, row.also_mandarin === 1]);
    expect(SEED).toContain(`\n${row.variant},${row.target},`);
  }
});
