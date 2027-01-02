/** 俗寫候選檔 variant-candidates.csv：同音、漢字不同，只供人工審閱（docs/02-data.md 第 5 節）。 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, inject, test } from 'vitest';
import { readCsv, writeCsv } from '../../scripts/lib/csv.ts';
import { searchKey, stripHanMarks } from '../../src/core/text.ts';
import { loadLexicon } from '../support/lexicon.ts';

const report = inject('report');
const rows = readCsv(readFileSync(join(dirname(inject('database')), 'variant-candidates.csv'), 'utf8'));
const lexicon = loadLexicon();

test('建置報告的筆數與檔案一致，意思相同的排在前面', () => {
  expect(report.variant_candidates).toEqual({ gloss: 643, definition: 143, none: 4_316 });
  const order = rows.map((r) => ['gloss', 'definition', 'none'].indexOf(r.shared_meaning ?? ''));
  expect(order).toHaveLength(643 + 143 + 4_316);
  expect(order).toEqual([...order].sort());
});

test('每一列的目標都是教育部詞目、讀音相符，而且還沒有收在異用字或俗寫對照表裡', () => {
  const wrong = rows.filter((r) => {
    const owner = lexicon.indexOf(Number(r.entry_id));
    if (owner === undefined) return true;
    const entry = lexicon.entry(owner);
    const variant = searchKey(r.variant ?? '');
    const targets = lexicon.variantOf(r.variant ?? '')?.targets ?? [];
    return (
      stripHanMarks(entry.han) !== r.target ||
      !entry.readings.some((x) => x.tl === r.target_tl) ||
      searchKey(entry.han) === variant ||
      lexicon.byHanVariant(r.variant ?? '').includes(owner) ||
      targets.some((t) => t.entryId === entry.id)
    );
  });
  expect(wrong).toEqual([]);
  expect(rows).toContainEqual(
    expect.objectContaining({ variant: '凊采', target: '凊彩', shared_meaning: 'gloss' }),
  );
});

test('沒有自動併入俗寫對照表', () => {
  const seed = readCsv(readFileSync('data/variants/seed.csv', 'utf8'));
  expect([...lexicon.variants.values()].map((v) => v.variant).sort()).toEqual(
    seed.map((r) => r.variant).sort(),
  );
});

test('CSV 寫出再讀回，內容不變', () => {
  const sample = [{ a: '一,二', b: '他說「"好"」', c: '第一行\n第二行', d: '' }];
  expect(readCsv(writeCsv(sample))).toEqual(sample);
  expect(writeCsv([])).toBe('');
});
