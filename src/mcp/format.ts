/** 把結果排成純文字（docs/05-tools.md 第 0 節「回傳格式」）。 */
import { type EntryBrief, type EntryMeta, NOTICE, type SenseOutput } from './schemas.ts';

const REGISTER_LABEL = { 文: '〔文讀〕', 白: '〔白讀〕', 俗: '〔俗讀〕', '': '' } as const;
const KIND_LABEL = { alt: '又唸作', colloquial: '俗唸作', contracted: '合音唸作' } as const;

type Reading = EntryBrief['readings'][number];
type Related = SenseOutput['synonyms'];

/** 讀音，緊接著標示文讀、白讀、俗讀 */
export function formatReading({ tl, register, note }: Omit<Reading, 'kind'>): string {
  return `${tl}${note ? `（${note}）` : ''}${REGISTER_LABEL[register]}`;
}

/** 第一行：詞目、主音讀、詞目類型 */
function headline(e: EntryBrief): string {
  const main = e.readings.filter((r) => r.kind === 'main').map(formatReading);
  return [
    `${e.han}${e.is_substitute ? '〔替代字〕' : ''}`,
    main.join('／') || '（辭典未標音）',
    `〔${e.type}〕`,
  ].join('　');
}

function otherReadings(e: EntryBrief): string[] {
  return (['alt', 'colloquial', 'contracted'] as const).flatMap((kind) => {
    const list = e.readings.filter((r) => r.kind === kind).map(formatReading);
    return list.length > 0 ? [`${KIND_LABEL[kind]}：${list.join('、')}`] : [];
  });
}

function relatedLine(label: string, list: Related, indent = ''): string[] {
  const words = list.map((r) => (r.tl ? `${r.han} ${r.tl}` : r.han));
  return words.length > 0 ? [`${indent}${label}：${words.join('、')}`] : [];
}

/** 出處一行：來源名稱、授權、連結 */
export function formatSource({ source }: EntryBrief): string {
  return `出處：${source.name}（${source.license}）${source.url}`;
}

function closing(e: EntryBrief): string[] {
  return [
    ...(e.categories.length > 0 ? [`分類：${e.categories.join('、')}`] : []),
    ...(e.mandarin.length > 0 ? [`對應華語：${e.mandarin.join('、')}`] : []),
    formatSource(e),
  ];
}

export interface FullEntry extends EntryBrief {
  senses?: SenseOutput[] | undefined;
  han_variants?: string[] | undefined;
  synonyms?: Related | undefined;
  antonyms?: Related | undefined;
}

/** 完整詞條 */
export function formatEntry(e: FullEntry): string {
  const lines = [headline(e), ...otherReadings(e)];
  if (e.han_variants?.length) lines.push(`異用字：${e.han_variants.join('、')}`);
  for (const s of e.senses ?? []) {
    lines.push(`${s.pos ? `【${s.pos}】` : ''}${s.definition}`);
    for (const x of s.examples) lines.push(`　例：${x.han}　${x.tl}${x.mandarin ? `（${x.mandarin}）` : ''}`);
    lines.push(...relatedLine('近義', s.synonyms, '　'), ...relatedLine('反義', s.antonyms, '　'));
  }
  lines.push(
    ...relatedLine('近義', e.synonyms ?? []),
    ...relatedLine('反義', e.antonyms ?? []),
    ...closing(e),
  );
  return lines.join('\n');
}

/** 詞條摘要。extra 是接在第一行後面的說明，例如命中處。 */
export function formatBrief(e: EntryBrief, extra: string[] = []): string {
  return [
    headline(e),
    ...extra,
    ...otherReadings(e),
    ...(e.gloss ? [`釋義：${e.gloss}`] : []),
    ...closing(e),
  ].join('\n');
}

/** 結尾的聲明；有列出對應華語時註明它的來源 */
export function formatFooter(meta: EntryMeta, entries: readonly EntryBrief[]): string {
  const source = meta.mandarin_source;
  const lines = [NOTICE];
  // 學科術語（沒有詞目編號）的對應華語就是那個術語，出自它自己的來源
  if (source && entries.some((e) => e.id !== null && e.is_moe && e.mandarin.length > 0)) {
    lines.unshift(`「對應華語」不在官方現行檔內，取自${source.name}（${source.license}）${source.url}`);
  }
  if (entries.some((e) => e.id === null && e.is_moe)) {
    lines.push('學科術語的對譯出自教育部，但不是辭典的詞目，引用時請寫明各筆標示的出處。');
  }
  if (entries.some((e) => !e.is_moe)) lines.push('擴充詞庫的內容不屬於教育部，請依各筆標示的授權使用。');
  return lines.join('\n');
}
