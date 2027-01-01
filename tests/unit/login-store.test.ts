/** 登入到一半的狀態只能用一次，同時送出很多次也一樣。 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, expect, test } from 'vitest';
import { type KvNamespace, LoginStore } from '../../src/account/login-store.ts';
import { d1 } from '../support/d1.ts';

const unused = {} as KvNamespace;
let sqlite: DatabaseSync;
let store: LoginStore;

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync('migrations/0001_accounts.sql', 'utf8'));
  // 每次往返都要時間，很多個請求才會同時讀到同一列
  store = new LoginStore(unused, d1(sqlite, 5));
});

test('同意頁的狀態同時讀很多次，只有一次讀得到', async () => {
  await store.put('transaction:a', 'sealed', { expirationTtl: 600 });
  const seen = await Promise.all(Array.from({ length: 50 }, () => store.get('transaction:a')));
  expect(seen.filter((value) => value !== null)).toEqual(['sealed']);
});

test('過期的狀態讀不到；登記過的工具可以一直讀，不含聯絡人', async () => {
  await store.put('transaction:b', 'sealed', { expirationTtl: -1 });
  expect(await store.get('transaction:b')).toBeNull();
  const client = { clientId: 'x', clientName: '工具', contacts: ['someone@example.com'] };
  await store.put('client:x', JSON.stringify(client));
  for (let i = 0; i < 2; i++) {
    expect(await store.get('client:x', { type: 'json' })).toEqual({ clientId: 'x', clientName: '工具' });
  }
});
