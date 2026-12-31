/** 自動發布 Release 的腳本（scripts/release.sh）。gh、curl、sleep 換成假的，不連外部。 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

let dir: string;
const path = (name: string) => join(dir, name);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'taigi-release-'));
  const command = (name: string, script: string) => {
    writeFileSync(path(name), `#!/usr/bin/env bash\ncd "${dir}"\n${script}\n`);
    chmodSync(path(name), 0o755);
  };
  // 已發布的版本記在 released，沒有這個檔就是查詢失敗；建立時把參數寫進 created，一行一個
  command('gh', `if [ "$1" = api ]; then cat released; else printf '%s\\n' "$@" > created; fi`);
  writeFileSync(path('released'), 'v1.1.0\nv1.2.0-beta\n');
  // live 每行是一次的回應，讀到最後一行就一直是它；「-」是連不上
  command(
    'curl',
    `line=$(head -1 live); [ "$(wc -l < live)" -gt 1 ] && sed -i.bak 1d live
[ "$line" = - ] && exit 22
echo "{\\"version\\":\\"$line\\"}"`,
  );
  command('sleep', 'echo "$1" >> slept');
  writeFileSync(path('package.json'), '{ "version": "1.2.0" }');
  writeFileSync(path('wrangler.jsonc'), '{ "PUBLIC_ORIGIN": "https://example.com" }');
  writeFileSync(
    path('CHANGELOG.md'),
    '# 版本紀錄\n\n## 1.2.0\n\n- 新的\n\n### 其他\n\n- 小事\n\n## 1.1.0\n\n- 舊的\n',
  );
});
afterEach(() => rmSync(dir, { recursive: true }));

function release(...live: string[]) {
  writeFileSync(path('live'), `${live.join('\n')}\n`);
  const env = {
    ...process.env,
    PATH: `${dir}:${process.env.PATH}`,
    GH_REPO: 'a/b',
    GITHUB_SHA: 'abc123',
    WAIT_MINUTES: '3',
  };
  const { status, stderr } = spawnSync('bash', [resolve('scripts/release.sh')], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
  const read = (name: string) => (existsSync(path(name)) ? readFileSync(path(name), 'utf8') : null);
  return { status, stderr, created: read('created'), waits: read('slept')?.trim().split('\n').length ?? 0 };
}

test('等新版上線後才發布，說明取自 CHANGELOG.md 的那一節', () => {
  const result = release('1.1.0', '-', '1.2.0');
  expect(result).toMatchObject({ status: 0, waits: 2 });
  expect(result.created).toBe(
    'release\ncreate\nv1.2.0\n--target\nabc123\n--title\n1.2.0\n--notes\n\n- 新的\n\n### 其他\n\n- 小事\n',
  );
});

test('已經發布過的版本不重複發布', () => {
  writeFileSync(path('released'), 'v1.2.0\nv1.1.0\n');
  expect(release('1.2.0')).toMatchObject({ status: 0, waits: 0, created: null });
});

test('查不到有沒有發布過時停下來，不當成還沒發布', () => {
  rmSync(path('released'));
  const result = release('1.2.0');
  expect(result.status).not.toBe(0);
  expect(result).toMatchObject({ waits: 0, created: null });
});

test('一直沒有上線就不發布，並說明原因', () => {
  const result = release('1.1.0');
  expect(result).toMatchObject({ status: 1, waits: 3, created: null });
  expect(result.stderr).toContain('等不到 1.2.0 上線（線上：1.1.0）');
});

test('CHANGELOG.md 沒有這一版的說明就不發布', () => {
  writeFileSync(path('CHANGELOG.md'), '# 版本紀錄\n\n## 1.2.0\n\n## 1.1.0\n\n- 舊的\n');
  const result = release('1.2.0');
  expect(result).toMatchObject({ status: 1, created: null });
  expect(result.stderr).toContain('沒有 1.2.0 的說明');
});
