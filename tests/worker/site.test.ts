/** 說明頁等固定的檔案，由程式回傳（src/pages.ts）。 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, inject, test } from 'vitest';
import { sender } from '../support/worker.ts';

const send = sender(inject('workerUrl') ?? '');
const PAGES: Record<string, [path: string, type: string]> = {
  'en.html': ['/en', 'text/html; charset=utf-8'],
  'favicon.ico': ['/favicon.ico', 'image/x-icon'],
  'favicon.svg': ['/favicon.svg', 'image/svg+xml'],
  'icon.png': ['/icon.png', 'image/png'],
  'index.html': ['/', 'text/html; charset=utf-8'],
  'privacy-en.html': ['/privacy-en', 'text/html; charset=utf-8'],
  'privacy.html': ['/privacy', 'text/html; charset=utf-8'],
  'robots.txt': ['/robots.txt', 'text/plain; charset=utf-8'],
  'share.png': ['/share.png', 'image/png'],
  'sitemap.xml': ['/sitemap.xml', 'application/xml; charset=utf-8'],
  'style.css': ['/style.css', 'text/css; charset=utf-8'],
};

test('site/ 裡的每個檔案都有列在上面', () => {
  expect(readdirSync('site').sort()).toEqual(Object.keys(PAGES));
});

describe.each(Object.entries(PAGES))('%s', (name, [path, type]) => {
  test('內容與建置結果逐位元組相同，再次載入時回 304', async () => {
    const response = await send(path);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(type);
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(readFileSync(`build/site/${name}`))).toBe(true);
    const etag = response.headers.get('ETag') ?? '';
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    for (const known of [etag, `W/${etag}`, `"x", ${etag}`]) {
      const again = await send(path, { headers: { 'If-None-Match': known } });
      expect(again.status).toBe(304);
      expect(await again.text()).toBe('');
    }
    expect((await send(path, { headers: { 'If-None-Match': '"x"' } })).status).toBe(200);
  });

  test('只能讀取', async () => {
    const head = await send(path, { method: 'HEAD' });
    expect([head.status, await head.text()]).toEqual([200, '']);
    const post = await send(path, { method: 'POST' });
    expect([post.status, post.headers.get('Allow')]).toEqual([405, 'GET, HEAD']);
  });
});

test('說明頁不准平台改寫，流量分析的追蹤程式才不會被自動插入；也不載入外部資源', async () => {
  const { headers } = await send('/');
  expect(headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate, no-transform');
  const policy = headers.get('Content-Security-Policy') ?? '';
  expect(policy).toMatch(/^default-src 'none'; style-src 'self'; img-src 'self';/);
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).not.toMatch(/https?:|\*/);
  expect(headers.get('Referrer-Policy')).toBe('no-referrer');
  expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
});

test.each([
  ['/index.html', '/'],
  ['/privacy.html', '/privacy'],
  ['/privacy/', '/privacy'],
  ['/en/', '/en'],
  ['//', '/'],
])('%s 帶到 %s', async (path, target) => {
  const response = await send(path);
  expect([response.status, response.headers.get('Location')]).toEqual([307, target]);
});

test.each(['/site.json', '/_headers', '/toString', '/constructor/', '//example.com/', '/a.html', '/.html/x'])(
  '%s 沒有這個網址',
  async (path) => {
    expect((await send(path)).status).toBe(404);
  },
);
