/** 漢語拼音加聲調（tang1）→ 注音。只給考卷用：把借音字換成注音再去找，程式讀注音的表另外寫在 src/core/loose.ts */
const INITIAL: Readonly<Record<string, string>> = {
  b: 'ㄅ',
  p: 'ㄆ',
  m: 'ㄇ',
  f: 'ㄈ',
  d: 'ㄉ',
  t: 'ㄊ',
  n: 'ㄋ',
  l: 'ㄌ',
  g: 'ㄍ',
  k: 'ㄎ',
  h: 'ㄏ',
  j: 'ㄐ',
  q: 'ㄑ',
  x: 'ㄒ',
  zh: 'ㄓ',
  ch: 'ㄔ',
  sh: 'ㄕ',
  r: 'ㄖ',
  z: 'ㄗ',
  c: 'ㄘ',
  s: 'ㄙ',
};
const FINAL: Readonly<Record<string, string>> = {
  a: 'ㄚ',
  o: 'ㄛ',
  e: 'ㄜ',
  ai: 'ㄞ',
  ei: 'ㄟ',
  ao: 'ㄠ',
  ou: 'ㄡ',
  an: 'ㄢ',
  en: 'ㄣ',
  ang: 'ㄤ',
  eng: 'ㄥ',
  er: 'ㄦ',
  i: 'ㄧ',
  ia: 'ㄧㄚ',
  ie: 'ㄧㄝ',
  iao: 'ㄧㄠ',
  iu: 'ㄧㄡ',
  ian: 'ㄧㄢ',
  in: 'ㄧㄣ',
  iang: 'ㄧㄤ',
  ing: 'ㄧㄥ',
  io: 'ㄧㄛ',
  u: 'ㄨ',
  ua: 'ㄨㄚ',
  uo: 'ㄨㄛ',
  uai: 'ㄨㄞ',
  ui: 'ㄨㄟ',
  uan: 'ㄨㄢ',
  un: 'ㄨㄣ',
  uang: 'ㄨㄤ',
  ong: 'ㄨㄥ',
  v: 'ㄩ',
  ve: 'ㄩㄝ',
  van: 'ㄩㄢ',
  vn: 'ㄩㄣ',
  iong: 'ㄩㄥ',
};
/** 沒有聲母的音節，拼音的寫法 → 韻母 */
const BARE: Readonly<Record<string, string>> = {
  yi: 'i',
  ya: 'ia',
  ye: 'ie',
  yao: 'iao',
  you: 'iu',
  yan: 'ian',
  yin: 'in',
  yang: 'iang',
  ying: 'ing',
  yo: 'io',
  wu: 'u',
  wa: 'ua',
  wo: 'uo',
  wai: 'uai',
  wei: 'ui',
  wan: 'uan',
  wen: 'un',
  wang: 'uang',
  weng: 'ong',
  yu: 'v',
  yue: 've',
  yuan: 'van',
  yun: 'vn',
  yong: 'iong',
};
const TONES = ['˙', '', 'ˊ', 'ˇ', 'ˋ', '˙'];

export function zhuyinOf(pinyin: string): string | null {
  const [, sound = '', tone = '0'] = /^([a-z]+)(\d?)$/.exec(pinyin) ?? [];
  const mark = TONES[Number(tone || 0)] ?? '';
  const bare = BARE[sound];
  if (bare) return `${FINAL[bare]}${mark}`;
  const [, initial = '', rest = ''] = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcs])?(.*)$/.exec(sound) ?? [];
  if (/^(zh|ch|sh|r|z|c|s)$/.test(initial) && rest === 'i') return `${INITIAL[initial]}${mark}`;
  const final = FINAL[/^[jqx]$/.test(initial) ? rest.replace(/^u/, 'v') : rest];
  return final ? `${INITIAL[initial] ?? ''}${final}${mark}` : null;
}
