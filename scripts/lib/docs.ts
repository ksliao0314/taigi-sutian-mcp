/** 把各表的資料組成每個詞條一份的完整內容。只重新排列，不改動文字。 */
import type { EntryDoc, RelatedEntry, Sense } from '../../src/store/types.ts';
import type { MoeData } from '../adapters/types.ts';

export function buildEntryDocs(moe: MoeData): EntryDoc[] {
  const docs = new Map<number, EntryDoc>();
  for (const e of moe.entries.values()) {
    docs.set(e.id, {
      id: e.id,
      han: e.han,
      isSubstitute: e.isSubstitute,
      type: e.type,
      categories: e.categories,
      readings: e.readings.map(({ tl, kind, register, note }) => ({ tl, kind, register, note })),
      senses: [],
      hanVariants: e.hanVariants,
      synonyms: [],
      antonyms: [],
      sourceId: 'moe',
    });
  }

  const senses = new Map<number, Sense>();
  for (const s of moe.senses) {
    const sense: Sense = {
      id: s.id,
      pos: s.pos || null,
      definition: s.definition,
      examples: [],
      synonyms: [],
      antonyms: [],
    };
    senses.set(s.id, sense);
    docs.get(s.entryId)?.senses.push(sense);
  }
  for (const x of [...moe.examples].sort((a, b) => a.senseId - b.senseId || a.seq - b.seq)) {
    senses.get(x.senseId)?.examples.push({ han: x.han, tl: x.tl, mandarin: x.mandarin || null });
  }

  for (const r of moe.relations) {
    const owner = r.senseId === null ? docs.get(r.entryId) : senses.get(r.senseId);
    const target = moe.entries.get(r.targetEntryId);
    if (!owner || !target) throw new Error(`近反義對不上：${JSON.stringify(r)}`);
    const list: RelatedEntry[] = r.kind === 'synonym' ? owner.synonyms : owner.antonyms;
    // 同一個對象可能同時以「義項」與「詞目」兩種層級出現，只列一次
    if (list.some((t) => t.id === target.id)) continue;
    const tl = target.readings.find((x) => x.kind === 'main')?.tl ?? '';
    list.push({ id: target.id, han: target.han, tl });
  }

  // 沒有釋義的詞條，意思要從列出它的詞條去看
  for (const r of moe.relations) {
    const target = docs.get(r.targetEntryId);
    const from = moe.entries.get(r.entryId);
    if (!target || !from || target.senses.length > 0 || from.id === target.id) continue;
    target.listedUnder ??= [];
    if (target.listedUnder.some((l) => l.id === from.id && l.kind === r.kind)) continue;
    target.listedUnder.push({ kind: r.kind, id: from.id, han: from.han });
  }
  return [...docs.values()];
}
