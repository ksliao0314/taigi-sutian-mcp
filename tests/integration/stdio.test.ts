/** 本機進入點：以真正的子行程與 stdio 連線。 */
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { expect, inject, test } from 'vitest';

test('以 stdio 連線並呼叫工具', async () => {
  const client = new Client({ name: 'test', version: '0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/stdio.ts'],
      env: { TAIGI_DATABASE: inject('database') },
      stderr: 'ignore',
    }),
  );
  const text = async (name: string, args: Record<string, unknown>) => {
    const { content } = await client.callTool({ name, arguments: args });
    return content.map((c) => (c.type === 'text' ? c.text : '')).join('');
  };
  expect(await text('taigi_lookup', { query: '毋通' })).toContain('m̄-thang');
  expect(await text('taigi_search', { query: '不好意思', scope: 'mandarin' })).toContain('歹勢');
  expect(await text('taigi_convert', { text: 'Guá m̄-thang khì', to: 'poj' })).toContain('Góa m̄-thang khì');
  await client.close();
});

test('沒有資料庫時說明怎麼處理，標準輸出保持乾淨', () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['src/stdio.ts'], {
    env: { TAIGI_DATABASE: '/nonexistent/taigi.sqlite' },
    encoding: 'utf8',
  });
  expect(status).toBe(1);
  expect(stdout).toBe('');
  expect(stderr).toContain('npm run data:build');
});
