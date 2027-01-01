/** 來源位址怎麼歸在一起計數 */
import { expect, test } from 'vitest';
import { isKnownClient, isOwnComputer } from '../../src/account/known-clients.ts';
import { network, readForm, readText, sourceOf, within } from '../../src/limits.ts';

test('IPv4 逐個計算；IPv6 同一段 /64 算同一個來源', () => {
  expect(network('203.0.113.7')).toBe('203.0.113.7');
  const same = ['2001:db8:1:2::1', '2001:0db8:0001:0002:ffff:0:0:9', '2001:DB8:1:2:3:4:5:6'];
  expect(new Set(same.map(network))).toEqual(new Set(['2001:db8:1:2']));
  expect(network('2001:db8:1:3::1')).toBe('2001:db8:1:3');
  expect(network('2001:db8::1')).toBe('2001:db8:0:0');
  expect(network('::1')).toBe('0:0:0:0');
  expect(network('unknown')).toBe('unknown');
});

test('從別人的 Worker 連來的共用一個位址，再依是誰的 Worker 分開計算', () => {
  const from = (ip: string, worker?: string) =>
    sourceOf(
      new Request('https://example.com/', {
        headers: { 'CF-Connecting-IP': ip, ...(worker && { 'CF-Worker': worker }) },
      }),
    );
  expect(from('2a06:98c0:3600::103', 'a.example')).not.toBe(from('2a06:98c0:3600::103', 'b.example'));
  // 一般來源自己加上這個標頭，不能因此重新計數
  expect(from('203.0.113.7', 'a.example')).toBe(from('203.0.113.7', 'b.example'));
});

test('計數的服務故障時放行，不會讓請求失敗', async () => {
  const broken = {
    limit: async (): Promise<{ success: boolean }> => {
      throw new Error('down');
    },
  };
  expect(await within(broken, 'a')).toBe(true);
});

const post = (body: string | URLSearchParams, type?: string) =>
  new Request('https://example.com/', {
    method: 'POST',
    body,
    ...(type && { headers: { 'Content-Type': type } }),
  });

test('讀內容：中文字剛好切在兩段中間也不會壞；超過上限就不讀完', async () => {
  const bytes = new TextEncoder().encode('台語正字');
  let pulled = 0;
  const stream = (times: number) =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled++ >= times) return controller.close();
        controller.enqueue(bytes.subarray(0, 4));
        controller.enqueue(bytes.subarray(4));
      },
    });
  const streamed = (times: number) =>
    new Request('https://example.com/', {
      method: 'POST',
      body: stream(times),
      duplex: 'half',
    } as RequestInit);
  expect(await readText(streamed(2), 100)).toBe('台語正字台語正字');
  pulled = 0;
  expect(await readText(streamed(1_000), 100)).toBeNull();
  expect(pulled).toBeLessThan(20);
  expect(await readText(new Request('https://example.com/', { method: 'POST' }), 100)).toBe('');
});

test('登入的表單：太大或欄位太多都不收，正常的原樣交給登入程式庫', async () => {
  const normal = new URLSearchParams({ grant_type: 'refresh_token', note: '台語' });
  const read = await readForm(post(normal));
  expect(read?.text).toBe(normal.toString());
  expect((await read?.request.formData())?.get('note')).toBe('台語');
  const many = (n: number) =>
    new URLSearchParams(Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, ''])));
  expect(await readForm(post(many(50)))).not.toBeNull();
  expect(await readForm(post(many(51)))).toBeNull();
  expect(await readForm(post('x'.repeat(24_001)))).toBeNull();
  expect(await readForm(post('{"a":"&&&"}'.padEnd(200, '&'), 'application/json'))).not.toBeNull();
});

test('認得常見的 AI 工具；長得像的網址不算', () => {
  for (const url of ['https://claude.ai/cb', 'https://x.chatgpt.com/', 'https://openai.com/a.json'])
    expect(isKnownClient(url), url).toBe(true);
  for (const url of [
    'http://claude.ai/',
    'https://evilclaude.ai/',
    'https://claude.ai.evil.example/',
    'https://evil.example/claude.ai',
    'https://claude.ai@evil.example/',
    '',
  ])
    expect(isKnownClient(url), url).toBe(false);
  for (const url of ['http://localhost:3000/cb', 'http://127.0.0.1:9/cb', 'http://[::1]:9/cb', 'cursor://cb'])
    expect(isOwnComputer(url), url).toBe(true);
  for (const url of [
    'https://evil.example/',
    'http://localhost.evil.example/',
    'http://127.0.0.1.evil.example/',
    '',
  ])
    expect(isOwnComputer(url), url).toBe(false);
});
