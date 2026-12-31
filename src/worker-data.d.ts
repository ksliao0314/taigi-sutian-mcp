/** package.json 把 #data/ 對到 build/ 裡的檔案，wrangler.jsonc 讓它們當成文字打包：匯入得到整份檔案的字串。 */
declare module '#data/lexicon.json' {
  const text: string;
  export default text;
}
declare module '#data/hanzi-pinyin.json' {
  const text: string;
  export default text;
}
declare module '#data/extended.tsv' {
  const text: string;
  export default text;
}
declare module '#data/site.json' {
  const text: string;
  export default text;
}
