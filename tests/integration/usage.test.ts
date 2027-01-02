/** 用華語找台語：照辭典例句實際用的詞條排序（docs/02-data.md 第 4 節、docs/09-decisions.md P71）。 */
import { beforeAll, describe, expect, test } from 'vitest';
import { loadDictionary } from '../../scripts/build-data.ts';
import { type ExamplePhrase, examplePhrases, PHRASE } from '../../scripts/lib/phrases.ts';
import { buildMandarinTerms, type MandarinTerm, usageExam, usageExamples } from '../../scripts/lib/terms.ts';
import { simplifiedChars } from '../../src/core/simplified.ts';
import { mandarinText, searchKey } from '../../src/core/text.ts';

let source: ReturnType<typeof loadDictionary>;
let plain: Map<string, MandarinTerm[]>;
let learned: Map<string, MandarinTerm[]>;

const byTerm = (terms: readonly MandarinTerm[]) => {
  const out = new Map<string, MandarinTerm[]>();
  for (const term of terms) {
    const list = out.get(term.key) ?? [];
    out.set(term.key, list);
    list.push(term);
  }
  return out;
};
const han = (entryId: number | undefined) => source.moe.entries.get(entryId ?? 0)?.hanKey;
const tl = (entryId: number | undefined) => source.moe.entries.get(entryId ?? 0)?.readings[0]?.tl;

beforeAll(() => {
  source = loadDictionary();
  plain = byTerm(buildMandarinTerms(source.moe, source.gloss, []));
  learned = byTerm(buildMandarinTerms(source.moe, source.gloss));
});

describe('順序', () => {
  test.each([
    ['房子', '厝'], // 對應華語是「房子」的還有房屋，例句幾乎都用厝
    ['穿', '穿'], // 原本先列「軁」（穿過）
    ['叫', '叫'],
    ['老公', '翁'],
    ['實在', '實在'],
    // 共同詞也可以排到主詞目前面：原本先列的是百百空、咖哩嗹囉、片、番
    ['問題', '問題'],
    ['開始', '開始'],
    ['個性', '個性'],
    ['原住民', '原住民'],
  ])('「%s」先列例句實際用的「%s」', (term, expected) => {
    expect(han(learned.get(term)?.[0]?.entryId)).toBe(expected);
    expect(han(plain.get(term)?.[0]?.entryId)).not.toBe(expected);
  });

  test.each([
    ['辭職', '辭職'], // 原本先列「失業」
    ['建議', '建議'],
  ])('詞目和華語詞寫法相同的，例句用過一次就先列：%s', (term, expected) => {
    expect(han(learned.get(term)?.[0]?.entryId)).toBe(expected);
    expect(han(plain.get(term)?.[0]?.entryId)).not.toBe(expected);
  });

  test.each([
    ['很多', '十'], // 「很多」的例句裡剛好有「十」的只有兩句
    ['慘', '忝'],
  ])('寫法不同的要三句：「%s」不會因為兩句就先列「%s」', (term, other) => {
    expect(han(learned.get(term)?.[0]?.entryId)).not.toBe(other);
    // 原有的連結之間順序不變（「很多」另外補了濟，見下面）
    const ids = (list: readonly MandarinTerm[] = []) =>
      list.filter((t) => t.kind !== 'usage').map((t) => t.entryId);
    expect(ids(learned.get(term))).toEqual(ids(plain.get(term)));
  });

  test('寫法與讀音都相同的詞條分不出是哪一個，都算佐證：「又」「再」先列「閣」', () => {
    for (const term of ['又', '再']) expect(han(learned.get(term)?.[0]?.entryId), term).toBe('閣');
  });

  test('寫法相同、讀音不同的詞條，例句常唸的先列', () => {
    expect(tl(plain.get('沒有')?.[0]?.entryId)).toBe('bû');
    expect(tl(learned.get('沒有')?.[0]?.entryId)).toBe('bô');
  });

  test('「詞彙比較」調查過的華語詞照腔調數，不看例句', () => {
    let surveyed = 0;
    for (const [term, list] of plain) {
      if (!list.some((t) => t.dialects > 0)) continue;
      surveyed++;
      expect(learned.get(term), term).toEqual(list);
    }
    expect(surveyed).toBeGreaterThan(900);
  });

  test.each([
    ['本質', '本質'], // 例句只用過一次
    ['住宅', '住宅'],
  ])('共同詞本來就和華語同形，要三句才越過主詞目：%s', (term, other) => {
    const ids = (list: readonly MandarinTerm[] = []) => list.map((t) => t.entryId);
    expect((plain.get(term) ?? []).map((t) => han(t.entryId))).toContain(other);
    expect(ids(learned.get(term))).toEqual(ids(plain.get(term)));
  });

  test('只在同一種之內移動：對應華語仍然在釋義的短語前面', () => {
    const rank = { gloss: 0, common: 0, usage: 0, def: 1, local: 2, char: 3 };
    for (const [term, list] of learned) {
      const ranks = list.map((t) => rank[t.kind]);
      expect(ranks, term).toEqual([...ranks].sort((a, b) => a - b));
      expect(list.map((t) => t.seq)).toEqual(list.map((_, i) => i + 1));
    }
  });

  test('沒有少掉連結，只多了補進來的那幾條', () => {
    for (const [term, list] of learned) {
      const before = new Set((plain.get(term) ?? []).map((t) => t.entryId));
      const after = list.filter((t) => t.kind !== 'usage' || before.has(t.entryId));
      expect(new Set(after.map((t) => t.entryId)), term).toEqual(before);
      expect(after.length, term).toBe(before.size);
    }
    expect(learned.size).toBe(plain.size);
  });
});

