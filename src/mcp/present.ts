/** 詞條 → 工具輸出的欄位。只挑選與排列，文字照原文。 */

import type { ExtEntry } from '../core/extended.ts';
import type { LexEntry } from '../core/lexicon.ts';
import { stripHanMarks } from '../core/text.ts';
import type { Entry, RelatedEntry, Sense, Source } from '../store/types.ts';
import { type EntryBrief, type EntryMeta, NOTICE, type SenseOutput, type SourceRef } from './schemas.ts';
import type { ToolContext } from './tool.ts';

export const GLOSS_LIMIT = 60;
const EXTENDED_TYPE = '擴充詞庫，非教育部用字';
/** 地名的讀音常和當一般的詞時不同（三千 Sam-tshian、九份 Káu-hūn），要看得出是地名 */
const PLACE_TYPE = '地名，擴充詞庫，非教育部用字';
const PLACES = 'places';
/** 教育部自己的對譯，但不在《常用詞辭典》裡：沒有詞目編號、例句與文白註記 */
const TERMS_TYPE = '教育部學科術語對譯，不是辭典詞目';

export function clip(text: string, limit: number): string {
  const chars = [...text];
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : text;
}

export async function presenter({ store, entryUrlTemplate }: ToolContext) {
  const { dataVersion, sources } = await store.meta();
  const sourceOf = (id: string): Source => {
    const source = sources.get(id);
    if (!source) throw new Error(`unknown source: ${id}`);
    return source;
  };
  const gloss = sources.get('moe-gloss');
  const entryUrl = (id: number) => entryUrlTemplate.replace('{id}', String(id));

  return {
    dataVersion,
    entryUrl,
    /** 資料來源本身，連結是來源的首頁 */
    source: (id: string): SourceRef => {
      const { name, license, upstream } = sourceOf(id);
      return { name, license, url: upstream };
    },
    /** 這個來源是不是教育部的 */
    isMoe: (id: string): boolean => sourceOf(id).isMoe,
    /** 辭典以外的詞，沒有詞目編號。擴充詞庫的明確標示不是教育部用字；學科術語標示不是辭典詞目 */
    extended(entry: ExtEntry): EntryBrief {
      const { name, license, upstream, isMoe } = sourceOf(entry.sourceId);
      return {
        id: null,
        han: entry.han,
        is_substitute: false,
        tl: entry.readings[0]?.tl ?? '',
        readings: entry.readings,
        type: isMoe ? TERMS_TYPE : entry.sourceId === PLACES ? PLACE_TYPE : EXTENDED_TYPE,
        categories: [],
        gloss: entry.gloss ? clip(entry.gloss, GLOSS_LIMIT) : null,
        mandarin: entry.mandarin,
        is_moe: isMoe,
        source: { name, license, url: upstream },
      };
    },
    /** 資料庫與記憶體詞表的詞條都可以 */
    brief(entry: Entry | LexEntry): EntryBrief {
      const source = sourceOf(entry.sourceId);
      const [first] = entry.senses;
      return {
        id: entry.id,
        han: stripHanMarks(entry.han),
        is_substitute: entry.isSubstitute,
        tl: entry.readings.find((r) => r.kind === 'main')?.tl ?? '',
        readings: entry.readings,
        type: entry.type,
        categories: entry.categories.split(',').filter(Boolean),
        gloss: first ? clip(first.definition, GLOSS_LIMIT) : null,
        mandarin: entry.mandarin,
        is_moe: source.isMoe,
        source: {
          name: source.name,
          license: source.license,
          url: entryUrl(entry.id),
        },
      };
    },
    /** remark：這次回傳要注意的事。有些 AI 工具只看結構化資料，不看文字說明 */
    meta(truncated: boolean, remark = ''): EntryMeta {
      return {
        data_version: dataVersion,
        notice: remark + NOTICE,
        truncated,
        mandarin_source: gloss ? { name: gloss.name, license: gloss.license, url: gloss.upstream } : null,
      };
    },
  };
}

export function related(list: readonly RelatedEntry[]) {
  return list.map(({ id, han, tl }) => ({ id, han: stripHanMarks(han), tl }));
}

export function sense(s: Sense): SenseOutput {
  return { ...s, synonyms: related(s.synonyms), antonyms: related(s.antonyms) };
}
