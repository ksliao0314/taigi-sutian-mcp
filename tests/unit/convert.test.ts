import { describe, expect, test } from 'vitest';
import { convert, type Notation } from '../../src/core/convert.ts';

const to = (notation: Notation, text: string) => convert(text, notation).text;

describe('轉寫', () => {
  test('規格的例句', () => {
    const tl = 'Guá m̄-thang khì Tâi-uân.';
    const poj = 'Góa m̄-thang khì Tâi-oân.';
    const numeric = 'Gua2 m7-thang khi3 Tai5-uan5.';
    for (const input of [tl, poj, numeric]) {
      expect(to('tl', input)).toBe(tl);
      expect(to('poj', input)).toBe(poj);
      expect(to('tl-numeric', input)).toBe(numeric);
    }
  });

  test('可選擇寫出第 1、4 調', () => {
    expect(convert('thang ah', 'tl-numeric', { explicitTone14: true }).text).toBe('thang1 ah4');
  });

  test.each([
    ['guán', 'goán'],
    ['uāi', 'oāi'],
    ['gue̍h', 'goe̍h'],
    ['uánn', 'óaⁿ'],
    ['uē', 'ōe'],
    ['kiò', 'kiò'],
    ['táu', 'táu'],
    ['iû', 'iû'],
    ['uî', 'ûi'],
    ['tsa̍p', 'cha̍p'],
    ['tshiann', 'chhiaⁿ'],
    ['ōo', 'ō͘'],
    ['sing', 'seng'],
    ['pik', 'pek'],
    ['hiannh', 'hiaⁿh'],
    ['n̂g', 'n̂g'],
  ])('臺羅 %s → 白話字 %s', (tl, poj) => {
    expect(to('poj', tl)).toBe(poj.normalize('NFC'));
    expect(to('tl', poj)).toBe(tl.normalize('NFC'));
  });

  test('漢字、標點、空白原樣保留', () => {
    expect(to('poj', '「guá」，毋通  khì！\n第二行')).toBe('「góa」，毋通  khì！\n第二行');
  });

  test('相容漢字不會被正規化改掉', () => {
    const compat = '\uf914\u2f8c0';
    expect(to('tl', `${compat} goá`)).toBe(`${compat} guá`);
  });

  test('無法解析的字串原樣保留並列出，不重複', () => {
    expect(convert('YouTube goá YouTube Facebook', 'tl')).toEqual({
      text: 'YouTube guá YouTube Facebook',
      unparsed: ['YouTube', 'Facebook'],
    });
  });

  test('大小寫', () => {
    expect(to('tl', 'OK')).toBe('OK');
    expect(to('poj', 'TÂI-UÂN Á')).toBe('TÂI-OÂN Á');
    expect(to('tl', 'Chhiú')).toBe('Tshiú');
  });

  test('是不是全部大寫，看整個詞：只有一個字母的音節也跟著大寫', () => {
    expect(to('tl', 'JI̍P-Īⁿ')).toBe('JI̍P-ĪNN');
    expect(to('tl', 'O͘-PÔ͘')).toBe('OO-PÔO');
    expect(to('poj', 'OO-PÔO')).toBe('O͘-PÔ͘'.normalize('NFC'));
    expect(to('tl', 'Ô-pô')).toBe('Ô-pô');
  });

  test('o͘、ⁿ 與數字調常見的打法', () => {
    expect(convert('ó·-á kap pháiᴺ-sè', 'tl')).toEqual({ text: 'óo-á kap pháinn-sè', unparsed: [] });
    expect(to('tl', 'm⁷-thang¹')).toBe('m̄-thang');
  });

  test('長得像、但不是拼音的不動', () => {
    expect(convert('30m² 3×5 Mario·Rossi', 'tl')).toEqual({
      text: '30m² 3×5 Mario·Rossi',
      unparsed: ['m²', 'Rossi'],
    });
  });

  test('第 4 調只有入聲才有，其他的不是拼音，數字要留著', () => {
    expect(convert('印 A4 紙，ka4', 'tl')).toEqual({ text: '印 A4 紙，ka4', unparsed: ['A4', 'ka4'] });
    expect(to('tl', 'kah4')).toBe('kah');
  });

  test('全形的字母、數字與連字號', () => {
    expect(to('tl', 'Ｇｕａ２ ｔａｉ５－ｕａｎ５')).toBe('Guá tâi-uân');
    expect(convert('ＡＢＣ', 'tl')).toEqual({ text: 'ＡＢＣ', unparsed: ['ＡＢＣ'] });
  });

  test('多位數字不當成聲調', () => {
    expect(to('tl', 'an2026')).toBe('an2026');
    expect(to('tl', 'an2 2026')).toBe('án 2026');
  });
});
