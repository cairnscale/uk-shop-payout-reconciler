import assert from 'node:assert/strict';
import test from 'node:test';

// Kept with each package so its tests also run in a standalone checkout.
const cases = 10_024;
const fragments = ['£', 'e\u0301', '漢', '🧾', '\ud800', '\u202e', '\u0000', '\r\n', '\t', '\u007f'];
const keys = ['__proto__', 'constructor', 'prototype'];

function generator(seed) {
  // Mulberry32 uses only 32-bit operations, so replay is independent of the host.
  function next() {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let n = Math.imul(seed ^ (seed >>> 15), seed | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return (n ^ (n >>> 14)) >>> 0;
  }
  const int = (min, max) => min + Math.floor(next() / 2 ** 32 * (max - min + 1));
  const pick = values => values[int(0, values.length - 1)];
  const text = i => pick(fragments) + next().toString(36) + pick(fragments)
    + (i % 257 === 0 ? 'x'.repeat(256 * 1024 + 1) : '');
  // A computed key creates an own data property even for __proto__.
  const record = (fields, i) => {
    const key = keys[i % keys.length];
    const marker = { seededMarker: i };
    return { ...fields, [key]: key === 'constructor' ? { prototype: marker } : marker };
  };
  return { int, pick, text, record };
}

export function stress(name, seed, check) {
  test(name + ' (' + cases + ' cases, seed ' + seed + ')', async () => {
    const rng = generator(seed);
    for (let i = 0; i < cases; i += 1) {
      try {
        await check(rng, i);
        assert.equal(Object.hasOwn(Object.prototype, 'seededMarker'), false);
      } catch (cause) {
        throw new Error('Seed ' + seed + ', case ' + i + ': ' + cause.message, { cause });
      }
    }
  });
}
