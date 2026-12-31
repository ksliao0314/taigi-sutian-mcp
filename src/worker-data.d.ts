/** wrangler.jsonc 把這三個名稱對到 build/ 裡的詞表，並當成文字打包：匯入得到整份檔案的字串。 */
declare module '#data/lexicon.json' {
  const text: string;
  export default text;
}
declare module '#data/hanzi-pinyin.json' {
  const text: string;
  export default text;
}
declare module '#data/extended.json' {
  const text: string;
  export default text;
}
declare module '#data/site.json' {
  const text: string;
  export default text;
}
