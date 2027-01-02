/** 在 Cloudflare Workers 的本機執行環境裡跑：經過 MCP 協定的整合測試全部重跑一次，外加雲端版才有的行為。 */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tests/worker/*.test.ts',
      ...[
        'annotate',
        'check-text',
        'contract',
        'convert',
        'extended',
        'lookup',
        'moe-terms',
        'search',
        'sound-match',
        'sandhi',
        'spoken',
        'subtitle-workflow',
      ].map((name) => `tests/integration/${name}.test.ts`),
    ],
    globalSetup: ['tests/worker.setup.ts'],
    testTimeout: 30_000,
    // 事前準備要啟動一個模擬的 Worker，平常 4 秒，持續整合的主機忙的時候會超過預設的 10 秒
    hookTimeout: 30_000,
  },
});
