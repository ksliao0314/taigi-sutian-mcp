/** 健康檢查：用真實的詞表與資料庫查一次，三種故障要分得出來。 */
import { afterAll, expect, inject, test } from 'vitest';
import { searchKey } from '../../src/core/text.ts';
import { checkHealth, type HealthDeps } from '../../src/health.ts';
import { SqlDictStore } from '../../src/store/sql-store.ts';
import type { DictStore, Entry } from '../../src/store/types.ts';
import { CountingRunner } from '../support/counting.ts';
import { loadLexicon } from '../support/lexicon.ts';

const runner = new CountingRunner(inject('database'));
const store = new SqlDictStore(runner);
const lexicon = loadLexicon();
const healthy: HealthDeps = { lexicon: () => lexicon, store, pingAccounts: async () => {} };
afterAll(() => runner.close());

const failing = () => {
  throw new Error('secret detail');
};
const withEntries = (getEntries: DictStore['getEntries']): HealthDeps['store'] => ({
  meta: () => store.meta(),
  getEntries,
});

test('一切正常時回報資料版本', async () => {
  expect(await checkHealth(healthy)).toEqual({ dataVersion: inject('report').data_version });
});

test('每一次都真的查資料庫，讀取的列數很少', async () => {
  await checkHealth(healthy);
  runner.reset();
  await checkHealth(healthy);
  expect(runner.roundTrips).toBe(1);
  expect(runner.rows).toBe(7);
});

test.each<[string, Partial<HealthDeps>, string]>([
  ['詞表載不起來', { lexicon: failing }, 'lexicon'],
  ['辭典資料庫查詢失敗', { store: withEntries(failing) }, 'dictionary'],
  ['辭典資料庫沒有那一筆', { store: withEntries(async () => []) }, 'dictionary'],
  [
    '辭典資料庫和詞表不是同一份資料',
    {
      store: withEntries(async (ids) =>
        (await store.getEntries(ids)).map((entry): Entry => ({ ...entry, han: '別的詞' })),
      ),
    },
    'dictionary',
  ],
  ['帳號資料庫不能用', { pingAccounts: failing }, 'accounts'],
])('%s', async (_name, broken, failed) => {
  expect(await checkHealth({ ...healthy, ...broken })).toEqual({ failed });
});

test('對照表每一列的正字都在資料庫裡，詞目相同（健康檢查拿第一列來查）', async () => {
  const targets = [...lexicon.variants.values()].flatMap((variant) => variant.targets);
  const entries = new Map(
    (await store.getEntries([...new Set(targets.map((t) => t.entryId))])).map((e) => [e.id, e]),
  );
  const wrong = targets.filter((t) => searchKey(entries.get(t.entryId)?.han ?? '') !== searchKey(t.han));
  expect(targets.length).toBeGreaterThan(400);
  expect(wrong).toEqual([]);
});
