/** 排程快要被 GitHub 停用的提醒（scripts/check-idle.sh）。用臨時的版本庫，不連外部。 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';

const DAY = 86_400;
const COMMITTED = 1_800_000_000;
const dir = mkdtempSync(join(tmpdir(), 'taigi-idle-'));
const git = (...args: string[]) => {
  const date = `${COMMITTED} +0000`;
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.com'];
  const result = spawnSync('git', [...identity, ...args], { cwd: dir, env, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
};
git('init', '--quiet');
git('commit', '--quiet', '--allow-empty', '--message', 'first');
afterAll(() => rmSync(dir, { recursive: true }));

function check(daysLater: number, more: Record<string, string> = {}) {
  const env = { ...process.env, NOW: String(COMMITTED + daysLater * DAY), ...more };
  return spawnSync(resolve('scripts/check-idle.sh'), { cwd: dir, env, encoding: 'utf8' });
}

test.each([0, 1, 44.9])('最後一次提交是 %d 天前：不用處理', (days) => {
  const result = check(days);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(`${Math.floor(days)} 天前`);
});

test.each([45, 59, 200])('滿 %d 天：以 3 結束，說明怎麼處理', (days) => {
  const result = check(days);
  expect(result.status).toBe(3);
  expect(result.stdout).toContain(`已經 ${days} 天沒有新的提交`);
  expect(result.stdout).toMatch(/Dependabot/);
  expect(result.stdout).toMatch(/Enable workflow/);
});

test('天數可以調整', () => {
  expect(check(10, { LIMIT_DAYS: '10' }).status).toBe(3);
  expect(check(9, { LIMIT_DAYS: '10' }).status).toBe(0);
});

test('不在版本庫裡時，回報檢查本身失敗，不會當成正常或提醒', () => {
  const result = spawnSync(resolve('scripts/check-idle.sh'), { cwd: tmpdir(), encoding: 'utf8' });
  expect([0, 3]).not.toContain(result.status);
});