describe('只有釋義這樣寫、例句幾乎都用它的，排到對應華語前面', () => {
  test.each([
    ['努力', '拍拚'],
    ['嘴巴', '喙'],
    ['覺得', '感覺'],
    ['半天', '規晡'],
    ['爬山', '𬦰山'],
  ])('「%s」先列「%s」', (term, expected) => {
    const [first] = learned.get(term) ?? [];
    expect(han(first?.entryId)).toBe(expected);
    expect(first?.kind).toBe('usage');
    const before = (plain.get(term) ?? []).find((t) => t.entryId === first?.entryId);
    expect(before?.kind).toBe('def');
  });

  test.each([
    ['別人', '人'], // 「人」到處都是，佔七成也說明不了什麼
    ['因為', '所以'], // 常一起出現，不是同一個意思
    ['皮', '牛'],
  ])('到處都有的常用詞、勝不過每一個對應華語的，留在原位：「%s」的「%s」', (term, other) => {
    const list = learned.get(term) ?? [];
    expect(list[0]?.kind).toBe('gloss');
    expect(list.find((t) => han(t.entryId) === other)?.kind).toBe('def');
  });
});

describe('例句這樣用、辭典沒有列成對應華語的詞條，補進來', () => {
  const isLinked = (term: string, entryId: number) =>
    (plain.get(term) ?? []).some((t) => t.entryId === entryId);
  const added = () =>
    [...learned].flatMap(([term, list]) =>
      list
        .filter((t) => t.kind === 'usage' && !isLinked(term, t.entryId))
        .map((t) => `${term}→${han(t.entryId)}`),
    );

  test('全部的清單', () => {
    // 官方檔更新後這份清單可能會變，變了要逐條看過
    expect(added().sort()).toEqual(
      [
        // 辭典文字裡看得到：對應華語或釋義的短語包含這個華語詞（「給予」的予、「事情」的代誌）
        '不然→無',
        '事→代誌',
        '件→領',
        '你→恁',
        '健康→勇健',
        '全家→規家伙仔',
        '出面→出頭',
        '功夫→工夫',
        '只→干焦',
        '古→古早',
        '塊→箍',
        '夠→有夠',
        '姑表→姑表',
        '嚇→驚',
        '孩子→囡仔',
        '小孩→囡仔',
        '年糕→甜粿',
        '年老→食老',
        '忙→無閒',
        '怎麼→哪會',
        '整→規',
        '每件事→逐項',
        '沒→無',
        '油炸→糋',
        '灰心→失志',
        '父母→序大人',
        '睡→睏',
        '竟→煞',
        '給→予',
        '美→媠',
        '規矩→照起工',
        '討厭→顧人怨',
        '賺錢→討趁',
        '還沒→猶未',
        '從→自',
        // 同上，華語詞只有一個字、句數不到 10 句的：出現的比例是平常的一百倍以上才算
        '富→好額',
        '忘→袂記得',
        '曾→捌',
        '村→庄',
        '演→搬',
        '累→忝',
        '缺→欠',
        '餐→頓',
        // 去掉程度副詞或語尾就是它的對應華語（「很多」的濟是「多」）。去掉的字不會認錯的，幾句就夠
        '很多→濟',
        '很好→好',
        '我的→我',
        '自己的→家己',
        '好的→好',
        '他們的→𪜶',
        '以前的→較早',
        '好朋友→朋友',
        '很久→久',
        '很少→少',
        '很快→緊',
        '所有的→所有',
        // 辭典文字裡看不到，只有例句：釋義寫的是別的華語詞（莫的釋義是「不要」）
        '一下→咧',
        '別→莫',
        '卻→煞',
        '四處→四界',
        '好吃→好食',
        '才能→才會',
        '煮→煮',
        '稍微→小',
        '要是→若',
        '趕緊→緊',
        '這種→這款',
        // 同上，但句數少：出現的比例是平常的一百倍以上才算
        '一個月→一個月',
        '丟掉→擲掉',
        '交往→交陪',
        '仔細→斟酌',
        '伯→伯仔',
        '來往→來往',
        '兇→歹',
        '家夥→箍',
        '內心→心內',
        '出門→出去',
        '勝過→贏',
        '勤奮→骨力',
        '只能→干焦',
        '嚇到→驚',
        '大人→大人',
        '好處→好空',
        '如何→按怎',
        '娶老婆→娶某',
        '底下→跤',
        '拼→拚',
        '弟弟→小弟',
        '心裡→心肝內',
        '快要→強欲',
        '想不到→想袂到',
        '抱怨→怨嘆',
        '搭→坐',
        '整天→規日',
        '文章→文章',
        '景氣→時機',
        '有錢→有錢',
        '理會→插',
        '皮包→皮包仔',
        '相約→相招',
        '稱讚→呵咾',
        '粥→糜',
        '罷了→爾爾',
        '老年人→老大人',
        '舒服→爽快',
        '若是→若是',
        '賺大錢→趁大錢',
        '輛→台',
        '輛→臺',
        '輩分→輩',
        '週→禮拜',
        '長輩→序大人',
        '隨意→烏白',
        '馬路→大路',
      ].sort(),
    );
  });

  test.each([
    ['給', '予'], // 予的對應華語是「予、被、與」，釋義是「給予」
    ['事', '代誌'],
    ['別', '莫'],
    ['卻', '煞'],
    ['小孩', '囡仔'],
    ['還沒', '猶未'],
    ['睡', '睏'],
    ['很多', '濟'], // 濟的對應華語是「多」；「很多」原本只有釋義這樣寫的一大拖、濟濟
    ['自己的', '家己'],
    ['弟弟', '小弟'], // 原本只有細的
    ['稱讚', '呵咾'], // 原本只有媠氣、褒嗦
    ['仔細', '斟酌'], // 原本只有頂真
    ['很少', '少'], // 原本只有釋義這樣寫的薄縭絲
    ['很久', '久'], // 原本只有釋義這樣寫的規晡
    ['累', '忝'], // 忝的對應華語是「疲累」；原本只有單字不成詞的累
    ['餐', '頓'],
  ])('「%s」先列「%s」', (term, expected) => {
    expect(learned.get(term)?.[0]?.kind).toBe('usage');
    expect(han(learned.get(term)?.[0]?.entryId)).toBe(expected);
    expect((plain.get(term) ?? []).map((t) => han(t.entryId))).not.toContain(expected);
  });

  test.each([
    ['書', '讀冊'], // 讀冊是「讀書」。「書」的例句多半單用已經連結的冊
    ['我們', '咱人'], // 咱＋人被當成「咱人」（農曆）這個詞條
    ['被', '予伊'],
    ['外殼', '粗糠'], // 釋義「稻穀脫下來的外殼」是在說它是哪一種外殼
    ['日本', '日'], // 「日本」的例句同時用到日和本，是兩個詞一起說
    ['情', '代誌'], // 那些例句的「代誌」是「事情」
    ['話說', '俗語'], // 都是「俗話＋說」
    ['個人', '這个'], // 都是「這個＋人」
    ['曉得', '毋知'], // 例句都是「不曉得」
    ['不舒服', '爽快'],
    ['睡不著', '睏'],
    ['地上', '落塗'], // 落塗是動詞（掉在地上），「地上」原有的塗跤是名詞，例句也多半用塗跤
    ['兩人', '兩'], // 自己裡面的字連得到的不算，除非只是去掉程度副詞或語尾
    ['再來', '來'],
    ['就要', '就'],
    ['那天', '工'], // 彼＋工，不是單用工
    ['考上', '牢'], // 考＋牢
    ['路上', '路'],
    ['小時候', '細漢的'], // 細漢的＋時
    ['誕辰', '媽祖生'], // 只有一半，不到過半
    ['好壞', '䆀'], // 句數太少
    ['孩', '查某囡仔'], // 例句多半是「女孩」
    ['怎', '哪會'], // 例句多半是「怎會」
  ])('「%s」不補「%s」', (term, other) => {
    expect((learned.get(term) ?? []).map((t) => han(t.entryId))).not.toContain(other);
  });

  test('一個華語詞最多補一種寫法', () => {
    for (const [term, list] of learned) {
      const more = list.filter((t) => t.kind === 'usage' && !isLinked(term, t.entryId));
      const written = new Set(more.map((t) => searchKey(han(t.entryId) ?? '')));
      expect(written.size, term).toBeLessThanOrEqual(1);
    }
  });
});

