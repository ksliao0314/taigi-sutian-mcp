import { describe, expect, test } from 'vitest';
import {
  hasToneInfo,
  keyTonal,
  keyToneless,
  parseRunTogether,
  parseSyllable,
  parseWord,
  toTl,
  typedRomanization,
} from '../../src/core/tl.ts';

const strict = { acceptPoj: false };
const lenient = { acceptPoj: true };
const tonal = (text: string, options = lenient) => {
  const syllables = parseWord(text, options);
  return syllables && keyTonal(syllables);
};

describe('音節解析', () => {
  test.each([
    ['m̄', { initial: '', vowel: 'm', nasal: false, coda: '', tone: 7 }],
    ['thang', { initial: 'th', vowel: 'a', nasal: false, coda: 'ng', tone: 1 }],
    ['pháinn', { initial: 'ph', vowel: 'ai', nasal: true, coda: '', tone: 2 }],
    ['tshng', { initial: 'tsh', vowel: 'ng', nasal: false, coda: '', tone: 1 }],
    ['n̂g', { initial: '', vowel: 'ng', nasal: false, coda: '', tone: 5 }],
    ['mih', { initial: 'm', vowel: 'i', nasal: false, coda: 'h', tone: 4 }],
    ['tio̍h', { initial: 't', vowel: 'io', nasal: false, coda: 'h', tone: 8 }],
    ['a̋', { initial: '', vowel: 'a', nasal: false, coda: '', tone: 9 }],
    ['ǎ', { initial: '', vowel: 'a', nasal: false, coda: '', tone: 6 }],
    ['ḿ', { initial: '', vowel: 'm', nasal: false, coda: '', tone: 2 }],
    ['ǹg', { initial: '', vowel: 'ng', nasal: false, coda: '', tone: 3 }],
  ])('%s', (raw, expected) => {
    expect(parseSyllable(raw, strict)).toMatchObject(expected);
  });

  test('沒寫聲調時，入聲韻尾是第 4 調，其餘是第 1 調', () => {
    expect(['ah', 'ap', 'at', 'ak'].map((s) => parseSyllable(s, strict)?.tone)).toEqual([4, 4, 4, 4]);
    expect(parseSyllable('ang', strict)?.tone).toBe(1);
  });

  test('調符與數字同時出現時以數字為準', () => {
    expect(parseSyllable('á3', strict)?.tone).toBe(3);
  });

  test.each(['', 'x', 'hello', 'ä', 'thangs', '母', 'ㄇ', '3', 'q1'])('不合法：%s', (raw) => {
    expect(parseSyllable(raw, lenient)).toBeNull();
  });
});

describe('詞與片語', () => {
  test('各種寫法得到相同的鍵', () => {
    for (const text of ['m̄-thang', 'm7-thang1', 'M̄ thang', 'm̄--thang', 'm̄-thang。']) {
      expect(tonal(text), text).toBe('m7-thang1');
    }
    expect(keyToneless(parseWord('m thang', lenient) ?? [])).toBe('m-thang');
  });

  test('輕聲符之後的音節標為輕聲，遇到空白為止', () => {
    const flags = parseWord('tńg--lâi ah', strict)?.map((s) => s.neutral);
    expect(flags).toEqual([false, true, false]);
  });

  test('任何一個音節失敗就整個失敗', () => {
    expect(parseWord('m̄ hello', lenient)).toBeNull();
    expect(parseWord('。', lenient)).toBeNull();
  });

  test('音節之間沒有隔開的，音節少的切法在前', () => {
    const ways = (text: string) => parseRunTogether(text, lenient).map(keyTonal);
    expect(ways('tńgkhì')[0]).toBe('tng2-khi3');
    expect(ways('m7thang1')[0]).toBe('m7-thang1');
    expect(ways('guá behkhì')[0]).toBe('gua2-beh4-khi3');
    expect(ways('take')).toEqual(['tak4-e1', 'ta1-ke1']);
    expect(ways('m̄-thang')).toEqual(['m7-thang1']);
    for (const text of ['hello', 'tngkhi hello', '。', '']) expect(ways(text), text).toEqual([]);
  });

  test('亂打的一長串字母不會拖住程式', () => {
    const start = performance.now();
    for (const letter of ['a', 'i', 'ng', 'ai', 'ma']) {
      expect(parseRunTogether(letter.repeat(200), lenient).length, letter).toBeLessThanOrEqual(8);
    }
    expect(performance.now() - start).toBeLessThan(500);
  });

  test('官方例句的彎引號與全形標點不影響解析', () => {
    expect(keyTonal(parseWord('“Tsia̍h，pn̄g”．', strict) ?? [])).toBe('tsiah8-png7');
  });

  test.each([
    ['chin-chiaⁿ', 'tsin1-tsiann1'],
    ['goá', 'gua2'],
    ['o͘-peh', 'oo1-peh4'],
    ['hiahⁿ', 'hiannh4'],
    ['hiaⁿh', 'hiannh4'],
    ['chhiú', 'tshiu2'],
    ['seng-lí', 'sing1-li2'],
    ['pe̍k', 'pik8'],
    ['oe', 'ue1'],
  ])('白話字 %s', (poj, key) => {
    expect(tonal(poj)).toBe(key);
  });

  test('有沒有寫聲調', () => {
    expect(['m̄-thang', 'm7 thang', 'ḿ'].map(hasToneInfo)).toEqual([true, true, true]);
    expect(['m thang', 'o͘-peh'].map(hasToneInfo)).toEqual([false, false]);
  });
});

test.each(['a̍h', 'uî', 'iû', 'kue̍h', 'tsuí', 'n̄g', 'm̄', 'ōo', 'huáinn', 'tsiânn', 'kiù', 'ǐr', 'ka̋'])(
  '標調位置：%s',
  (raw) => {
    const s = parseSyllable(raw, strict);
    expect(s && toTl(s)).toBe(raw.normalize('NFC'));
  },
);

test.each([
  ['ó·-á', 'ó͘-á'],
  ['oˑh', 'o͘h'],
  ['O·', 'O͘'],
  ['pháiᴺ-sè', 'pháiⁿ-sè'],
  ['m⁷-thang¹', 'm7-thang1'],
  // 間隔號後面是另一個字、或數字不在字母後面的，不動
  ['Mario·Rossi', 'Mario·Rossi'],
  ['10³', '10³'],
  ['毋通', '毋通'],
])('打字時的代用字元換成白話字與數字調該用的：%s → %s', (typed, expected) => {
  expect(typedRomanization(typed).normalize('NFC')).toBe(expected.normalize('NFC'));
});
