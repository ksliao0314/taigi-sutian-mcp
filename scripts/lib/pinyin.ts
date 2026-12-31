/** 漢字 → 華語拼音對照表。只在建置時用到拼音套件，執行期間讀產生好的檔案。 */
import { pinyin } from 'pinyin-pro';
import type { PinyinFile } from '../../src/core/hanzi.ts';

/** 中日韓統一表意文字基本區 */
const FIRST = 0x4e00;
const LAST = 0x9fff;
/** 多音字取前幾個讀音 */
const READINGS = 2;

export function buildPinyinTable(): PinyinFile {
  const groups: Record<string, string>[] = Array.from({ length: READINGS }, () => ({}));
  for (let code = FIRST; code <= LAST; code++) {
    const char = String.fromCodePoint(code);
    const readings = pinyin(char, { multiple: true, toneType: 'none', type: 'array', v: true });
    const [toned = ''] = pinyin(char, { multiple: true, toneType: 'num', type: 'array', v: true });
    readings
      .filter((r) => /^[a-zê]+$/.test(r))
      .slice(0, READINGS)
      .forEach((r, i) => {
        const group = groups[i];
        const key = i === 0 ? r + toned.slice(-1) : r;
        if (group) group[key] = (group[key] ?? '') + char;
      });
  }
  return groups;
}
