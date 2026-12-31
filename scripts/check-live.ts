/**
 * 從外面檢查正式服務有沒有正常運作。不登入、不送任何查詢內容，所以不碰任何使用者的資料，也不留下紀錄；
 * 詞表與兩個資料庫由伺服器的 /healthz 自己用固定的一筆資料查一次。
 *   node scripts/check-live.ts             每小時的監控（.github/workflows/monitor.yml）
 *   node scripts/check-live.ts --deployed  部署之後：等新版同步，再核對程式與資料的版本
 * 只用 Node 內建的功能，監控時不必安裝套件。規格：docs/10-deploy.md「監控」。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface Expected {
  version: string;
  dataVersion: string;
}

export interface Options {
  origin: string;
  /** 舊網址，要轉到正式網址 */
  oldOrigin: string;
  /** 部署後才核對版本；平常監控時，版本庫可能比線上新 */
  expected?: Expected;
  /** 每一項失敗後，隔幾秒再試。網路偶爾中斷不算故障 */
  retries: readonly number[];
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<unknown>;
}

const TIMEOUT_MS = 15_000;
/** /healthz 回報出問題的部分（src/health.ts） */
const PARTS: Record<string, string> = { lexicon: '詞表', dictionary: '辭典資料庫', accounts: '帳號資料庫' };

function must(ok: boolean, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

/** 回傳每一項的名稱，與錯誤說明（正常時是 null） */
export async function checkLive(options: Options): Promise<{ name: string; problem: string | null }[]> {
  const { origin, oldOrigin, expected, retries } = options;
  const send = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const get = (url: string, init?: RequestInit) =>
    send(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  const status = (response: Response, code: number) =>
    must(response.status === code, `應該回 ${code}，實際回 ${response.status}`);
  const page = (path: string, text: string) => async () => {
    const response = await get(origin + path);
    status(response, 200);
    must((await response.text()).includes(text), `頁面上找不到「${text}」`);
  };

  const checks: [string, () => Promise<void>][] = [
    [
      '服務與辭典資料庫',
      async () => {
        const response = await get(`${origin}/healthz`);
        const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const part = PARTS[String(body.failed)];
        must(
          response.status === 200,
          `應該回 200，實際回 ${response.status}${part ? `，${part}有問題` : ''}`,
        );
        must(body.status === 'ok', `狀態是 ${body.status}`);
        must(/^moe@\d{4}-\d\d-\d\d$/.test(String(body.data_version)), `資料版本是 ${body.data_version}`);
        if (!expected) return;
        must(
          body.version === expected.version && body.data_version === expected.dataVersion,
          `應該是 ${expected.version}（${expected.dataVersion}），線上是 ${body.version}（${body.data_version}）`,
        );
      },
    ],
    ['首頁', page('/', '/mcp')],
    ['隱私說明', page('/privacy', '隱私')],
    ['帳號頁', page('/account', 'Google')],
    [
      'MCP 端點',
      async () => {
        const response = await get(`${origin}/mcp`, { method: 'POST' });
        status(response, 401);
        const header = response.headers.get('www-authenticate') ?? '';
        must(
          header.includes(`${origin}/.well-known/oauth-protected-resource/mcp`),
          '沒有告訴 AI 工具去哪裡登入',
        );
      },
    ],
    [
      '登入設定',
      async () => {
        const response = await get(`${origin}/.well-known/oauth-authorization-server`);
        status(response, 200);
        const body = (await response.json()) as Record<string, unknown>;
        must(body.issuer === origin, `issuer 是 ${body.issuer}`);
        for (const name of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) {
          must(String(body[name]).startsWith(`${origin}/`), `${name} 是 ${body[name]}`);
        }
      },
    ],
    [
      '舊網址轉址',
      async () => {
        const response = await get(`${oldOrigin}/mcp`);
        status(response, 308);
        const location = response.headers.get('location');
        must(location === `${origin}/mcp`, `轉到 ${location}`);
      },
    ],
  ];

  return Promise.all(
    checks.map(async ([name, run]) => {
      for (let attempt = 0; ; attempt++) {
        try {
          await run();
          return { name, problem: null };
        } catch (error) {
          const wait = retries[attempt];
          if (wait === undefined) return { name, problem: reason(error) };
          await sleep(wait * 1000);
        }
      }
    }),
  );
}

function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError') return `${TIMEOUT_MS / 1000} 秒內沒有回應`;
  return error.cause instanceof Error ? `${error.message}（${error.cause.message}）` : error.message;
}

async function main(): Promise<void> {
  const deployed = process.argv.includes('--deployed');
  const config = readFileSync('wrangler.jsonc', 'utf8');
  const origin = /"PUBLIC_ORIGIN": "([^"]+)"/.exec(config)?.[1];
  const oldHost = /"pattern": "([^"/]+)", "custom_domain": true/.exec(config)?.[1];
  must(origin !== undefined && oldHost !== undefined, 'wrangler.jsonc 裡找不到網址');
  const options: Options = { origin, oldOrigin: `https://${oldHost}`, retries: [20, 60] };
  if (deployed) {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const report = JSON.parse(readFileSync('build/report.json', 'utf8')) as { data_version: string };
    options.expected = { version, dataVersion: report.data_version };
    console.log('等一分鐘，讓新版同步到各地……');
    await new Promise((done) => setTimeout(done, 60_000));
  }
  const results = await checkLive(options);
  for (const { name, problem } of results) console.log(problem ? `✗ ${name}：${problem}` : `✓ ${name}`);
  if (results.some(({ problem }) => problem)) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
