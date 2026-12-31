/** 線上檢查：每一種故障都要指得出來，暫時的失敗要自己再試。 */
import { describe, expect, test } from 'vitest';
import { checkLive, type Options } from '../../scripts/check-live.ts';

const origin = 'https://taigi.example.com';
const oldOrigin = 'https://old.example.com';
const health = { status: 'ok', version: '1.0.0', data_version: 'moe@2026-12-30' };
const metadata = {
  issuer: origin,
  authorization_endpoint: `${origin}/authorize`,
  token_endpoint: `${origin}/token`,
  registration_endpoint: `${origin}/register`,
};
const healthy: Record<string, () => Response> = {
  [`${origin}/healthz`]: () => Response.json(health),
  [`${origin}/`]: () => new Response('網址是 /mcp'),
  [`${origin}/privacy`]: () => new Response('隱私說明'),
  [`${origin}/account`]: () => new Response('用 Google 登入'),
  [`${origin}/mcp`]: () =>
    new Response(null, {
      status: 401,
      headers: {
        'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
      },
    }),
  [`${origin}/.well-known/oauth-authorization-server`]: () => Response.json(metadata),
  [`${oldOrigin}/mcp`]: () => new Response(null, { status: 308, headers: { location: `${origin}/mcp` } }),
};

const run = async (replaced: Record<string, () => Response> = {}, more: Partial<Options> = {}) => {
  const answers = { ...healthy, ...replaced };
  const results = await checkLive({
    origin,
    oldOrigin,
    retries: [],
    sleep: async () => {},
    fetch: async (url) => answers[url]?.() ?? new Response(null, { status: 404 }),
    ...more,
  });
  return results.filter(({ problem }) => problem).map(({ name, problem }) => `${name}：${problem}`);
};

test('全部正常', async () => {
  expect(await run()).toEqual([]);
});

describe('找得出故障', () => {
  test.each<[string, string, () => Response, string]>([
    [
      '辭典資料庫不能用',
      `${origin}/healthz`,
      () => Response.json({ status: 'error', failed: 'dictionary' }, { status: 503 }),
      '服務與辭典資料庫：應該回 200，實際回 503，辭典資料庫有問題',
    ],
    [
      '詞表載不起來',
      `${origin}/healthz`,
      () => Response.json({ status: 'error', failed: 'lexicon' }, { status: 503 }),
      '服務與辭典資料庫：應該回 200，實際回 503，詞表有問題',
    ],
    [
      '帳號資料庫不能用',
      `${origin}/healthz`,
      () => Response.json({ status: 'error', failed: 'accounts' }, { status: 503 }),
      '服務與辭典資料庫：應該回 200，實際回 503，帳號資料庫有問題',
    ],
    [
      '整個服務掛掉，回的不是 JSON',
      `${origin}/healthz`,
      () => new Response('error code: 1102', { status: 503 }),
      '服務與辭典資料庫：應該回 200，實際回 503',
    ],
    [
      '首頁變成別的內容',
      `${origin}/`,
      () => new Response('<title>錯誤</title>'),
      '首頁：頁面上找不到「/mcp」',
    ],
    ['沒有登入也能用', `${origin}/mcp`, () => new Response('{}'), 'MCP 端點：應該回 401，實際回 200'],
    [
      '沒有說去哪裡登入',
      `${origin}/mcp`,
      () => new Response(null, { status: 401 }),
      'MCP 端點：沒有告訴 AI 工具去哪裡登入',
    ],
    [
      '登入網址指到別的地方',
      `${origin}/.well-known/oauth-authorization-server`,
      () => Response.json({ ...metadata, token_endpoint: `${oldOrigin}/token` }),
      `登入設定：token_endpoint 是 ${oldOrigin}/token`,
    ],
    [
      '舊網址沒有轉址',
      `${oldOrigin}/mcp`,
      () => new Response(null, { status: 404 }),
      '舊網址轉址：應該回 308，實際回 404',
    ],
  ])('%s', async (_, url, answer, problem) => {
    expect(await run({ [url]: answer })).toEqual([problem]);
  });

  test('連不上時寫出原因', async () => {
    const down = async () => {
      throw new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') });
    };
    expect(await run({}, { fetch: down })).toHaveLength(7);
    expect((await run({}, { fetch: down }))[0]).toContain('fetch failed（ECONNREFUSED）');
  });
});

test('暫時的失敗會再試，次數用完才算故障', async () => {
  let calls = 0;
  const waits: number[] = [];
  const flaky = {
    [`${origin}/healthz`]: () => (++calls <= 2 ? new Response(null, { status: 502 }) : Response.json(health)),
  };
  const sleep = async (ms: number) => waits.push(ms);
  expect(await run(flaky, { retries: [20, 60], sleep })).toEqual([]);
  expect(waits).toEqual([20_000, 60_000]);
  calls = 0;
  expect(await run(flaky, { retries: [20], sleep })).toHaveLength(1);
});

test('部署後核對程式與資料的版本；平常監控不核對', async () => {
  const expected = { version: '1.1.0', dataVersion: 'moe@2026-12-30' };
  expect(await run({}, { expected })).toEqual([
    '服務與辭典資料庫：應該是 1.1.0（moe@2026-12-30），線上是 1.0.0（moe@2026-12-30）',
  ]);
  expect(await run({}, { expected: { ...expected, version: '1.0.0' } })).toEqual([]);
});
