import { GL } from '@refral/core-api';
import { expect, it } from 'vitest';
import { samplerKey } from './sampler-key.js';

it('distinguishes every valid sampler state independently of property order', () => {
  const seen = new Set<number>();
  const wraps = [GL.REPEAT, GL.MIRRORED_REPEAT, GL.CLAMP_TO_EDGE];
  const mins = [GL.NEAREST, GL.LINEAR, GL.NEAREST_MIPMAP_NEAREST, GL.LINEAR_MIPMAP_NEAREST,
    GL.NEAREST_MIPMAP_LINEAR, GL.LINEAR_MIPMAP_LINEAR];
  for (const minFilter of mins) for (const magFilter of [GL.NEAREST, GL.LINEAR]) {
    for (const wrapS of wraps) for (const wrapT of wraps) {
      const key = samplerKey({ minFilter, magFilter, wrapS, wrapT });
      expect(key).toBe(samplerKey({ wrapT, wrapS, magFilter, minFilter }));
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  }
  expect(seen.size).toBe(108);
});
