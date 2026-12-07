import { describe, expect, it } from 'vitest';
import { frameTiming, parseBrowserPacing } from './pacing.ts';

describe('browser pacing selection', () => {
  it('strictly defaults to legacy raf, including for unrelated flags', () => {
    expect(parseBrowserPacing(['--allow-implicit-gradient-runs'], undefined)).toEqual({ pacing: 'raf', explicit: false });
  });

  it('accepts both CLI spellings and env, with CLI overriding env', () => {
    expect(parseBrowserPacing(['--unpaced'], 'raf')).toEqual({ pacing: 'unpaced', explicit: true });
    expect(parseBrowserPacing(['--pacing=unpaced'], undefined).pacing).toBe('unpaced');
    expect(parseBrowserPacing(['--pacing=raf'], 'unpaced')).toEqual({ pacing: 'raf', explicit: true });
    expect(parseBrowserPacing([], 'unpaced')).toEqual({ pacing: 'unpaced', explicit: true });
  });

  it('rejects missing, unknown, or contradictory modes', () => {
    for (const flags of [['--pacing'], ['--pacing='], ['--pacing=RAF'], ['--pacing=raf', '--unpaced']])
      expect(() => parseBrowserPacing(flags, undefined)).toThrow(/pacing/);
    expect(() => parseBrowserPacing(['--unpaced'], 'unknown')).toThrow(/pacing/);
    expect(() => parseBrowserPacing([], '')).toThrow(/pacing/);
  });
});

describe('frame timing', () => {
  it('uses wall time for throughput and the sum of completed windows for duty cycle', () => {
    expect(frameTiming('unpaced', 25, [5, 10])).toEqual({
      pacing: 'unpaced', timedWallMs: 25, effectiveFps: 80, dutyCycle: 0.6,
    });
  });

  it('does not produce throughput for audits or zero-resolution intervals', () => {
    expect(frameTiming('raf', null, [])).toEqual({
      pacing: 'raf', timedWallMs: null, effectiveFps: null, dutyCycle: null,
    });
    expect(frameTiming('unpaced', 0, [0]).effectiveFps).toBeNull();
  });
});
