/** 查不到漢字的寫法時，依發音找接近的詞目。只用記憶體詞表，不讀資料庫。 */
import type { LexEntry } from '../core/lexicon.ts';
import { MAX_SYLLABLES, readSoundInput, type SoundCandidate, soundMatch } from '../core/sound.ts';
import type { ToolContext } from './tool.ts';

/** 最多列幾個 */
export const SUGGESTIONS = 5;

/** 發音最接近的詞，最像的在前 */
export function soundsLike(
  { lexicon }: Pick<ToolContext, 'lexicon'>,
  query: string,
  keep: (candidate: SoundCandidate) => boolean = () => true,
): LexEntry[] {
  const input = readSoundInput(lexicon, query);
  if (!('syllables' in input) || input.count > MAX_SYLLABLES) return [];
  const { candidates } = soundMatch(lexicon, input, { limit: SUGGESTIONS, hint: '', segment: false });
  return candidates.filter(keep).map((c) => lexicon.entry(c.owner));
}

/** 漢字的寫法用聲音猜，只留把握夠的 */
export const isLikely = ({ confidence }: SoundCandidate) => confidence !== 'low';
