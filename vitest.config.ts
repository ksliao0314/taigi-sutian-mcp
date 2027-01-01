import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/{unit,integration}/*.test.ts'],
    globalSetup: ['tests/build.setup.ts'],
    testTimeout: 30_000,
    // 有的測試在開始前要載入詞表並從辭典例句學讀音，機器忙的時候會超過預設的 10 秒
    hookTimeout: 30_000,
  },
});
