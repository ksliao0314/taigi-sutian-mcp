/**
 * 正字檢查：前後兩個華語詞的字剛好連在一起，看起來像借音字。
 * 規格：docs/05-tools.md 第 4 節；做法的由來：docs/09-decisions.md P23。
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { checkText, type Mode } from '../../src/core/check.ts';
import { WordBoundaries } from '../../src/core/segment.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { loadLexicon } from '../support/lexicon.ts';

const lexicon = loadLexicon();
const check = (text: string, mode: Mode = 'scan') =>
  checkText(lexicon, parseText(text, 'plain'), { mode, minConfidence: 'low', customTerms: [] }).findings;
const brief = (text: string, mode?: Mode) => check(text, mode).map((f) => `${f.found} ${f.confidence}`);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('scan 模式', () => {
  test.each([
    ['西安怎麼去比較快', '安怎'],
    ['他聲請裁定停止執行', '請裁'],
    ['記得補足水分', '足水'],
    ['運動包含慢跑和游泳', '含慢'],
    ['似乎伊朗也參加', '乎伊'],
    ['這個時代志工很多', '代志'],
    ['我們是合作伙伴', '作伙'],
    ['小孩刷牙起來很隨便', '牙起來'],
    ['父母痛哭夭折的孩子', '哭夭'],
    ['偷拍謝幕的演員', '拍謝'],
  ])('「%s」的「%s」跨在兩個詞中間：信心降為 low，並在備註說明', (text, spelling) => {
    const [finding, ...others] = check(text);
    expect(others).toEqual([]);
    expect(finding).toMatchObject({ found: spelling, confidence: 'low' });
    expect(finding?.note).toContain('前後兩個華語詞');
  });

  test.each([
    ['你是安怎啦', ['安怎 high']],
    ['真的拍謝喔', ['拍謝 high']],
    // 「說話」是一個詞，所以是「唬爛」，不是「話唬爛」
    ['他說話唬爛', ['唬爛 medium']],
    ['他在話唬爛', ['話唬爛 medium']],
  ])('真的借音字不受影響：%s', (text, want) => {
    expect(brief(text)).toEqual(want);
  });

  test('同一個寫法有的跨詞、有的沒有，分開列', () => {
    expect(brief('你是安怎\n西安怎麼去')).toEqual(['安怎 high', '安怎 low']);
  });
});

test('taigi 模式不用華語斷詞調信心，只加備註', () => {
  const [finding] = check('咱作伙食飯', 'taigi');
  expect(finding).toMatchObject({ found: '作伙', confidence: 'high' });
  expect(finding?.note).toContain('前後兩個華語詞');
});

test('佔兩個 UTF-16 單位的字不會讓位置錯開', () => {
  const chars = [...'𪜶佇西安怎麼樣'];
  const words = new WordBoundaries();
  expect(words.crosses(chars, 3, 5)).toBe(true);
  expect(words.crosses(chars, 2, 4)).toBe(false);
});

test('執行環境沒有內建斷詞時照樣檢查，只是不判斷跨詞', () => {
  vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
  expect(brief('西安怎麼去')).toEqual(['安怎 high']);
});
