/** 測試前先從真實來源檔建一份資料庫，全部測試共用。 */
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { type BuildReport, build } from '../scripts/build-data.ts';

declare module 'vitest' {
  interface ProvidedContext {
    database: string;
    report: BuildReport;
  }
}

export default function setup(project: TestProject): void {
  const outDir = join(import.meta.dirname, '../build/test');
  project.provide('report', build({ outDir, includeMandarinGloss: true, includeExtended: true }));
  project.provide('database', join(outDir, 'taigi.sqlite'));
}
