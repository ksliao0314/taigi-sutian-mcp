/** 靜態頁面：把 site/ 的樣板填上這次建置的數字，輸出到 build/site/。 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SITE = join(import.meta.dirname, '../../site');

export interface SiteValues {
  DATA_DATE: string;
  DATA_VERSION: string;
  SERVER_VERSION: string;
  ENTRIES: string;
  VARIANTS: string;
}

export function writeSite(outDir: string, values: SiteValues): void {
  mkdirSync(outDir, { recursive: true });
  for (const name of readdirSync(SITE)) {
    if (name.endsWith('.html')) writeFileSync(join(outDir, name), fill(name, values));
    else copyFileSync(join(SITE, name), join(outDir, name));
  }
}

function fill(name: string, values: SiteValues): string {
  return readFileSync(join(SITE, name), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = values[key as keyof SiteValues];
    if (value === undefined) throw new Error(`site: unknown placeholder ${key}`);
    return value;
  });
}
