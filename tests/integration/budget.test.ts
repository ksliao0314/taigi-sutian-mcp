/** 啟動與記憶體的預算（docs/08-testing.md「預算」）：在另一個行程裡量，不受其他測試影響。 */
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { expect, inject, test } from 'vitest';
import type { Report } from '../../scripts/measure.ts';

/**
 * 平台給每個執行個體 128 MB。這裡訂得更低，超過就跑不完；目前 87 MB 就夠。離上限不到 10 MB 時，在忙碌的機器上會時好時壞（P98）。
 * 這個上限只管 JavaScript 的堆積，管不到放在堆積外面的型別陣列（距離表）；那一部分由下面留住的記憶體兩項把關。
 */
const LIMIT_MB = 105;

const output = execFileSync(
  process.execPath,
  [
    '--expose-gc',
    `--max-old-space-size=${LIMIT_MB}`,
    '--disable-warning=ExperimentalWarning',
    'scripts/measure.ts',
    '--json',
  ],
  {
    env: { ...process.env, BUILD_DIR: dirname(inject('database')) },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  },
);
const report = JSON.parse(output) as Report;

test('最大的一次檢查在記憶體上限內跑得完', () => {
  expect(report.largest.chars).toBeGreaterThan(280_000);
});

test('各種呼叫都做過之後留住的記憶體', () => {
  expect(report.idle).toBeLessThan(90);
});

test('讀音表的每個字都檢查過之後留住的記憶體：留到下一次呼叫的快取這時候最大', () => {
  expect(report.full).toBeGreaterThan(report.idle);
  expect(report.full).toBeLessThan(LIMIT_MB);
});

test('只載入用得到的詞表', () => {
  expect(Object.fromEntries(report.calls.map(({ name, loaded }) => [name, loaded.join('、')]))).toEqual({
    '查詞：漢字，查得到': '',
    '查詞：拼音': '',
    '查詞：對照表的寫法': 'lexicon',
    '查詞：擴充詞庫的詞': 'lexicon',
    '搜尋：華語': '',
    '以音找字：漢字': 'lexicon、extended',
    '以音找字：拼音': 'lexicon、extended',
    '檢查：scan': 'lexicon',
    '檢查：taigi': 'lexicon',
    '轉寫：拼音': '',
    '轉寫：漢字標音': 'lexicon',
  });
});
