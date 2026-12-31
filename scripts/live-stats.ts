/**
 * 讀 Cloudflare 自己的統計：正式服務每種結果各幾次、花多久、佔多少記憶體，以及各工具的匿名次數。只讀不寫。
 *   CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_API_TOKEN=… npm run stats          最近 7 天
 *   …                                               npm run stats -- 1    最近 1 天
 * 金鑰要有「帳戶分析：讀取」的權限。統計裡沒有查詢內容，也沒有使用者的資料（docs/10-deploy.md「看效能」）。
 */
import { readFileSync } from 'node:fs';

const API = 'https://api.cloudflare.com/client/v4';
const DAY = 86_400_000;

function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`要先設定環境變數 ${name}`);
  return value;
}

/** wrangler.jsonc 裡某一項的字串值 */
function configured(key: string): string {
  const text = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const value = new RegExp(`"${key}":\\s*"([^"]+)"`).exec(text)?.[1];
  if (!value) throw new Error(`wrangler.jsonc 裡找不到 ${key}`);
  return value;
}

const account = setting('CLOUDFLARE_ACCOUNT_ID');
const headers = { Authorization: `Bearer ${setting('CLOUDFLARE_API_TOKEN')}` };

async function post(path: string, body: string): Promise<unknown> {
  const response = await fetch(`${API}${path}`, { method: 'POST', headers, body });
  const text = await response.text();
  if (!response.ok) throw new Error(`Cloudflare 回 ${response.status}：${text.slice(0, 200)}`);
  return JSON.parse(text);
}

interface Group {
  sum: { requests: number };
  quantiles: Record<string, number>;
  dimensions: Record<string, string | number>;
}

const PERCENTILES = ['P50', 'P90', 'P99'];
const MEASURES: [title: string, field: string, divisor: number][] = [
  ['運算（毫秒）', 'cpuTime', 1_000],
  ['等待（毫秒）', 'wallTime', 1_000],
  ['記憶體（MB）', 'memoryUsageBytes', 1e6],
];

/** 依某一種分類統計整個服務的請求 */
async function requests(dimension: string, since: string, filter = ''): Promise<Group[]> {
  const quantiles = MEASURES.flatMap(([, field]) => PERCENTILES.map((p) => field + p)).join(' ');
  const query = `{ viewer { accounts(filter: { accountTag: "${account}" }) {
    workersInvocationsAdaptive(limit: 100, orderBy: [sum_requests_DESC], filter: {
      scriptName: "${configured('name')}", datetime_geq: "${since}"${filter}
    }) { sum { requests } quantiles { ${quantiles} } dimensions { ${dimension} } }
  } } }`;
  const { data, errors } = (await post('/graphql', JSON.stringify({ query }))) as {
    data: { viewer: { accounts: { workersInvocationsAdaptive: Group[] }[] } } | null;
    errors: { message: string }[] | null;
  };
  if (!data) throw new Error(errors?.map(({ message }) => message).join('；') ?? '沒有資料');
  return data.viewer.accounts[0]?.workersInvocationsAdaptive ?? [];
}

function print(title: string, groups: readonly Group[]): void {
  console.log(`\n${title}`);
  const rows = groups.map(({ sum, quantiles, dimensions }) => ({
    分類: Object.values(dimensions).join(' '),
    次數: sum.requests,
    ...Object.fromEntries(
      MEASURES.map(([name, field, divisor]) => [
        `${name} ${PERCENTILES.join('/')}`,
        PERCENTILES.map((p) => Math.round((quantiles[field + p] ?? 0) / divisor)).join(' / '),
      ]),
    ),
  }));
  console.table(rows);
}

/** 匿名次數：名稱、結果、輸入長度、耗時（src/env.ts 的 count） */
async function counts(since: Date): Promise<void> {
  const sql = `SELECT blob1 AS name, blob2 AS outcome, blob4 AS size, blob5 AS time, sum(_sample_interval) AS times
    FROM ${configured('dataset')} WHERE timestamp > toDateTime(${Math.floor(since.getTime() / 1_000)})
    GROUP BY name, outcome, size, time ORDER BY times DESC LIMIT 200`;
  const { data } = (await post(`/accounts/${account}/analytics_engine/sql`, sql)) as {
    data: Record<string, string>[];
  };
  console.log('\n匿名次數');
  console.table(
    data.map(({ name, outcome, size, time, times }) => ({
      名稱: name,
      結果: outcome,
      輸入字數: size,
      '耗時（毫秒）': time,
      次數: Number(times),
    })),
  );
}

const days = Number(process.argv[2] ?? 7);
if (!(days > 0)) throw new Error('用法：npm run stats -- <最近幾天>');
const since = new Date(Date.now() - days * DAY);
const from = since.toISOString();
print('依結果', await requests('status httpResponseStatus', from));
print(
  '成功的請求，依機房（前 10）',
  (await requests('coloCode', from, ', status: "success", httpResponseStatus: 200')).slice(0, 10),
);
await counts(since);
