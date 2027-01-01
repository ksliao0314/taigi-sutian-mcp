import { expect, test } from 'vitest';
import { isDefinedAs } from '../../src/core/mandarin.ts';

test.each([
  ['不可以、不要。', '不要', true],
  ['日本。', '日本', true],
  ['蕈菇類。原產於中國、日本。', '日本', false],
  ['高粱，產於金門。', '金門', false],
  ['形容人很客氣。', '客氣', false],
])('釋義「%s」是不是就在說「%s」：%s', (definition, term, expected) => {
  expect(isDefinedAs(definition, term)).toBe(expected);
});