test('照例句補進來、提前的，每一列都有一句例句當依據', () => {
  const terms = [...learned.values()].flat();
  const shown = usageExamples(source.moe, terms);
  const added = terms.filter(({ kind }) => kind === 'usage');
  expect(shown.size).toBe(added.length);
  for (const term of added) {
    const example = source.moe.examples[(shown.get(term) ?? 0) - 1];
    expect(mandarinText(example?.mandarin ?? ''), term.key).toContain(mandarinText(term.key));
  }
});

test('會換成繁體的字，辭典裡一個都沒有，所以不會改到台語的用字', () => {
  const { entries, examples, senses } = source.moe;
  const used = new Set([
    ...[...entries.values()].map((e) => e.han).join(''),
    ...examples.map((x) => x.han + x.mandarin).join(''),
    ...senses.map((s) => s.definition).join(''),
  ]);
  expect(simplifiedChars().length).toBeGreaterThan(1500);
  expect(simplifiedChars().filter((char) => used.has(char))).toEqual([]);
});

describe('沒有單一詞條可以對應的華語說法，例句多半怎麼寫', () => {
  let phrases: ExamplePhrase[];
  beforeAll(() => {
    phrases = examplePhrases(source.moe, [...learned.values()].flat());
  });

  const wording = (key: string) => phrases.find((p) => p.key === key)?.han;

  test.each([
    ['這個', '這个'],
    ['他的', '伊的'],
    ['看到', '看著'],
    ['吃飯', '食飯'],
    ['我們家', '阮兜'],
    ['做事', '做代誌'],
    ['這件事', '這件代誌'],
    ['給我', '予我'],
    ['放在', '囥佇'],
    ['什麼事', '啥物代誌'],
    ['為了', '為著'],
  ])('日常說法「%s」多半寫「%s」', (key, han) => {
    expect(wording(key)).toBe(han);
  });

  test('只說了其中一部分、或只是長一點的說法切下來的，不列', () => {
    // 「這件事」才是「這件代誌」；「家說」只在「人家說」裡；「很困苦」的例句剛好都有「生活」
    for (const key of ['這件', '家說', '很困苦', '爭執', '不相信']) expect(wording(key), key).toBeUndefined();
  });

  test('全部都是例句的原文，次數數得出來', () => {
    const rows = source.moe.examples.map((x) => [mandarinText(x.mandarin), x.han] as const);
    expect(phrases.length).toBeGreaterThan(1000);
    for (const { key, han, times, sentences } of phrases) {
      const said = rows.filter(([mandarin]) => mandarin.includes(key));
      expect(said.length, key).toBe(sentences);
      expect(said.filter(([, taigi]) => taigi.includes(han)).length, key).toBeGreaterThanOrEqual(times);
      expect(times / sentences, key).toBeGreaterThanOrEqual(PHRASE.share);
    }
  });

  test('每一列都指到寫法裡的詞條，和一句佐證', () => {
    const hanOf = (id: number) => searchKey(source.moe.entries.get(id)?.han ?? '');
    expect(phrases.filter((p) => p.isEntry).length).toBeGreaterThan(50);
    for (const { key, han, isEntry, parts, example: nth } of phrases) {
      if (isEntry) expect(hanOf(parts[0] ?? 0), key).toBe(searchKey(han));
      // 依序是寫法裡的每一個詞
      let at = 0;
      for (const part of parts.map(hanOf)) {
        at = searchKey(han).indexOf(part, at) + part.length;
        expect(at, `${key} ${part}`).toBeGreaterThanOrEqual(part.length);
      }
      const example = source.moe.examples[nth - 1];
      expect(mandarinText(example?.mandarin ?? ''), key).toContain(key);
      expect(example?.han, key).toContain(han);
    }
  });

  test('有合適詞條的、調查過的不提示', () => {
    const keys = new Set(phrases.map((p) => p.key));
    for (const term of ['房子', '弟弟', '不要', '醫生', '問題']) expect(keys.has(term), term).toBe(false);
  });
});

test('考卷：例句一半統計、另一半考，第一名就是那一句用的詞條的比例', () => {
  const { plain: before, learned: after } = usageExam(source.moe, source.gloss);
  const rate = ([hits, times]: readonly number[]) => (hits ?? 0) / (times ?? 1);
  expect(after[1]).toBeGreaterThan(100_000);
  // 2026-12-31 量到 41.4% → 51.0%
  expect(rate(before)).toBeLessThan(0.42);
  // 2027-01-01 量到 52.0%
  expect(rate(after)).toBeGreaterThanOrEqual(0.518);
});
