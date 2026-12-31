/**
 * 俗寫對照表 data/variants/seed.csv 與單字對照表 data/variants/singles.csv。
 * 每個目標詞都必須是教育部詞目，而且讀音相符；檢查項目與 reference/validate_seed.py 相同。
 * 規則見 data/variants/README.md。
 */
import type { VariantType } from '../../src/core/lexicon.ts';
import { hanKey } from '../../src/core/text.ts';
import { keyTonal, parseWord } from '../../src/core/tl.ts';
import { readCsv } from '../lib/csv.ts';
import type { EntryRow } from './types.ts';
import { TYPE_RANK } from './types.ts';

export interface VariantRow {
  variant: string;
  type: VariantType;
  scanSafe: 0 | 1;
  alsoMandarin: 0 | 1;
  note: string | null;
  /** han 是對照表寫的正字：與詞目相同，但不含詞目句末的標點 */
  targets: { entryId: number; han: string; tl: string }[];
}

const TYPES: readonly string[] = ['homophone', 'semantic', 'variant'] satisfies VariantType[];
const isType = (text: string): text is VariantType => TYPES.includes(text);
const flag = (text: string | undefined): 0 | 1 | null => (text === '1' ? 1 : text === '0' ? 0 : null);

/** 漢字與讀音都相符的詞條；有多個時依序比：詞目類型、替代字優先（俗寫多半是虛詞，如「閣」）、編號小的 */
function resolver(entries: ReadonlyMap<number, EntryRow>): (han: string, tl: string) => number | string {
  const byHan = new Map<string, EntryRow[]>();
  for (const e of entries.values()) byHan.set(e.hanKey, [...(byHan.get(e.hanKey) ?? []), e]);
  return (han, tl) => {
    const syllables = parseWord(tl, { acceptPoj: false });
    if (!syllables) return `${tl}：拼音無法解析`;
    const candidates = byHan.get(hanKey(han)) ?? [];
    if (candidates.length === 0) return `${han}：不是教育部詞目`;
    const key = keyTonal(syllables);
    const rank = (e: EntryRow) => TYPE_RANK[e.type] ?? 5;
    const [first] = candidates
      .filter((e) => e.readings.some((r) => r.keyTonal === key))
      .sort((a, b) => rank(a) - rank(b) || +b.isSubstitute - +a.isSubstitute || a.id - b.id);
    const known = candidates.flatMap((e) => e.readings.map((r) => r.tl)).join('、');
    return first?.id ?? `${han} ${tl}：讀音不符，辭典為 ${known}`;
  };
}

export function loadVariants(
  csv: string,
  entries: ReadonlyMap<number, EntryRow>,
): { variants: VariantRow[]; problems: string[] } {
  const resolve = resolver(entries);
  const variants = new Map<string, VariantRow>();
  const problems: string[] = [];
  for (const row of readCsv(csv)) {
    const { variant = '', target = '', target_tl = '', type = '', note = '' } = row;
    const errors: string[] = [];
    const hans = target.split('+');
    const tls = target_tl.split('+');
    const scanSafe = flag(row.scan_safe);
    const alsoMandarin = flag(row.also_mandarin);
    if (hans.length !== tls.length) errors.push('target 與 target_tl 的成分數不同');
    if (scanSafe === null || alsoMandarin === null) errors.push('scan_safe 與 also_mandarin 必須是 0 或 1');
    if (variant === '' || variants.has(variant)) errors.push('variant 空白或重複');
    if (variant === hans.join('')) errors.push('variant 與 target 相同');
    if (!isType(type)) errors.push(`type 不合法：${type}`);
    const targets = hans.flatMap((han, i) => {
      const tl = tls[i] ?? '';
      const found = resolve(han, tl);
      if (typeof found === 'number') return [{ entryId: found, han, tl }];
      errors.push(found);
      return [];
    });
    if (errors.length > 0) problems.push(`俗寫對照表「${variant}」：${errors.join('；')}`);
    if (scanSafe === null || alsoMandarin === null || !isType(type) || errors.length > 0) continue;
    variants.set(variant, { variant, type, scanSafe, alsoMandarin, note: note || null, targets });
  }
  return { variants: [...variants.values()], problems };
}

/** 單字對照表的一列 */
export interface SingleRow {
  char: string;
  type: VariantType;
  target: { entryId: number; han: string; tl: string };
}

export function loadSingles(
  csv: string,
  entries: ReadonlyMap<number, EntryRow>,
): { singles: SingleRow[]; problems: string[] } {
  const resolve = resolver(entries);
  const singles = new Map<string, SingleRow>();
  const problems: string[] = [];
  for (const { char = '', target: han = '', target_tl: tl = '', type = '' } of readCsv(csv)) {
    const errors: string[] = [];
    const found = resolve(han, tl);
    if (typeof found !== 'number') errors.push(found);
    if ([...char].length !== 1 || [...han].length !== 1) errors.push('char 與 target 必須各是一個字');
    if (char === han) errors.push('char 與 target 相同');
    if (singles.has(`${char}${han}`)) errors.push('重複');
    if (!isType(type)) errors.push(`type 不合法：${type}`);
    if (errors.length > 0) problems.push(`單字對照表「${char} → ${han}」：${errors.join('；')}`);
    if (typeof found !== 'number' || !isType(type) || errors.length > 0) continue;
    singles.set(`${char}${han}`, { char, type, target: { entryId: found, han, tl } });
  }
  return { singles: [...singles.values()], problems };
}
