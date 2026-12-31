/** 匿名次數：只有工具名稱、結果、錯誤類型、輸入長度與耗時的區間。 */
import { expect, inject, test, vi } from 'vitest';
import type { ToolEvent } from '../../src/mcp/tool.ts';
import { SqlDictStore } from '../../src/store/sql-store.ts';
import { openSqliteStore } from '../../src/store/sqlite.ts';
import { connectTo } from '../support/client.ts';

test('成功與參數錯誤各計一次，不含任何內容', async () => {
  const events: ToolEvent[] = [];
  const { call, close } = await connectTo(openSqliteStore(inject('database')), {
    record: (event) => events.push(event),
  });
  await call('taigi_lookup', { query: '毋通' });
  await call('taigi_check_text', { text: '今天天氣很好\n'.repeat(500) });
  await call('taigi_lookup', { query: '' });
  await call('taigi_lookup', { query: '毋通', secret: '秘密' });
  await call('taigi_sound_match', { query: '？？' });
  await close();
  const time = expect.stringMatching(/^(<=(10|30|100|300|1000|3000)|>3000)$/);
  expect(events).toEqual([
    { tool: 'taigi_lookup', outcome: 'ok', error: '', size: '<=10', time },
    { tool: 'taigi_check_text', outcome: 'ok', error: '', size: '<=10000', time },
    { tool: 'taigi_lookup', outcome: 'invalid', error: '', size: '', time: '' },
    { tool: 'taigi_lookup', outcome: 'invalid', error: '', size: '', time: '' },
    { tool: 'taigi_sound_match', outcome: 'invalid', error: '', size: '<=10', time },
  ]);
});

test('內部錯誤只記類型；耗時只記區間', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const events: ToolEvent[] = [];
  const store = new SqlDictStore({
    batch: async () => {
      vi.setSystemTime(Date.now() + 250);
      throw new TypeError('毋通 secret_table');
    },
  });
  const { call, close } = await connectTo(store, { record: (event) => events.push(event) });
  await call('taigi_lookup', { query: '毋通' });
  await close();
  log.mockRestore();
  vi.useRealTimers();
  expect(events).toEqual([
    { tool: 'taigi_lookup', outcome: 'error', error: 'TypeError', size: '<=10', time: '<=300' },
  ]);
});
