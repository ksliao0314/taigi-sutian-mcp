/** 部署前的檢查，與平台限制的預算（docs/06-architecture.md 第 6 節）。讀取列數的預算在 contract.test.ts。 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { d1Statements } from '../../scripts/export-d1.ts';

test('打包大小不超過平台限制（64 MiB）的 80%', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'taigi-bundle-'));
  const { status, stderr } = spawnSync('npx', ['wrangler', 'deploy', '--dry-run', '--outdir', outDir], {
    encoding: 'utf8',
  });
  expect(status, stderr).toBe(0);
  const files = readdirSync(outDir).filter((name) => !/\.(map|md)$/.test(name));
  const bytes = files.reduce((sum, name) => sum + statSync(join(outDir, name)).size, 0);
  rmSync(outDir, { recursive: true });
  expect(bytes).toBeGreaterThan(5_000_000);
  expect(bytes).toBeLessThan(0.8 * 64 * 1024 * 1024);
});

test('匯入 D1 的每個陳述式都在 100 KB 以內', () => {
  let longest = 0;
  for (const sql of d1Statements('build/taigi.sqlite')) longest = Math.max(longest, Buffer.byteLength(sql));
  expect(longest).toBeGreaterThan(50_000);
  expect(longest).toBeLessThan(100_000);
});

test('缺了建置產物或設定，部署會停下來；都有才放行', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taigi-deploy-'));
  const check = (databaseId: string, kv = '1'.repeat(32), google = 'x') => {
    const config = `{ "database_id": "${databaseId}", "id": "${kv}", "GOOGLE_CLIENT_ID": "${google}" }`;
    writeFileSync(join(dir, 'wrangler.jsonc'), config);
    const script = resolve('scripts/check-deploy.ts');
    return spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  };
  const missing = check('00000000-0000-0000-0000-000000000000');
  expect(missing.status).toBe(1);
  expect(missing.stderr).toMatch(/data:build[\s\S]*database_id/);
  mkdirSync(join(dir, 'build/site'), { recursive: true });
  writeFileSync(join(dir, 'build/site/index.html'), '');
  expect(check('00000000-0000-0000-0000-000000000000').status).toBe(1);
  expect(check('12345678-0000-0000-0000-000000000000', '0'.repeat(32)).status).toBe(1);
  expect(check('12345678-0000-0000-0000-000000000000', undefined, '').status).toBe(1);
  expect(check('12345678-0000-0000-0000-000000000000').status).toBe(0);
  rmSync(dir, { recursive: true });
});
