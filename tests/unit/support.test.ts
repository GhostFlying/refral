import { describe, expect, it } from 'vitest';
import support from '../../docs/support.json' with { type: 'json' };

describe('support matrix', () => {
  it('identifies the WebGL1 prototype profile', () => {
    expect(support.profile).toBe('webgl1-prototype');
    expect(support.version).toBe(2);
    expect(support.defaultCore).toBe('js');
  });

  it('tracks the Node route independently for every WebGL1 profile entry', () => {
    expect(Object.keys(support.cores)).toEqual(['js', 'rust', 'node-rust-dawn']);
    for (const entry of support.entries) {
      const result = entry.cores['node-rust-dawn'];
      expect(result.limits.length, entry.id).toBeGreaterThan(0);
      if (result.status === 'cts-verified' || result.status === 'differential-verified') {
        expect(result.tests.length, entry.id).toBeGreaterThan(0);
        expect(result.evidence.length, entry.id).toBeGreaterThan(0);
      }
    }
  });
});
