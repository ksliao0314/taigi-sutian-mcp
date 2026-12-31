/** 雲端版的 HTTP 行為：路徑、跨來源、大小上限，以及匯入 D1 的資料是否完整。 */
import { expect, inject, test } from 'vitest';
import { SERVER_INFO } from '../../src/mcp/server.ts';
import { sender } from '../support/worker.ts';

const send = sender(inject('workerUrl') ?? '');
const [token] = inject('workerTokens') ?? [];

const LIST_TOOLS = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
const JSON_HEADERS = {
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
};
const post = (body: string, headers: Record<string, string> = {}) =>
  send('/mcp', { method: 'POST', body, headers: { ...JSON_HEADERS, ...headers } });

/** 沒有協商新版協定的請求，回應是事件串流的格式 */
async function resultOf<T>(response: Response): Promise<T> {
  const text = await response.text();
  const json = text.startsWith('event:') ? (/^data: (.*)$/m.exec(text)?.[1] ?? '') : text;
  return (JSON.parse(json) as { result: T }).result;
}

test('匯入 D1 之後，各資料表的筆數與建置報告一致', () => {
  expect(inject('d1Tables')).toEqual(inject('report').tables);
});

test('健康檢查回報資料版本', async () => {
  const response = await send('/healthz');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    status: 'ok',
    version: SERVER_INFO.version,
    data_version: inject('report').data_version,
  });
});

test('首頁是說明頁；其他網址用中文說明該去哪裡', async () => {
  const home = await send('/');
  expect(home.status).toBe(200);
  expect(home.headers.get('Content-Type')).toContain('text/html');
  const missing = await send('/abc');
  expect(missing.status).toBe(404);
  expect(await missing.text()).toContain('/mcp');
});

test('用瀏覽器打開端點網址會帶到說明頁', async () => {
  const response = await send('/mcp', { headers: { Accept: 'text/html,application/xhtml+xml' } });
  expect(response.status).toBe(302);
  expect(response.headers.get('Location')).toBe('/');
});

test('不必先建立工作階段就能列出工具；登入過的工具可以從任何網頁呼叫', async () => {
  const response = await post(LIST_TOOLS, { Origin: 'https://example.com' });
  expect(response.status).toBe(200);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://example.com');
  expect(response.headers.get('Set-Cookie')).toBeNull();
  expect((await resultOf<{ tools: unknown[] }>(response)).tools).toHaveLength(5);
});

test('跨來源的預先檢查放行；沒登入時，網頁讀得到該去哪裡登入', async () => {
  const response = await send('/mcp', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://example.com',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type,mcp-protocol-version',
    },
  });
  expect(response.status).toBe(204);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://example.com');
  expect(response.headers.get('Access-Control-Allow-Methods')).toBe('*');
  // 萬用字元不包含 Authorization，要另外列出
  expect(response.headers.get('Access-Control-Allow-Headers')).toBe('Authorization, *');
  const refused = await send('/mcp', { method: 'POST', headers: { Origin: 'https://example.com' } });
  expect(refused.status).toBe(401);
  expect(refused.headers.get('Access-Control-Expose-Headers')).toContain('WWW-Authenticate');
});

const checkText = (text: string) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'taigi_check_text', arguments: { text } },
});

test('300,000 字全部以 \\uXXXX 傳送也收得下', async () => {
  const text = `母湯\n${'天氣很好\n'.repeat(59_999)}`.slice(0, 300_000);
  const escaped = JSON.stringify(checkText(text)).replace(
    /[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  expect(Buffer.byteLength(escaped)).toBeGreaterThan(1_400_000);
  const response = await post(escaped);
  expect(response.status).toBe(200);
  const result = await resultOf<{ isError?: boolean; structuredContent: unknown }>(response);
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toMatchObject({ findings: [{ found: '母湯' }] });
});

test('超過 2 MB 的請求用中文說明上限', async () => {
  const response = await post(JSON.stringify(checkText('字'.repeat(700_000))));
  expect(response.status).toBe(413);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
  expect(((await response.json()) as { error: { message: string } }).error.message).toContain('2 MB');
});
