/** 假的 Google 憑證端點。授權代碼就是測試想要的登入結果，端點照 Google 的規則檢查後發出身分憑證。 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
export const GOOGLE_CLIENT_SECRET = 'test-secret';

/** 使用者在 Google 選了帳號之後，回到服務的網址。claims 可以改掉身分憑證的內容 */
export function chooseAccount(location: string, sub: string, claims: Record<string, unknown> = {}): string {
  const asked = new URL(location).searchParams;
  const code = { sub, claims, challenge: asked.get('code_challenge'), redirect: asked.get('redirect_uri') };
  const callback = new URL(asked.get('redirect_uri') ?? '');
  callback.searchParams.set('state', asked.get('state') ?? '');
  callback.searchParams.set('code', Buffer.from(JSON.stringify(code)).toString('base64url'));
  return callback.pathname + callback.search;
}

export async function startGoogle(): Promise<{ url: string; close: () => void }> {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const form = new URLSearchParams(body);
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const code = Buffer.from(form.get('code') ?? '', 'base64url').toString();
    // 不是 chooseAccount 給的代碼：和真的 Google 一樣回 invalid_grant
    if (!code.startsWith('{')) return reply(400, { error: 'invalid_grant' });
    const { sub, claims, challenge, redirect } = JSON.parse(code);
    const verified = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    const accepted =
      form.get('grant_type') === 'authorization_code' &&
      form.get('client_id') === GOOGLE_CLIENT_ID &&
      form.get('client_secret') === GOOGLE_CLIENT_SECRET &&
      form.get('redirect_uri') === redirect &&
      verified === challenge;
    if (!accepted) return reply(400, { error: 'invalid_grant' });
    const payload = {
      iss: 'https://accounts.google.com',
      aud: GOOGLE_CLIENT_ID,
      exp: Math.floor(Date.now() / 1000) + 3600,
      sub,
      email: `${sub}@example.com`,
      ...claims,
    };
    const token = ['{"alg":"RS256"}', JSON.stringify(payload), 'signature'].map((part) =>
      Buffer.from(part).toString('base64url'),
    );
    reply(200, { access_token: 'unused', id_token: token.join('.') });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/token`, close: () => server.close() };
}
