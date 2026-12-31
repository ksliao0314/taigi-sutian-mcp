/** 測試用的記憶體詞表，讀 build.setup.ts 從真實資料建出來的檔案。 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inject } from 'vitest';
import { ExtendedLexicon } from '../../src/core/extended.ts';
import { Lexicon } from '../../src/core/lexicon.ts';

export function readBuilt<T>(name: string): T {
  return JSON.parse(readFileSync(join(dirname(inject('database')), name), 'utf8')) as T;
}

export function loadLexicon(): Lexicon {
  return new Lexicon(readBuilt('lexicon.json'), readBuilt('hanzi-pinyin.json'));
}

export function loadExtended(): ExtendedLexicon {
  return new ExtendedLexicon(readFileSync(join(dirname(inject('database')), 'extended.tsv'), 'utf8'));
}
