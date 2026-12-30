/** 來源位址怎麼歸在一起計數 */
import { expect, test } from 'vitest';
import { network } from '../../src/limits.ts';

test('IPv4 逐個計算；IPv6 同一段 /64 算同一個來源', () => {
  expect(network('203.0.113.7')).toBe('203.0.113.7');
  const same = ['2001:db8:1:2::1', '2001:0db8:0001:0002:ffff:0:0:9', '2001:DB8:1:2:3:4:5:6'];
  expect(new Set(same.map(network))).toEqual(new Set(['2001:db8:1:2']));
  expect(network('2001:db8:1:3::1')).toBe('2001:db8:1:3');
  expect(network('2001:db8::1')).toBe('2001:db8:0:0');
  expect(network('::1')).toBe('0:0:0:0');
  expect(network('unknown')).toBe('unknown');
});
