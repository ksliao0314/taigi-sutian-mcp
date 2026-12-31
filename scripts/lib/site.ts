/**
 * 說明頁等固定的檔案：把 site/ 的樣板填上這次建置的數字，輸出到 build/site/（方便直接打開來看），
 * 並收進 build/site.json，和程式一起部署。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { PageFile } from '../../src/pages.ts';

const SITE = join(import.meta.dirname, '../../site');

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};
const BINARY = new Set(['.ico', '.png']);

export interface SiteValues {
  DATA_DATE: string;
  DATA_VERSION: string;
  SERVER_VERSION: string;
  ENTRIES: string;
  VARIANTS: string;
}

export function writeSite(outDir: string, values: SiteValues): void {
  const preview = join(outDir, 'site');
  rmSync(preview, { recursive: true, force: true });
  mkdirSync(preview, { recursive: true });
  const files: Record<string, PageFile> = {};
  for (const name of readdirSync(SITE).sort()) {
    const extension = extname(name);
    const type = TYPES[extension];
    if (!type) throw new Error(`site: unknown file type ${name}`);
    const raw = readFileSync(join(SITE, name));
    const bytes = extension === '.html' ? Buffer.from(fill(raw.toString('utf8'), values)) : raw;
    writeFileSync(join(preview, name), bytes);
    const etag = `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`;
    const content = BINARY.has(extension)
      ? { base64: bytes.toString('base64') }
      : { text: bytes.toString('utf8') };
    files[pathOf(name)] = { type, etag, ...content };
  }
  writeFileSync(join(outDir, 'site.json'), JSON.stringify(files));
}

/** index.html → /；privacy.html → /privacy；其他照檔名 */
function pathOf(name: string): string {
  return name === 'index.html' ? '/' : `/${name.replace(/\.html$/, '')}`;
}

function fill(template: string, values: SiteValues): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = values[key as keyof SiteValues];
    if (value === undefined) throw new Error(`site: unknown placeholder ${key}`);
    return value;
  });
}
